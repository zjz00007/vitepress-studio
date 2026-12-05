/**
 * VitePress Studio 共享类型定义（前后端共用）
 *
 * studio.config.json 本身就是一个「部分 VitePress 配置」：
 * 通过展开运算符合并进 config.mts 后即为标准 VitePress 配置。
 */

/** 顶部导航项（VitePress NavLink 子集，支持下拉分组） */
export interface NavLink {
  text: string
  link?: string
  activeMatch?: string
  target?: string
  rel?: string
  /** 外链是否隐藏图标 */
  noIcon?: boolean
  /** 存在则为下拉二级导航 */
  items?: NavLink[]
}

/** 侧边栏条目（VitePress SidebarItem 子集） */
export interface SidebarItem {
  text: string
  link?: string
  /** 分组折叠状态（仅分组有效） */
  collapsed?: boolean
  /** 子项链接的基路径 */
  base?: string
  /** 上一篇/下一篇显示的自定义文字 */
  docFooterText?: string
  rel?: string
  target?: string
  /** 存在则为分组 */
  items?: SidebarItem[]
}

/** 多路径侧边栏：路由前缀 -> 侧边栏条目数组 */
export type SidebarValue = SidebarItem[] | Record<string, SidebarItem[]>

/** VitePress ThemeableImage */
export type ThemeableImage =
  | string
  | { src: string; alt?: string }
  | { light: string; dark: string; alt?: string }

export type SocialLinkIcon = string | { svg: string }

export interface SocialLink {
  icon: SocialLinkIcon
  link: string
  ariaLabel?: string
}

export interface FooterConfig {
  message?: string
  copyright?: string
}

/** 本地搜索界面文案（VitePress local search options.locales[localeIndex].translations） */
export interface LocalSearchTranslations {
  button?: { buttonText?: string; buttonAriaLabel?: string }
  modal?: {
    displayDetails?: string
    resetButtonTitle?: string
    backButtonTitle?: string
    noResultsText?: string
    footer?: {
      selectText?: string
      selectKeyAriaLabel?: string
      navigateText?: string
      navigateUpKeyAriaLabel?: string
      navigateDownKeyAriaLabel?: string
      closeText?: string
      closeKeyAriaLabel?: string
    }
  }
}

/** head 标签条目：['meta', { name: '...', content: '...' }] 或 ['script', {...}, 'code'] */
export type HeadConfig =
  | [string, Record<string, string>]
  | [string, Record<string, string>, string]

/** 深色模式策略（VitePress app 级 appearance） */
export type AppearanceConfig = boolean | 'dark' | 'force-dark' | 'force-auto'

/** 最后更新时间文案/格式（VitePress themeConfig.lastUpdated） */
export interface LastUpdatedOptions {
  text?: string
  /** Intl.DateTimeFormatOptions，额外支持 forceLocale */
  formatOptions?: Record<string, unknown>
}

/** 大纲层级：数字 / [最小,最大] / 'deep' */
export type OutlineLevel = number | [number, number] | 'deep'

export interface SearchConfig {
  provider: 'local' | 'algolia'
  /**
   * 搜索选项。VitePress 1.6.4 的 Algolia 参数必须放在 options 下：
   * search: { provider: 'algolia', options: { appId, apiKey, indexName } }
   */
  options?: {
    // Algolia
    appId?: string
    apiKey?: string
    indexName?: string
    // 本地搜索文案，键为 localeIndex（单语言站点为 'root'）
    locales?: Record<string, { translations?: LocalSearchTranslations }>
    [k: string]: unknown
  }
}

export interface EditLinkConfig {
  pattern?: string
  text?: string
}

/** 404 页面文案（VitePress 默认主题 themeConfig.notFound） */
export interface NotFoundConfig {
  code?: string
  title?: string
  quote?: string
  linkLabel?: string
  linkText?: string
}

/** studio.config.json 顶层结构（Studio 可视化管理的字段子集） */
export interface StudioConfig {
  title?: string
  /** 页面标题后缀；字符串支持 :title 占位，false 表示禁用后缀 */
  titleTemplate?: string | false
  description?: string
  lang?: string
  base?: string
  /** 站点完整地址（如 https://example.com），用于拼出 og:image / og:url 等绝对地址 */
  siteUrl?: string
  /** 额外注入 <head> 的标签（favicon / meta / 统计脚本等） */
  head?: HeadConfig[]
  /** 去掉 URL 末尾的 .html */
  cleanUrls?: boolean
  /** 构建时忽略失效链接；自定义列表只支持字符串（正则/函数需留在 config.mts） */
  ignoreDeadLinks?: boolean | 'localhostLinks' | string[]
  /** 深色模式策略 */
  appearance?: AppearanceConfig
  /** 是否启用 Git 最后更新时间 */
  lastUpdated?: boolean
  /** 栏目中文名映射：key 为栏目目录路由名（如 guide），value.label 为中文显示名 */
  columns?: Record<string, { label: string }>
  themeConfig?: ThemeConfig
}

export interface ThemeConfig {
  nav?: NavLink[]
  sidebar?: SidebarValue
  logo?: ThemeableImage
  siteTitle?: string | false
  socialLinks?: SocialLink[]
  footer?: FooterConfig
  search?: SearchConfig | false
  editLink?: EditLinkConfig | false
  /** 是否启用 Git 最后更新时间（1.6.4 推荐用 app 级 lastUpdated） */
  lastUpdated?: LastUpdatedOptions
  outline?: { level?: OutlineLevel; label?: string }
  /** 目录栏位置：true 右侧 / false 隐藏 / 'left' 左侧 */
  aside?: boolean | 'left'
  /** 正文中的外链是否显示外链图标 */
  externalLinkIcon?: boolean
  /** 多语言切换时是否改写 URL 路径 */
  i18nRouting?: boolean
  carbonAds?: { code: string; placement: string }
  /** 主题内置界面文案翻译（lang 不会自动翻译默认主题文案，需显式覆盖） */
  docFooter?: { prev?: string | false; next?: string | false }
  darkModeSwitchLabel?: string
  lightModeSwitchTitle?: string
  darkModeSwitchTitle?: string
  sidebarMenuLabel?: string
  returnToTopLabel?: string
  langMenuLabel?: string
  skipToContentLabel?: string
  notFound?: NotFoundConfig
}

/** 接入模式：managed 托管（包装配置遮蔽，零文件修改）/ inject 注入 / none 未接入 */
export type StudioAttachMode = 'managed' | 'inject' | 'none'

/** 项目识别结果 */
export interface ProjectInfo {
  root: string
  /** 文档根目录（相对项目根），如 docs */
  srcDir: string
  /** .vitepress 目录绝对路径 */
  vitepressDir: string
  /** 原生配置文件相对路径（相对项目根），不存在为 null */
  configRelPath: string | null
  vitepressVersion: string | null
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun' | 'unknown'
  /** config.mts 是否已注入 studio 合并入口 */
  injected: boolean
  /** 托管模式是否已启用（存在 Studio 生成的 .vitepress/config/index.* 包装配置） */
  managed: boolean
  /** 该项目是否可行托管模式（config/index.* 遮蔽方案不被已有文件占用） */
  canManage: boolean
  /** 包装配置文件绝对路径（已生成时为实际路径，未生成时为将生成的路径；不可托管为 null） */
  wrapperPath: string | null
  /** 当前接入模式（由文件系统状态推导） */
  attachMode: StudioAttachMode
  /** Markdown 文档数量（不含 index.md） */
  pageCount: number
  isVitePressProject: boolean
  /** 原生配置中仍存在、会覆盖 studio.config.json 的字面量键（title/description/lang/base/themeConfig） */
  shadowedKeys: string[]
}

/** 深度 diff 单条记录 */
export interface DiffEntry {
  /** 点分隔字段路径，如 themeConfig.nav[2].text */
  path: string
  type: 'add' | 'remove' | 'change'
  before?: unknown
  after?: unknown
}

/** 文档页面（供内部页面选择器使用） */
export interface PageNode {
  name: string
  /** 相对 srcDir 的路径，以 / 分隔，无扩展名（路由形式） */
  route: string
  /** 仅文件节点：提取出的标题 */
  title?: string
  type: 'dir' | 'file'
  children?: PageNode[]
}

/** 文章列表条目（CMS 内容管理，排除 index.md 首页/栏目页） */
export interface PostSummary {
  relPath: string
  route: string
  title: string
  draft: boolean
  description?: string
  /** ISO 时间（文件修改时间） */
  mtime: string
}

export interface PostCreateRequest {
  title: string
  /** 所属目录（相对 srcDir 的 POSIX 路径），空为根目录 */
  dir?: string
  /** 自定义文件名（不含扩展名）；只允许 ASCII 安全字符（字母/数字/./_/-），不能含中文；缺省自动生成唯一 ID */
  slug?: string
  description?: string
  draft?: boolean
}

export interface PostCreateResponse {
  relPath: string
  hash: string
}

// ---------- 栏目管理 ----------

/** 栏目列表条目 */
export interface ColumnEntry {
  /** 栏目目录路由名（相对 srcDir 的 POSIX 路径，如 guide） */
  dir: string
  /** 中文显示名（未设置映射时为 null） */
  label: string | null
  /** 栏目内文章数（排除 index.md 栏目页） */
  articles: number
  /** 是否存在栏目页 index.md */
  hasIndex: boolean
}

export interface ColumnListResponse {
  columns: ColumnEntry[]
}

export interface ColumnCreateRequest {
  /** 中文栏目名（必填） */
  label: string
  /** 目录名（必填，不含扩展名）：小写字母、数字、连字符，且不以连字符开头/结尾 */
  slug: string
}

export interface ColumnCreateResponse {
  dir: string
  indexRel: string
}

export interface ColumnDeleteRequest {
  dir: string
}

export interface BackupRecord {
  id: string
  /** ISO 时间 */
  timestamp: string
  files: string[]
}

// ---------- API 请求/响应 ----------

export interface ConfigResponse {
  config: StudioConfig
  /** 当前磁盘配置内容的 sha1，用于乐观锁冲突检测 */
  hash: string
  injected: boolean
  /** 当前接入模式（managed / inject / none） */
  mode: StudioAttachMode
}

export interface ConfigPreviewRequest {
  config: StudioConfig
  baseHash?: string
}

export interface ConfigPreviewResponse {
  diff: DiffEntry[]
  /** 本次写入涉及的文件 */
  files: string[]
  /** 磁盘配置与 baseHash 不一致时为 true（外部已被修改） */
  conflict: boolean
}

export interface ConfigApplyRequest {
  config: StudioConfig
  baseHash?: string
  /** 是否同时执行 config.mts 入口注入（首次接入） */
  inject?: boolean
  /** 用户确认的注入后完整文件内容（服务端原样落盘，防止前后端不一致） */
  injectedContent?: string
  /** 跳过冲突检测强制覆盖 */
  force?: boolean
}

export interface ConfigApplyResponse {
  ok: boolean
  backupId: string | null
  injected: boolean
  mode: StudioAttachMode
}

export interface InjectPreviewResponse {
  canInject: boolean
  /** 无法注入时的说明 */
  reason?: string
  /** 建议写入的完整 config.mts 内容 */
  content?: string
}

export interface BackupListResponse {
  records: BackupRecord[]
}

// ---------- Phase 2：内容管理与预览 ----------

export type FileNode = {
  name: string
  relPath: string
  type: 'dir' | 'file'
  children?: FileNode[]
}

export interface FileCreateRequest {
  relPath: string
  type: 'file' | 'dir'
}

export interface FileRenameRequest {
  from: string
  to: string
}

export interface MarkdownReadResponse {
  relPath: string
  body: string
  frontmatter: Record<string, unknown>
  /** 完整原始文件内容（含 frontmatter），供源码模式整文件读写 */
  content: string
  hash: string
}

export interface MarkdownSaveRequest {
  relPath: string
  body?: string
  frontmatter?: Record<string, unknown>
  /** 乐观锁基线 hash（保存前读到的内容 hash）；与 force 二选一 */
  baseHash?: string
  /** 显式跳过乐观锁强制覆盖（仅在确认外部改动不需要保留时使用） */
  force?: boolean
}

export interface MarkdownSaveResponse {
  hash: string
}

/** 图片分类：站点素材（Logo 等）/ 内容配图；'' 为历史遗留的未分类图片 */
export type ImageCategory = 'assets' | 'content' | ''

export interface UploadRequest {
  filename: string
  /** base64 编码的图片内容 */
  data: string
  /** 目标分类（缺省视为未分类，存到 public/images 根目录） */
  category?: Exclude<ImageCategory, ''>
}

export interface UploadResponse {
  /** 站点内引用路径，如 /images/content/img-20261201-ab12cd.png */
  url: string
  /** 实际保存的分类目录 */
  category: Exclude<ImageCategory, ''> | ''
}

// ---------- 图片管理 ----------

export interface ImageItem {
  name: string
  /** 相对 srcDir 的 POSIX 路径，如 public/images/content/foo.png */
  path: string
  /** 站点引用路径，如 /images/content/foo.png */
  url: string
  /** 所属分类目录名（images 直下为 ''） */
  category: ImageCategory
  size: number
  /** ISO 时间 */
  mtime: string
}

export interface ImageListResponse {
  images: ImageItem[]
}

export interface ImageDeleteRequest {
  /** 相对 srcDir 的 POSIX 路径，如 public/images/content/foo.png */
  path: string
}

export type SidebarSortRule = 'filename' | 'number-prefix' | 'created'

export interface SidebarGenerateRequest {
  /** 侧边栏路由前缀，如 /guide/ */
  prefix: string
  /** 扫描目录（相对 srcDir），'' 为全部 */
  scopeDir: string
  sortRule: SidebarSortRule
}

export interface SidebarGenerateResponse {
  /** 本次将新增的条目数 */
  addedCount: number
  /** 合并后该前缀的完整侧边栏（只增不删），供前端写入待保存配置 */
  mergedItems: SidebarItem[]
}

export interface LinkScanResponse {
  broken: BrokenLink[]
}

export interface BrokenLink {
  text: string
  link: string
  where: string
}

export interface PreviewStatusResponse {
  running: boolean
  url: string
  port: number
  logs: string[]
  startedAt: string | null
}

// ---------- Phase 3：构建、诊断与部署 ----------

export interface BuildStats {
  pages: number
  totalBytes: number
  byExt: Array<{ ext: string; files: number; bytes: number }>
}

export interface BuildStatusResponse {
  running: boolean
  lastResult: boolean | null
  exitCode: number | null
  logs: string[]
  startedAt: string | null
  finishedAt: string | null
  stats: BuildStats | null
}

export interface DiagnosticItem {
  severity: 'error' | 'warning' | 'info'
  kind: 'broken-link' | 'missing-title' | 'missing-description' | 'invalid-frontmatter'
  file?: string
  message: string
  fixable: boolean
}

export interface DiagnosticReport {
  items: DiagnosticItem[]
  pageCount: number
}

export interface DiagnosticsFixResponse {
  fixed: number
  skipped: number
}

export type DeployPlatform = 'github-pages' | 'vercel' | 'netlify'

export interface DeployPreviewResponse {
  platform: DeployPlatform
  files: Array<{ path: string; content: string }>
}

export interface DeployApplyResponse {
  ok: boolean
  written: string[]
}

// ---------- 栏目发布（index.md 作为栏目页） ----------

export interface PublishCheckRequest {
  relPath: string
}

export interface PublishCheckResponse {
  /** false 时 reason 说明为何不可发布（如 index.md 本身、根目录文章） */
  applicable: boolean
  reason?: string
  /** 栏目目录（POSIX，如 guide） */
  dir: string
  /** 栏目页相对路径，如 guide/index.md */
  indexRel: string
  indexExists: boolean
  /** 栏目页是否已含文章列表区块 */
  hasListBlock: boolean
  /** 当前文章是否已在列表区块内 */
  inList: boolean
  articleTitle: string
  sidebar: {
    /** 路由前缀，如 /guide/ */
    prefix: string
    /** 相对客户端提供的已有侧边栏，将新增的条目数 */
    addedCount: number
  }
}

export interface PublishPreviewRequest {
  relPath: string
  /** 客户端当前侧边栏中该前缀的条目（可能含未保存修改），缺省用磁盘配置 */
  sidebarExisting?: SidebarItem[]
}

export interface PublishPreviewResponse {
  dir: string
  indexRel: string
  /** 栏目页不存在，将新建 */
  indexCreate: boolean
  indexBefore: string | null
  indexAfter: string
  /** 写入前乐观锁（indexBefore 的 sha1；新建为 null） */
  indexHash: string | null
  /** 将进入列表的文章（按 date 倒序） */
  articles: Array<{ title: string; url: string; dated: boolean }>
  sidebar: {
    prefix: string
    mergedItems: SidebarItem[]
    addedCount: number
  }
}

export interface PublishApplyRequest {
  relPath: string
  /** 预览时返回的 indexHash，冲突返回 409 */
  indexBaseHash?: string | null
}

export interface PublishApplyResponse {
  ok: boolean
  indexRel: string
  created: boolean
  hash: string
}

// ---------- 托管模式 ----------

export interface ManagedPreviewResponse {
  canManage: boolean
  /** 不可托管时的原因说明 */
  reason?: string
  /** 将生成（或已生成）的包装配置完整内容 */
  wrapperContent?: string
  /** 包装配置文件绝对路径 */
  targetPath?: string
  /** 项目当前为注入态时，切换托管需还原 config.mts：还原后的完整内容（无注入时为 null） */
  revertContent?: string | null
  /** 原生配置文件绝对路径（revertContent 的写入目标） */
  configPath?: string
}

export interface ManagedEnableRequest {
  /** 从注入态切换过来时，用户已确认还原的 config.mts 完整内容（服务端校验后写入，写前备份） */
  revertContent?: string
}

export interface ManagedEnableResponse {
  ok: boolean
  wrapperPath: string
  backupId: string | null
  reverted: boolean
}

export interface ManagedDisableResponse {
  ok: boolean
  removed: string | null
  backupId: string | null
}

// ---------- 遮蔽键接管（把 config.mts 的字面量键交给 Studio 管理） ----------

export interface ShadowPreviewResponse {
  /** 将从配置文件中移除的顶层字面量键 */
  keys: string[]
  /** 其中会写入 studio.config.json 的键（Studio 已有值的不覆盖） */
  adopted: string[]
  /** 值含函数等无法序列化内容、保留在原文件需手动处理的键 */
  manual: string[]
  /**
   * 接管后会以 Studio 现有值生效、且与站点当前生效值不同的键。
   * studio.config.json 的 diff 里看不到这些（它本来就没变），必须单独提示。
   */
  valueChanges: Array<{ key: string; live: unknown; studio: unknown }>
  /** studio.config.json 的变更 diff */
  diff: DiffEntry[]
  /** 原生配置文件相对项目根的路径 */
  configRelPath: string
  /** 配置文件改写前内容 */
  before: string
  /** 配置文件改写后内容（写入前会逐字校验） */
  after: string
  /** 配置文件当前内容 hash（乐观锁） */
  configHash: string
  /** 接管后的 studio.config.json 完整内容 */
  proposed: StudioConfig
}

export interface ShadowApplyRequest {
  keys: string[]
  after: string
  proposed: StudioConfig
  configHash: string
}

export interface ShadowApplyResponse {
  ok: boolean
  backupId: string
  /** 写入后的 studio.config.json hash */
  hash: string
  injected: boolean
  mode: StudioAttachMode
  /** 接管后的剩余遮蔽键 */
  shadowedKeys: string[]
}

// ---------- 初始化向导 ----------

export interface PackageManagerInfo {
  name: 'npm' | 'pnpm' | 'yarn' | 'bun'
  version: string | null
}

export interface SetupEnvResponse {
  nodeOk: boolean
  nodeVersion: string
  managers: PackageManagerInfo[]
  hasPackageJson: boolean
  /** 当前目录已安装 vitepress（可跳过安装步骤） */
  hasVitePress: boolean
}

export interface SetupOptions {
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun'
  /** 站点目录（相对项目根），如 docs */
  siteDir: string
  title: string
  description: string
  theme: 'default' | 'default-custom' | 'custom'
  useTs: boolean
  injectScripts: boolean
}

export type SetupPhase = 'idle' | 'init-pkg' | 'installing' | 'scaffolding' | 'done' | 'failed'

export interface SetupStatusResponse {
  phase: SetupPhase
  running: boolean
  logs: string[]
  /** 已执行/将执行的命令（原文展示，体现官方命令） */
  commands: string[]
  result: boolean | null
  /** 官方 init 自动应答失败、已降级为复制官方模板 */
  fallbackUsed: boolean
  startedAt: string | null
  finishedAt: string | null
}

export interface SetupRecheckResponse {
  ok: boolean
  info: ProjectInfo
}
