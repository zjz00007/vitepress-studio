<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, type Component } from 'vue'
import {
  createDiscreteApi,
  NButton,
  NConfigProvider,
  NEmpty,
  NSpin,
  zhCN,
  dateZhCN,
  type GlobalThemeOverrides
} from 'naive-ui'
import ProjectView from './views/ProjectView.vue'
import SetupWizardView from './views/SetupWizardView.vue'
import LoginView from './views/LoginView.vue'
import {
  applyVerificationRecord,
  discardChanges,
  handleUnauthorized,
  initAuth,
  loadAll,
  logout,
  markDirty,
  onSaved,
  onSyncEvent,
  refreshProject,
  refreshVerification,
  useStudio,
  cleanConfig,
  registerConfigActions
} from './store'
import { api, ApiError, setUnauthorizedHandler } from './api'
import VerificationBadge from './components/VerificationBadge.vue'
import type { DiffEntry } from '../../shared/types'
import { collectUnavailableFeatures } from '../../shared/features'
import type { FeatureContext } from '../../shared/features'
import { canSeeMenu } from '../../shared/auth'

// 菜单视图按需加载：首屏只加载概览页，其余视图进入时再下载对应 chunk。
const SiteConfigView = defineAsyncComponent(() => import('./views/SiteConfigView.vue'))
const NavStructureView = defineAsyncComponent(() => import('./views/NavStructureView.vue'))
const BackupView = defineAsyncComponent(() => import('./views/BackupView.vue'))
const DeployView = defineAsyncComponent(() => import('./views/DeployView.vue'))
const DiagnosticsView = defineAsyncComponent(() => import('./views/DiagnosticsView.vue'))
const MediaView = defineAsyncComponent(() => import('./views/MediaView.vue'))
const ContentView = defineAsyncComponent(() => import('./views/ContentView.vue'))
const ColumnView = defineAsyncComponent(() => import('./views/ColumnView.vue'))
const PostEditorView = defineAsyncComponent(() => import('./views/PostEditorView.vue'))
const ThemeView = defineAsyncComponent(() => import('./views/ThemeView.vue'))
const FeaturesView = defineAsyncComponent(() => import('./views/FeaturesView.vue'))
const BuildView = defineAsyncComponent(() => import('./views/BuildView.vue'))
const UsersView = defineAsyncComponent(() => import('./views/UsersView.vue'))
const AuditView = defineAsyncComponent(() => import('./views/AuditView.vue'))
const DiffPreviewModal = defineAsyncComponent(() => import('./components/DiffPreviewModal.vue'))
const ProjectDepsModal = defineAsyncComponent(() => import('./components/ProjectDepsModal.vue'))
const ChangePasswordModal = defineAsyncComponent(() => import('./components/ChangePasswordModal.vue'))

const studio = useStudio()
// App 自身不在 Provider 包裹范围内，使用独立离散 API
const { message, dialog } = createDiscreteApi(['message', 'dialog'])

// ---------- 主题（VitePress 品牌绿 + 原型圆角体系） ----------
const themeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#18a058',
    primaryColorHover: '#36ad6a',
    primaryColorPressed: '#0c7a43',
    primaryColorSuppl: '#36ad6a',
    borderRadius: '8px',
    // 与原型一致：控件内文字 13px（原型 .input / .btn / .select 均为 13px）
    fontSizeMedium: '13px'
  },
  Input: {
    fontSizeMedium: '13px'
  },
  InternalSelection: {
    fontSizeMedium: '13px'
  },
  Card: {
    borderRadius: '10px'
  }
}

// ---------- 图标（内联 SVG path，与原型 icon sprite 同源） ----------
const icons: Record<string, string> = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  columns: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="8" y1="13" x2="16" y2="13"/>',
  layout: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="9" x2="9" y2="21"/>',
  extensions: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v0a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15z"/>',
  menu: '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>',
  hammer: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>',
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  audit: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  lock: '<rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  chevron: '<polyline points="15 18 9 12 15 6"/>'
}

interface MenuItem {
  key: string
  label: string
  icon: string
  badge?: number
  /** 当前模式下不可用（本地模式的服务端专属功能），只做视觉提示，仍可点开看说明 */
  locked?: boolean
}
interface MenuGroup {
  label: string
  items: MenuItem[]
}

// ---------- 侧边菜单（分组，与原型信息架构一致） ----------
const menuGroups: MenuGroup[] = [
  { label: '概览', items: [{ key: 'project', label: '项目概览', icon: icons.grid }] },
  {
    label: '内容',
    items: [
      { key: 'content', label: '内容管理', icon: icons.file },
      { key: 'columns', label: '栏目管理', icon: icons.columns },
      { key: 'media', label: '媒体资源', icon: icons.image }
    ]
  },
  {
    label: '站点',
    items: [
      { key: 'site', label: '站点配置', icon: icons.settings },
      { key: 'nav', label: '导航配置', icon: icons.menu },
      { key: 'theme', label: '主题管理', icon: icons.layout },
      { key: 'features', label: '功能扩展', icon: icons.extensions }
    ]
  },
  {
    label: '发布',
    items: [
      { key: 'build', label: '构建发布', icon: icons.hammer },
      { key: 'deploy', label: '部署配置', icon: icons.rocket },
      { key: 'backup', label: '备份管理', icon: icons.database },
      { key: 'diagnostics', label: '项目诊断', icon: icons.activity }
    ]
  },
  {
    label: '系统',
    items: [
      { key: 'users', label: '账号管理', icon: icons.users },
      { key: 'audit', label: '审计管理', icon: icons.audit }
    ]
  }
]

const viewMap: Record<string, Component> = {
  project: ProjectView,
  site: SiteConfigView,
  nav: NavStructureView,
  columns: ColumnView,
  content: ContentView,
  'post-editor': PostEditorView,
  theme: ThemeView,
  features: FeaturesView,
  media: MediaView,
  build: BuildView,
  deploy: DeployView,
  backup: BackupView,
  diagnostics: DiagnosticsView,
  users: UsersView,
  audit: AuditView
}

const viewMeta: Record<string, { title: string; desc: string }> = {
  project: { title: '项目概览', desc: '站点状态与常用操作入口' },
  content: { title: '内容管理', desc: '文章列表、新增、编辑与发布' },
  columns: { title: '栏目管理', desc: '创建栏目并绑定中文名' },
  theme: { title: '主题管理', desc: '主题外观与官方首页配置' },
  features: { title: '功能扩展', desc: '首页区块、价格方案、富页脚、广告位与构建增强' },
  media: { title: '媒体资源', desc: '统一管理站点图片，支持分类与复制引用路径' },
  site: { title: '站点配置', desc: '全局站点参数' },
  nav: { title: '导航配置', desc: '管理顶部导航与各栏目侧边栏' },
  build: { title: '构建发布', desc: '静态构建、产物统计与日志' },
  deploy: { title: '部署配置', desc: '生成部署配置与 FTP 发布指引' },
  backup: { title: '备份管理', desc: '写入前自动备份，支持一键回滚' },
  diagnostics: { title: '项目诊断', desc: '扫描失效链接与配置问题' },
  users: { title: '账号管理', desc: '管理后台账号、角色与登录权限' },
  audit: { title: '审计管理', desc: '查看登录、账号变更与关键操作记录' },
  'post-editor': { title: '编辑文章', desc: '' }
}

const activeView = computed(() => viewMap[studio.activeMenu])
const activeMeta = computed(() => viewMeta[studio.activeMenu])
const siteTitle = computed(() => String(studio.config.title ?? '') || '未命名站点')

// ---------- 账号 / 菜单权限 ----------
const menuRole = computed(() => studio.authUser?.role ?? 'admin')

// ---------- 项目依赖未安装提示（老项目缺 node_modules/vitepress） ----------
const depsModalShow = ref(false)
const showDepsBanner = computed(
  () =>
    studio.loaded &&
    studio.project?.isVitePressProject === true &&
    studio.project?.dependenciesReady === false &&
    menuRole.value === 'admin'
)
async function onDepsInstalled(): Promise<void> {
  await refreshProject()
}
/** 只在服务端模式（账号体系）下存在的功能 */
const SERVER_ONLY_MENU = new Set(['users', 'audit'])
const visibleMenuGroups = computed(() =>
  menuGroups
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => canSeeMenu(menuRole.value, item.key))
        .map((item) => ({
          ...item,
          // 本地模式没有账号体系：加锁标记，点开是说明页而不是「接口未找到」报错
          locked: !studio.authEnabled && SERVER_ONLY_MENU.has(item.key)
        }))
    }))
    .filter((group) => group.items.length > 0)
)
const roleLabel = computed(() => (menuRole.value === 'admin' ? '管理员' : '编辑'))
const userInitial = computed(() => {
  const name = studio.authUser?.displayName || studio.authUser?.username || ''
  return name.slice(0, 1).toUpperCase()
})
const passwordShow = ref(false)

async function doLogout(): Promise<void> {
  try {
    await logout()
    message.success('已退出登录')
  } catch (e) {
    message.error((e as Error).message)
  }
}

// ---------- 顶栏「预览站点」：启动 dev 服务并在新标签页打开 ----------
const previewLoading = ref(false)

async function waitPreviewReady(url: string, timeout: number): Promise<boolean> {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    try {
      await fetch(url, { mode: 'no-cors' })
      return true
    } catch {
      // dev 服务尚未就绪，继续等待
    }
    await new Promise((r) => setTimeout(r, 600))
  }
  return false
}

async function openPreview(): Promise<void> {
  if (previewLoading.value) return
  // 预览读取的是磁盘上的配置；未保存时先提醒，避免误以为修改没生效
  if (studio.dirty) {
    message.warning({
      content: '当前有未保存的修改，预览显示的是磁盘上已保存的配置，请先点底部「保存」',
      duration: 6000
    })
  }
  previewLoading.value = true
  try {
    let st = await api.previewStatus()
    if (!st.running) {
      message.loading({ content: '正在启动预览服务，首次启动需要几秒钟…', key: 'preview', duration: 0 })
      st = await api.previewStart()
      if (!st.running) {
        const reason = st.logs[st.logs.length - 1] || '预览服务启动失败'
        message.error({ content: reason, key: 'preview', duration: 6000 })
        return
      }
      const ready = await waitPreviewReady(st.url, 30000)
      if (!ready) {
        message.warning({ content: '预览服务启动较慢，已打开页面，可稍后手动刷新', key: 'preview', duration: 4000 })
      }
    }
    window.open(st.url, '_blank', 'noopener')
    message.success({ content: '预览站点已在新标签页打开', key: 'preview', duration: 2500 })
  } catch (e) {
    message.error({ content: `打开预览失败: ${(e as Error).message}`, key: 'preview', duration: 4000 })
  } finally {
    previewLoading.value = false
  }
}

// ---------- 保存流程（变更预览硬绑定） ----------

type AttachChoice = 'none' | 'inject' | 'managed'

interface SaveFlowState {
  visible: boolean
  diff: DiffEntry[]
  files: string[]
  conflict: boolean
  /** 本次保存附带的接入方式（none=仅保存配置） */
  attachMode: AttachChoice
  injectContent: string | null
  injectReason: string | null
  managedTarget: string | null
  managedRevertContent: string | null
  /** 写盘请求进行中（只包含校验/备份/写盘，通常几十毫秒；构建验证已移到后台） */
  saving: boolean
  /** 保存前提示：已启用但当前不会生效的功能 / 主题文件 skipped 原因 */
  warnings: string[]
}

const saveFlow = ref<SaveFlowState>({
  visible: false,
  diff: [],
  files: [],
  conflict: false,
  attachMode: 'none',
  injectContent: null,
  injectReason: null,
  managedTarget: null,
  managedRevertContent: null,
  saving: false,
  warnings: []
})

/** 当前项目状态 → 功能适用性上下文（与 FeaturesView 共用 shared/features 判据） */
function currentFeatureCtx(): FeatureContext {
  return {
    themeState: studio.project?.themeState ?? 'free',
    themeComposeAvailable: studio.project?.themeComposeAvailable === true,
    compose: studio.config.theme?.compose === true,
    attachMode: studio.attachMode
  }
}

async function prepareInjectPreview(): Promise<void> {
  try {
    const inj = await api.injectPreview()
    if (inj.canInject && inj.content) {
      saveFlow.value.attachMode = 'inject'
      saveFlow.value.injectContent = inj.content
    } else {
      saveFlow.value.attachMode = 'none'
      saveFlow.value.injectReason = inj.reason ?? null
    }
  } catch (e) {
    saveFlow.value.attachMode = 'none'
    saveFlow.value.injectReason = (e as Error).message
  }
}

async function openSaveFlow(): Promise<void> {
  studio.saving = true
  try {
    const preview = await api.previewConfig({
      config: cleanConfig(studio.config),
      baseHash: studio.baseHash
    })

    if (preview.diff.length === 0 && !preview.files.length) {
      message.info('没有需要保存的变更')
      studio.dirty = false
      return
    }

    saveFlow.value.diff = preview.diff
    saveFlow.value.files = preview.files
    saveFlow.value.conflict = preview.conflict

    // 未接入时准备首次接入预览：托管优先（零文件修改），不可托管回退注入
    saveFlow.value.attachMode = 'none'
    saveFlow.value.injectContent = null
    saveFlow.value.injectReason = null
    saveFlow.value.managedTarget = null
    saveFlow.value.managedRevertContent = null
    // 首次接入 / 注入属于站点配置权限，editor 不参与；editor 只保存栏目配置
    if (menuRole.value === 'admin' && studio.attachMode === 'none' && studio.project?.configRelPath) {
      if (studio.canManage) {
        try {
          const mp = await api.managedPreview()
          if (mp.canManage && mp.wrapperContent) {
            saveFlow.value.attachMode = 'managed'
            saveFlow.value.managedTarget = mp.targetPath ?? null
            saveFlow.value.managedRevertContent = mp.revertContent ?? null
          } else {
            await prepareInjectPreview()
          }
        } catch {
          await prepareInjectPreview()
        }
      } else {
        await prepareInjectPreview()
      }
    }

    // 保存前提示：已启用但当前载体不可用的功能；本次保存若能顺带启用托管，则按托管计
    const ctx = currentFeatureCtx()
    if (studio.attachMode === 'none' && saveFlow.value.attachMode === 'managed') ctx.attachMode = 'managed'
    const issues = collectUnavailableFeatures(cleanConfig(studio.config), ctx)
    const warnings = issues.map((it) => `${it.name}：${it.reason}`)
    if (!warnings.length && preview.themeSummary?.skipped) warnings.push(preview.themeSummary.skipped)
    saveFlow.value.warnings = warnings

    saveFlow.value.visible = true
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    studio.saving = false
  }
}

async function confirmSave(attach: AttachChoice): Promise<void> {
  if (saveFlow.value.saving) return
  saveFlow.value.saving = true
  try {
    const res = await api.applyConfig({
      config: cleanConfig(studio.config),
      baseHash: studio.baseHash,
      inject: attach === 'inject',
      injectedContent: attach === 'inject' ? saveFlow.value.injectContent ?? undefined : undefined
    })
    if (attach === 'managed') {
      await api.managedEnable(saveFlow.value.managedRevertContent ? { revertContent: saveFlow.value.managedRevertContent } : {})
    }
    // apply 响应已经带回新 hash / 模式 / 验证凭据：不再回读 /api/config，少一个 RTT 和一次竞态窗口
    onSaved(res.hash, res.injected, res.mode)
    applyVerificationRecord(res.verification)
    if (attach !== 'none') void refreshProject()
    saveFlow.value.visible = false
    const verifying =
      res.verification?.state === 'queued' || res.verification?.state === 'running'
    message.success(
      '配置已保存' +
        (attach === 'inject' ? '，config.mts 入口已注入' : attach === 'managed' ? '，托管模式已启用' : '') +
        (verifying ? '，正在后台验证构建' : '')
    )
    // 主题文件未同步（custom 未融合 / 入口冲突等）：保存成功但功能不会生效，必须说清楚
    if (res.theme?.skipped) {
      message.warning(`配置已保存，但主题文件未同步：${res.theme.skipped}`, { duration: 10000 })
    }
    if (res.verification?.warnings?.length) {
      message.warning(`保存前检查：${res.verification.warnings[0]}`, { duration: 8000 })
    }
    if (attach === 'inject') {
      message.info('后续修改将只写入 studio.config.json，不再触碰 config.mts', { duration: 6000 })
    }
    if (attach === 'managed') {
      message.info('后续修改只写入 studio.config.json，全程零文件改动', { duration: 6000 })
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      saveFlow.value.conflict = true
      message.warning('配置已被外部修改，请先查看冲突提示')
    } else {
      message.error((e as Error).message)
    }
  } finally {
    saveFlow.value.saving = false
  }
}

function forceOverwrite(): void {
  if (menuRole.value !== 'admin') {
    message.warning('编辑账号不能强制覆盖站点配置，已重新加载磁盘配置')
    saveFlow.value.visible = false
    void loadAll()
    return
  }
  dialog.warning({
    title: '强制覆盖？',
    content: 'studio.config.json 在磁盘上已被外部修改（可能在 IDE 中手动改过）。强制覆盖将丢失外部改动，且可在「备份管理」中回滚。是否继续？',
    positiveText: '强制覆盖',
    negativeText: '取消',
    onPositiveClick: () => confirmSave(saveFlow.value.attachMode === 'managed' ? 'managed' : 'none')
  })
}

function discard(): void {
  dialog.warning({
    title: '放弃本地修改？',
    content: '将重新加载磁盘上的配置，本地未保存的修改会全部丢失。',
    positiveText: '放弃修改',
    negativeText: '取消',
    onPositiveClick: () => discardChanges().then(() => message.info('已还原为磁盘配置'))
  })
}

let offVerifySync: (() => void) | null = null

onMounted(() => {
  registerConfigActions({ save: () => void openSaveFlow(), discard })
  setUnauthorizedHandler(handleUnauthorized)
  // 后台验证状态变化：SSE 只通知「变了」，完整状态从 /api/verify/status 拉取
  offVerifySync = onSyncEvent((type) => {
    if (type === 'verify-changed') void refreshVerification()
  })
  void initAuth().then(() => {
    // 服务端模式未登录：停在登录页，不请求业务接口（避免一串 401）
    if (studio.authEnabled && !studio.authUser) return
    return loadAll()
  })
})

onBeforeUnmount(() => {
  offVerifySync?.()
  offVerifySync = null
  registerConfigActions(null)
  setUnauthorizedHandler(null)
})

// ---------- 侧栏折叠（贴侧栏右缘圆形按钮，NLayoutSider trigger 风格） ----------
// 小屏默认收起；状态完全由按钮控制，避免 CSS 媒体查询覆盖变量导致「点了不变宽」。
const narrowQuery = typeof window !== 'undefined' ? window.matchMedia('(max-width: 900px)') : null
const collapsed = ref(narrowQuery?.matches ?? false)

function onNarrowChange(e: MediaQueryListEvent): void {
  collapsed.value = e.matches
}

onMounted(() => narrowQuery?.addEventListener('change', onNarrowChange))
onBeforeUnmount(() => narrowQuery?.removeEventListener('change', onNarrowChange))

function goMenu(key: string): void {
  if (!canSeeMenu(menuRole.value, key)) return
  studio.activeMenu = key
}
</script>

<template>
  <NConfigProvider :locale="zhCN" :date-locale="dateZhCN" :theme-overrides="themeOverrides">
    <!-- 未识别到项目：全屏初始化向导，不渲染管理外壳 -->
    <SetupWizardView v-if="studio.loaded && studio.setupRequired && !studio.error" />
    <!-- 启动探测中：先不渲染外壳，避免服务端模式闪一下后台 -->
    <div v-else-if="!studio.authChecked" class="boot-screen">
      <NSpin size="large" />
    </div>
    <!-- 服务端模式未登录：全屏登录页 -->
    <LoginView v-else-if="studio.authEnabled && !studio.authUser" />
    <div v-else class="app-shell">
      <!-- ===================== 顶栏 ===================== -->
      <header class="topbar">
        <div class="logo">V</div>
        <div class="brand">VitePress Studio</div>
        <div class="divider" />
        <button
          class="site-name"
          :title="menuRole === 'admin' ? `当前站点：${siteTitle}，点击进入站点配置` : `当前站点：${siteTitle}`"
          @click="goMenu('site')"
        >
          {{ siteTitle }}
        </button>
        <div class="spacer" />
        <span class="conn" title="本地服务已连接"><span class="conn-dot" />已连接</span>
        <VerificationBadge />
        <NButton size="small" type="primary" :loading="previewLoading" @click="openPreview">
          <svg class="icon" viewBox="0 0 24 24" style="width: 15px; height: 15px; margin-right: 4px" v-html="icons.eye" />
          预览站点
        </NButton>
        <span v-if="studio.authUser" class="user-chip">
          <span class="user-avatar">{{ userInitial }}</span>
          <span class="user-meta">
            <span class="user-name">{{ studio.authUser.displayName }}</span>
            <span class="user-role">{{ roleLabel }}</span>
          </span>
          <button type="button" class="link" @click="passwordShow = true">改密</button>
          <button type="button" class="link danger" @click="doLogout">退出</button>
        </span>
      </header>

      <!-- 项目依赖未安装提示（仅管理员可触发安装；本地模式恒为管理员） -->
      <div v-if="showDepsBanner" class="deps-banner" role="alert">
        <div class="deps-banner-text">
          <b>项目依赖未安装</b>
          <span>未在 node_modules 找到 vitepress，预览与构建会失败。请先安装项目依赖。</span>
        </div>
        <NButton size="small" type="warning" @click="depsModalShow = true">可视化安装依赖</NButton>
      </div>

      <div class="app-body" :class="{ collapsed }">
        <!-- ===================== 侧栏 ===================== -->
        <aside class="sidebar" :class="{ collapsed }">
          <template v-for="group in visibleMenuGroups" :key="group.label">
            <div class="menu-group">{{ group.label }}</div>
            <button
              v-for="item in group.items"
              :key="item.key"
              type="button"
              class="menu-item"
              :class="{ active: studio.activeMenu === item.key }"
              :aria-current="studio.activeMenu === item.key ? 'page' : undefined"
              :title="
                item.locked
                  ? collapsed
                    ? `${item.label} · 需服务端部署`
                    : '需服务端部署后使用'
                  : collapsed
                    ? item.label
                    : undefined
              "
              @click="goMenu(item.key)"
            >
              <svg class="icon" viewBox="0 0 24 24" v-html="item.icon" />
              <span class="menu-label">{{ item.label }}</span>
              <svg
                v-if="item.locked"
                class="icon menu-lock"
                viewBox="0 0 24 24"
                aria-label="需服务端部署"
                v-html="icons.lock"
              />
              <span v-if="item.badge" class="badge">{{ item.badge }}</span>
            </button>
          </template>
        </aside>

        <!-- 折叠按钮：贴在侧栏右边缘、垂直居中 -->
        <button
          class="sider-toggle"
          :title="collapsed ? '展开侧栏' : '收起侧栏'"
          :aria-label="collapsed ? '展开侧栏' : '收起侧栏'"
          @click="collapsed = !collapsed"
        >
          <svg class="icon" viewBox="0 0 24 24" v-html="icons.chevron" />
        </button>

        <!-- ===================== 主区 ===================== -->
        <main
          class="app-main"
          id="main"
          :class="{
            'app-main--fill': studio.activeMenu === 'post-editor',
            'app-main--overview': studio.activeMenu === 'project'
          }"
        >
          <template v-if="!studio.loading && studio.loaded && !studio.error">
            <!-- 独立编辑页隐藏页头，编辑器占满内容区；媒体页的上传按钮在 page-actions，由视图自行渲染页头 -->
            <div v-if="studio.activeMenu !== 'post-editor' && studio.activeMenu !== 'media'" class="page-head">
              <div>
                <div class="page-title">{{ activeMeta?.title }}</div>
                <div class="page-desc">{{ activeMeta?.desc }}</div>
              </div>
            </div>
          </template>
          <NSpin v-if="studio.loading || !studio.loaded" style="margin-top: 80px" />
          <NEmpty v-else-if="studio.error" :description="studio.error" style="margin-top: 80px" />
          <component v-else :is="activeView" @dirty="markDirty" />
        </main>
      </div>
    </div>

    <ChangePasswordModal v-if="studio.authUser" v-model:show="passwordShow" />
    <ProjectDepsModal v-model:show="depsModalShow" @installed="onDepsInstalled" />

    <DiffPreviewModal
      v-model:show="saveFlow.visible"
      :diff="saveFlow.diff"
      :files="saveFlow.files"
      :conflict="saveFlow.conflict"
      :warnings="saveFlow.warnings"
      :attach-mode="saveFlow.attachMode"
      :inject-reason="saveFlow.injectReason"
      :managed-target="saveFlow.managedTarget"
      :managed-revert="!!saveFlow.managedRevertContent"
      :busy="saveFlow.saving"
      @confirm="confirmSave"
      @force-overwrite="forceOverwrite"
    />
  </NConfigProvider>
</template>

<style scoped>
.deps-banner {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  background: #fff7e6;
  border-bottom: 1px solid #ffd591;
  color: #ad4e00;
  font-size: 13px;
}
.deps-banner-text {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}
.deps-banner-text span {
  color: #8c5a1f;
}
</style>
