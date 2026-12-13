import { reactive } from 'vue'
import { api, ApiError } from './api'
import type {
  FileNode,
  PageNode,
  ProjectInfo,
  StudioAttachMode,
  StudioConfig,
  VerificationRecord
} from '../../shared/types'
import type { AuthUser } from '../../shared/auth'

interface StudioState {
  loaded: boolean
  loading: boolean
  error: string | null
  /** 服务端模式：是否启用账号认证（本地模式为 false，行为完全不变） */
  authEnabled: boolean
  /** 启动时是否已完成一次 /api/auth/me 探测 */
  authChecked: boolean
  authUser: AuthUser | null
  authError: string | null
  project: ProjectInfo | null
  studioConfigExists: boolean
  config: StudioConfig
  baseHash: string
  injected: boolean
  /** 托管模式已启用（.vitepress/config/index.* 包装配置存在） */
  managed: boolean
  /** 当前项目可行托管模式 */
  canManage: boolean
  /** 当前接入模式 */
  attachMode: StudioAttachMode
  /** 未识别到 VitePress 项目，需要初始化向导 */
  setupRequired: boolean
  pages: PageNode[]
  srcDir: string
  dirty: boolean
  files: FileNode[]
  /** 当前激活的菜单 key（放入 store 以便视图内跳转） */
  activeMenu: string
  /** 内容管理当前栏目筛选（栏目管理「查看」带入；null 表示全部） */
  contentDirFilter: string | null
  /** 独立文章编辑页当前编辑的文件（相对 srcDir 路径），null 表示不在编辑 */
  editingPath: string | null
  /** 配置保存流程进行中（供各表单页的保存按钮显示 loading） */
  saving: boolean
  /** 最近一次后台验证（保存写盘后的构建） */
  verification: VerificationRecord | null
  verificationHistory: VerificationRecord[]
  /** 构建进程正在跑（手动构建也算） */
  verificationRunning: boolean
  /** 去抖窗口内还有待验证的提交 */
  verificationPending: boolean
}

const state = reactive<StudioState>({
  loaded: false,
  loading: false,
  error: null,
  authEnabled: false,
  authChecked: false,
  authUser: null,
  authError: null,
  project: null,
  studioConfigExists: false,
  config: {},
  baseHash: '',
  injected: false,
  managed: false,
  canManage: false,
  attachMode: 'none',
  setupRequired: false,
  pages: [],
  srcDir: 'docs',
  dirty: false,
  files: [],
  activeMenu: 'project',
  contentDirFilter: null,
  editingPath: null,
  saving: false,
  verification: null,
  verificationHistory: [],
  verificationRunning: false,
  verificationPending: false
})

// ---------- 配置保存动作（由 App.vue 注册，各表单页调用） ----------

let saveHandler: (() => void) | null = null
let discardHandler: (() => void) | null = null

/** App.vue 在挂载时注册保存/放弃处理函数，卸载时传 null 注销 */
export function registerConfigActions(actions: { save: () => void; discard: () => void } | null): void {
  saveHandler = actions?.save ?? null
  discardHandler = actions?.discard ?? null
}

/** 表单页底部「保存」按钮：走 App.vue 的 diff 预览确认流程 */
export function requestConfigSave(): void {
  saveHandler?.()
}

/** 表单页底部「放弃修改」按钮 */
export function requestConfigDiscard(): void {
  discardHandler?.()
}

export function useStudio() {
  return state
}

export function markDirty(): void {
  state.dirty = true
}

/** 视图内跳转到指定菜单页 */
export function navigate(key: string): void {
  // 从菜单进入内容管理时清掉上次的栏目筛选；栏目管理「查看」用 openContent 带入
  if (key === 'content') state.contentDirFilter = null
  state.activeMenu = key
}

/** 从栏目管理「查看」跳到内容管理，并带上栏目目录筛选 */
export function openContent(dir: string | null = null): void {
  state.contentDirFilter = dir
  state.activeMenu = 'content'
}

/** 打开独立文章编辑页（在「内容管理」文章列表中点开文章时调用） */
export function openPostEditor(relPath: string): void {
  state.editingPath = relPath
  state.activeMenu = 'post-editor'
}

/** 关闭文章编辑页，回到文章列表 */
export function closePostEditor(): void {
  state.editingPath = null
  state.activeMenu = 'content'
}

// ---------- 认证（服务端模式） ----------

/**
 * 启动探测：/api/auth/me
 * - 200：服务端模式，已登录
 * - 401：服务端模式，未登录
 * - 404：本地模式（auth 路由未注册），保持零变化
 */
export async function initAuth(): Promise<void> {
  state.authError = null
  try {
    const me = await api.me()
    state.authEnabled = true
    state.authUser = me.user
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      state.authEnabled = true
      state.authUser = null
    } else if (e instanceof ApiError && e.status === 404) {
      state.authEnabled = false
      state.authUser = null
    } else {
      state.authEnabled = true
      state.authUser = null
      state.authError = (e as Error).message
    }
  } finally {
    state.authChecked = true
  }
}

export async function login(username: string, password: string): Promise<void> {
  state.authError = null
  const res = await api.login({ username, password })
  state.authEnabled = true
  state.authUser = res.user
  state.loaded = false
  await loadAll()
}

export async function logout(): Promise<void> {
  try {
    await api.logout()
  } finally {
    state.authUser = null
    state.authError = null
    state.loaded = false
    state.loading = false
    state.error = null
    state.project = null
    state.pages = []
    state.files = []
    state.editingPath = null
    state.contentDirFilter = null
    state.activeMenu = 'project'
  }
}

/** 任何接口返回 401 时回到登录页（由 api.ts 的全局回调触发） */
export function handleUnauthorized(): void {
  if (!state.authEnabled) return
  state.authUser = null
  state.loaded = false
  state.loading = false
  state.error = null
  state.authError = '登录已过期，请重新登录'
  // 避免重新登录成另一个角色后仍停留在上一个账号有权限、当前账号无权限的页面
  state.activeMenu = 'project'
  state.editingPath = null
  state.contentDirFilter = null
}

/** 加载项目信息 + 当前配置 + 页面树 */
export async function loadAll(): Promise<void> {
  state.loading = true
  state.error = null
  try {
    const proj = await api.getProject()
    state.project = proj.info
    state.studioConfigExists = proj.studioConfigExists
    state.setupRequired = Boolean(proj.setupRequired)
    state.injected = proj.info.injected
    state.managed = proj.info.managed
    state.canManage = proj.info.canManage
    state.attachMode = proj.info.attachMode
    if (state.setupRequired) {
      // 向导模式：配置/页面/文件接口尚不可用，只标记已加载
      state.loaded = true
      return
    }
    const [cfg, pages, files] = await Promise.all([api.getConfig(), api.getPages(), api.listFiles()])
    state.config = cfg.config
    state.baseHash = cfg.hash
    state.injected = cfg.injected
    state.attachMode = cfg.mode
    state.pages = pages.pages
    state.srcDir = pages.srcDir
    state.files = files.tree
    state.loaded = true
    state.dirty = false
    // 后台验证状态与首屏无关：异步取，失败不影响进入后台
    void refreshVerification()
  } catch (e) {
    state.error = (e as Error).message
  } finally {
    state.loading = false
  }
}

/** 保存成功后同步服务端返回的最新 hash */
export function onSaved(newHash: string, injected?: boolean, mode?: StudioAttachMode): void {
  state.baseHash = newHash
  state.dirty = false
  if (typeof injected === 'boolean') state.injected = injected
  if (mode) state.attachMode = mode
}

/**
 * 后台验证状态：保存接口返回的凭据先写入 store，随后由 SSE / 轮询更新。
 * 刷新页面、断线重连、服务重启后都从 /api/verify/status 恢复，不依赖一次性事件。
 */
export async function refreshVerification(): Promise<void> {
  try {
    const res = await api.verifyStatus()
    applyVerificationStatus(res.latest, res.history, res.running, res.pending)
  } catch {
    /* 验证状态拉取失败不阻塞主流程 */
  }
}

/** apply 响应里已经带了最新记录，先立即反映，避免等下一次 SSE 才显示状态 */
export function applyVerificationRecord(record?: VerificationRecord | null): void {
  if (!record) return
  state.verification = record
  state.verificationHistory = [
    record,
    ...state.verificationHistory.filter((it) => it.id !== record.id)
  ].slice(0, 12)
  if (record.state === 'queued' || record.state === 'running') {
    state.verificationRunning = record.state === 'running'
    state.verificationPending = record.state === 'queued'
  } else {
    state.verificationRunning = false
    state.verificationPending = false
  }
}

/** SSE 只负责说「状态变了」，完整结构统一从 /api/verify/status 取 */
export function applyVerificationStatus(
  latest: VerificationRecord | null,
  history: VerificationRecord[],
  running: boolean,
  pending: boolean
): void {
  state.verification = latest
  state.verificationHistory = history
  state.verificationRunning = running
  state.verificationPending = pending
}

/** 丢弃本地修改，重新加载磁盘配置 */
export async function discardChanges(): Promise<void> {
  await loadAll()
}

/** 仅刷新项目信息（接入状态变化后调用，避免重载整个配置） */
export async function refreshProject(): Promise<void> {
  try {
    const proj = await api.getProject()
    state.project = proj.info
    state.studioConfigExists = proj.studioConfigExists
    state.setupRequired = Boolean(proj.setupRequired)
    state.injected = proj.info.injected
    state.managed = proj.info.managed
    state.canManage = proj.info.canManage
    state.attachMode = proj.info.attachMode
  } catch { /* 刷新失败不阻塞主流程 */ }
}

/** 帮助函数：确保 themeConfig 存在并返回引用 */
export function themeConfig() {
  if (!state.config.themeConfig) state.config.themeConfig = {}
  return state.config.themeConfig
}

/** 帮助函数：确保 theme 存在并返回引用（主题外观页写配置用） */
export function ensureTheme() {
  if (!state.config.theme) state.config.theme = {}
  return state.config.theme
}

/** 帮助函数：确保 features 存在并返回引用（功能扩展页写配置用） */
export function ensureFeatures() {
  if (!state.config.features) state.config.features = {}
  return state.config.features
}

/** 深拷贝并剥离前端内部字段（__uid 等），保证落盘 JSON 干净 */
export function cleanConfig(config: StudioConfig): StudioConfig {
  return JSON.parse(
    JSON.stringify(config, (k, v) => (k.startsWith('__') ? undefined : v))
  )
}

// ---------- 文件树 ----------

export async function refreshFiles(): Promise<FileNode[]> {
  const res = await api.listFiles()
  state.files = res.tree
  return res.tree
}

/** 刷新页面树（新增/删除目录后调用，栏目下拉与页面选择器依赖它） */
export async function refreshPages(): Promise<PageNode[]> {
  const res = await api.getPages()
  state.pages = res.pages
  return res.pages
}

// ---------- SSE 双向同步 ----------

type SyncHandler = (type: 'file-changed' | 'config-changed' | 'verify-changed') => void
const syncHandlers = new Set<SyncHandler>()
let es: EventSource | null = null

export function onSyncEvent(handler: SyncHandler): () => void {
  syncHandlers.add(handler)
  connectSSE()
  return () => syncHandlers.delete(handler)
}

function connectSSE(): void {
  if (es) return
  es = new EventSource('/api/events')
  es.onmessage = (ev) => {
    try {
      const data = JSON.parse(ev.data) as {
        type: 'file-changed' | 'config-changed' | 'verify-changed'
      }
      for (const h of syncHandlers) h(data.type)
    } catch { /* 忽略格式异常 */ }
  }
  es.onerror = () => {
    // 断线后 EventSource 会自动重连
  }
}
