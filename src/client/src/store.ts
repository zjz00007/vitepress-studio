import { reactive } from 'vue'
import { api } from './api'
import type { FileNode, PageNode, ProjectInfo, StudioAttachMode, StudioConfig } from '../../shared/types'

interface StudioState {
  loaded: boolean
  loading: boolean
  error: string | null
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
}

const state = reactive<StudioState>({
  loaded: false,
  loading: false,
  error: null,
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
  saving: false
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

type SyncHandler = (type: 'file-changed' | 'config-changed') => void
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
      const data = JSON.parse(ev.data) as { type: 'file-changed' | 'config-changed' }
      for (const h of syncHandlers) h(data.type)
    } catch { /* 忽略格式异常 */ }
  }
  es.onerror = () => {
    // 断线后 EventSource 会自动重连
  }
}
