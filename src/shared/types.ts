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

/** llms.txt 自动生成（GEO：构建结束输出 dist/llms.txt，供 AI 搜索引擎引用） */
export interface LlmsFeatureConfig {
  enabled?: boolean
  /** 顶部简介段；缺省用站点 description */
  intro?: string
}

/** 页面级 SEO 增强（托管包装注入 transform 钩子实现） */
export interface SeoFeatureConfig {
  /** 每页自动补 canonical / og:url / og:title / og:description / twitter:url（依赖 siteUrl） */
  perPageMeta?: boolean
  /** 页面 frontmatter 缺 description 时，从正文首段自动提取 */
  autoDescription?: boolean
}

/** sitemap 自动生成（hostname 取 siteUrl；lastmod 按源文件 mtime 补全，适配无 git 环境） */
export interface SitemapFeatureConfig {
  enabled?: boolean
  lastmodFromFile?: boolean
}

/**
 * robots.txt 自动生成（构建结束输出 dist/robots.txt）。
 * 开关打开即覆盖 public/robots.txt 复制出的同名产物，public 源文件不受影响。
 */
export interface RobotsFeatureConfig {
  enabled?: boolean
  /** 规则正文；留空使用内置默认（允许全部抓取 + Content-Signal） */
  content?: string
  /** 按 siteUrl 自动追加 Sitemap 行；正文已含 Sitemap 时跳过。缺省视为开启 */
  autoSitemap?: boolean
}

/** Studio 原生站点功能（仅托管模式生效：包装文件内置运行时按此字段启用构建钩子） */
/**
 * Studio 原生扩展功能（VitePress 原生之外的「功能扩展」）。
 * 按各功能自己的「载体」生效，UI 统一在「功能扩展」页：
 * - 页面内容类（footer / homeBlocks / pricing / ads）：由生成的客户端主题文件承载，与托管模式无关；
 * - 构建增强类（llms / seo / sitemap / robots）：由托管包装内嵌运行时承载，仅托管模式生效。
 */
export interface StudioFeatures {
  footer?: StudioFooterConfig
  homeBlocks?: HomeBlock[]
  /**
   * 首页区块的渲染顺序（`HomeSectionId[]`）。
   * 缺省或缺少某一项时按 cta → cards → gallery → pricing 补齐；
   * 关闭 / 无内容的区块渲染时自动跳过，但位置会保留。
   */
  homeOrder?: HomeSectionId[]
  /** 价格方案（多档套餐卡片，生成态主题渲染进首页） */
  pricing?: StudioPricingConfig
  ads?: StudioAdsConfig
  llms?: LlmsFeatureConfig
  seo?: SeoFeatureConfig
  sitemap?: SitemapFeatureConfig
  robots?: RobotsFeatureConfig
}

// ---------- 主题外观（内置预设皮肤，仅官方默认主题） ----------

/** 内置主题预设 id（'default' = 官方原样，不改色） */
export type ThemePresetId = 'default' | 'ocean' | 'forest' | 'violet' | 'rose' | 'amber'

/** 品牌主色：light 用于浅色模式、dark 用于深色模式，'#rrggbb' */
export interface ThemeBrand {
  light: string
  dark: string
}

/** Studio 富页脚的单条链接 */
export interface ThemeFooterLink {
  text: string
  /** 跳转地址；留空时页脚只显示文字，不渲染成链接 */
  link?: string
  target?: string
}

/**
 * Studio 富页脚（经生成的主题文件渲染进 layout-bottom 插槽）。
 * 启用后生成 CSS 隐藏原生 .VPFooter，避免双页脚。
 * 仅当项目无自定义主题（themeState=free/studio）时可用。
 */
export interface StudioFooterConfig {
  enabled?: boolean
  logo?: ThemeableImage
  copyright?: string
  /** ICP 备案号文本（如 陕ICP备xxxxxx号），自动链接 beian.miit.gov.cn */
  icp?: string
  /** 公安备案完整文本（如「陕公网安备 61040402000129 号」），自动配官方图标并链接公安备案官网 */
  policeCode?: string
  links?: ThemeFooterLink[]
}

/** 首页区块：CTA 横幅 */
export interface HomeCtaBlock {
  type: 'cta'
  title: string
  description?: string
  primaryText?: string
  primaryLink?: string
  secondaryText?: string
  secondaryLink?: string
}

/** 首页区块：链接卡片组（图标/标题/描述/链接，类似 ToolCards） */
export interface HomeCardItem {
  icon?: string
  title: string
  details?: string
  link?: string
}

export interface HomeCardsBlock {
  type: 'cards'
  title?: string
  items: HomeCardItem[]
}

/** 首页区块：图片墙（图 + 可选链接） */
export interface HomeGalleryItem {
  image: string
  alt?: string
  link?: string
}

export interface HomeGalleryBlock {
  type: 'gallery'
  title?: string
  items: HomeGalleryItem[]
}

export type HomeBlock = HomeCtaBlock | HomeCardsBlock | HomeGalleryBlock

/**
 * 首页 Studio 区块 id（含价格方案）。
 * 渲染顺序由 `features.homeOrder` 决定；缺省时按 cta → cards → gallery → pricing。
 * 富页脚（layout-bottom）与广告位（aside）不在这个插槽，不参与排序。
 */
export type HomeSectionId = 'cta' | 'cards' | 'gallery' | 'pricing'

// ---------- 价格方案（多档套餐卡片，生成态主题渲染进首页） ----------

/** 套餐权益项；included=false 渲染为灰色「未包含」 */
export interface StudioPricingFeatureItem {
  text: string
  /** 缺省为 true */
  included?: boolean
}

/** 单个套餐卡片 */
export interface StudioPricingPlan {
  name: string
  /** Emoji / 文本或图片路径（与首页卡片图标同规则） */
  icon?: string
  /** 适用场景等一句话说明 */
  description?: string
  /** 价格主文案，如「免费」「¥ 59」 */
  price?: string
  /** 价格后缀，如「/ 月」「/ 7 天」 */
  priceSuffix?: string
  /** 价格下方的补充说明，如「按年付 ¥ 590，立省 2 个月」 */
  note?: string
  buttonText?: string
  buttonLink?: string
  /** 高亮推荐档：品牌色描边 + 角标 + 主色按钮 */
  recommended?: boolean
  /** 角标文案，缺省「推荐」 */
  recommendedText?: string
  features?: StudioPricingFeatureItem[]
}

/** 价格方案区块（features.pricing） */
export interface StudioPricingConfig {
  enabled?: boolean
  /** 区块主标题 */
  title?: string
  /** 区块副标题 */
  description?: string
  plans?: StudioPricingPlan[]
}

// ---------- 广告位（生成态主题 #aside-ads-before，与官方 Carbon Ads 并存） ----------

/** 自定义广告卡片：渲染在文档页右侧目录下方，官方 Carbon Ads 卡片在其下方 */
export interface StudioAdItem {
  /** 站点绝对路径（/images/xxx）或完整 https URL；建议本地上传避免外链图床失效 */
  image?: string
  /** 标题（历史字段，作为图片 alt 与无图时的兜底文案；新条目可不填） */
  title?: string
  description?: string
  /** 外链自动 rel="sponsored noopener noreferrer" target="_blank" */
  link?: string
}

export interface StudioAdsConfig {
  enabled?: boolean
  items?: StudioAdItem[]
}

/** studio.config.json 的 theme 字段（仅主题外观，非 VitePress 原生键） */
export interface StudioThemeConfig {
  preset?: ThemePresetId
  /** 缺省取预设 brand；'default' 预设且无 brand = 不改色 */
  brand?: ThemeBrand
  /**
   * 融合模式：项目已有自定义主题时，生成一个优先级更高的入口扩展用户主题，
   * 保留其 enhanceApp / setup / 样式 / 全局组件，只把 Layout 换成 Studio 布局，
   * 从而启用首页区块 / 价格方案 / 富页脚 / 广告位。默认关闭（custom 态仅配色注入）。
   */
  compose?: boolean
  /**
   * 自定义 CSS（等价于 VitePress 官方文档里的 .vitepress/theme/custom.css）：
   * 覆盖官方主题样式 / 重置内置组件效果。生成态写入 theme/studio/custom.css 并由入口最后引入；
   * custom 非融合态经托管运行时注入 head（与配色共用 .studio/theme-palette.css）。
   */
  customCss?: string
}

/** studio.config.json 顶层结构（Studio 可视化管理的字段子集） */
/** 单个栏目的 Studio 设置：中文名 + 是否自动生成栏目页文章列表 */
export interface ColumnConfig {
  /** 中文显示名；缺省时前端回退目录名 */
  label?: string
  /** 发布文章时是否自动重建该栏目页 index.md 的文章列表（缺省 true） */
  autoList?: boolean
}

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
  /** 栏目中文名映射与栏目页行为：key 为栏目目录路由名（如 guide） */
  columns?: Record<string, ColumnConfig>
  /** Studio 原生扩展功能（页面内容扩展 + 构建增强），见「功能扩展」 */
  features?: StudioFeatures
  /** Studio 主题外观层（预设/品牌色/融合模式），见「主题管理」 */
  theme?: StudioThemeConfig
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
  /** VitePress 原生 Carbon Ads；format 需 VitePress 1.6.4 之后的版本才消费（本机 1.6.4 忽略） */
  carbonAds?: { code: string; placement: string; format?: 'classic' | 'responsive' | 'cover' }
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
  /** 项目根 node_modules 已安装 vitepress（预览 / 构建所需项目依赖是否就绪） */
  dependenciesReady: boolean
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
  /**
   * 主题目录状态：free=无 .vitepress/theme 或仅含 Studio 生成文件（可生成主题文件）；
   * studio=Studio 主题入口在位；custom=用户自有主题文件（高级主题功能降级为仅配色注入）
   */
  themeState: 'free' | 'studio' | 'custom'
  /** custom 态是否可启用融合模式（存在可被优先级更高的入口遮蔽的用户主题入口） */
  themeComposeAvailable: boolean
  /** Studio 已生成的主题文件（相对项目根 POSIX 路径，来自 manifest） */
  studioThemeFiles: string[]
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

/**
 * 文章列表条目（CMS 内容管理）。
 * 根目录 index.md（首页）不进列表；栏目目录下的 index.md 作为「栏目页」收录并带 isColumnPage 标记，
 * 前端只允许编辑（发布 / 重命名 / 删除会破坏栏目结构，由栏目管理负责）。
 */
export interface PostSummary {
  relPath: string
  route: string
  title: string
  draft: boolean
  description?: string
  /** 是否为栏目页（目录下的 index.md，非根目录首页） */
  isColumnPage: boolean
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
  /** 本目录直属文章数（排除 index.md 栏目页） */
  articles: number
  /** 所有子栏目文章总数（不含本目录直属文章） */
  descendantArticles: number
  /** 没有直属文章、主要靠子栏目聚合的父栏目 */
  aggregate: boolean
  /** 是否存在栏目页 index.md */
  hasIndex: boolean
  /** 是否自动生成栏目页文章列表（缺省 true） */
  autoList: boolean
}

export interface ColumnListResponse {
  columns: ColumnEntry[]
}

/** 栏目页文章摘要 */
export interface ColumnArticleSummary {
  title: string
  url: string
  dated: boolean
}

/** 父栏目聚合列表中的一个分组（直属文章组或子栏目组） */
export interface ColumnArticleGroupSummary {
  /** 分组目录（相对 srcDir）；直属文章组等于父栏目目录 */
  dir: string
  label: string
  articles: ColumnArticleSummary[]
}

export interface ColumnCreateRequest {
  /** 中文栏目名（必填） */
  label: string
  /** 目录名（必填，单段，不含扩展名）：小写字母、数字、连字符，且不以连字符开头/结尾 */
  slug: string
  /** 上级栏目目录（可选，相对 srcDir 的 POSIX 路径）；缺省 = 顶级栏目 */
  parentDir?: string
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
  /** 主题文件同步规划（apply 时将生成/删除的文件，纯预览不落盘） */
  themeSummary?: ThemeSyncResult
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
  /** 写入后的 hash（客户端直接更新乐观锁，不再回读 /api/config） */
  hash: string
  /** 写盘后进入后台验证队列的凭据（不阻塞保存响应） */
  verification: VerificationRecord
  /** 主题文件同步结果（apply 写盘后执行 syncThemeFiles） */
  theme?: ThemeSyncResult
}

/**
 * 主题文件同步结果。free 态生成 .vitepress/theme/ 文件全集；
 * custom 态只产出 .vitepress/.studio/theme-palette.css 供托管 runtime 注入 head。
 * skipped 说明为何未同步（如 themeState=custom 且勾了区块/价格方案/页脚）。
 */
export interface ThemeSyncResult {
  created: string[]
  updated: string[]
  removed: string[]
  skipped?: string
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

// ---------- 媒体存储设置（工具级，不是站点配置） ----------

/** 云存储后端；每个后端各自保存配置与凭证，切换时不会互相串值 */
export type MediaCloudProviderId = 'cos' | 'oss'

/** 图片存储后端；local = 项目 public/images，cos = 腾讯云 COS，oss = 阿里云 OSS（云端均由服务端代理上传） */
export type MediaProviderId = 'local' | MediaCloudProviderId

export interface MediaSecretState {
  /** 是否已配置可用的凭证（secretId + secretKey 都在） */
  configured: boolean
  /** 脱敏后的 secretId，绝不返回明文 */
  secretId: string | null
  /** 是否配置了临时凭证 token（只返回布尔值，不返回内容） */
  sessionToken: boolean
  source: 'env' | 'file' | 'none'
}

/** 单个云存储后端已保存的非敏感配置 */
export interface MediaProviderSettingsView {
  bucket: string | null
  region: string | null
  domain: string | null
  prefix: string | null
}

/** GET /api/media/settings 的响应（只含非敏感字段 + 脱敏凭证状态） */
export interface MediaSettingsView {
  provider: MediaProviderId
  /** provider 的生效来源：环境变量 / 用户设置文件 / 默认本地 */
  providerSource: 'env' | 'file' | 'default'
  bucket: string | null
  region: string | null
  domain: string | null
  prefix: string | null
  /** 每个云后端各自的配置；未配置的后端字段为 null，切换表单时不会继承其它后端 */
  providers: Record<MediaCloudProviderId, MediaProviderSettingsView>
  /** 当前生效后端的脱敏凭证状态（兼容旧调用方） */
  secret: MediaSecretState
  /** 每个云后端各自的脱敏凭证状态 */
  secrets: Record<MediaCloudProviderId, MediaSecretState>
}

/** 保存媒体存储的非敏感设置；字段缺省 = 保持原值，空串 = 清除 */
export interface MediaSettingsUpdateRequest {
  provider?: MediaProviderId
  bucket?: string | null
  region?: string | null
  domain?: string | null
  prefix?: string | null
}

/** 保存媒体凭证；字段缺省 = 保持原值，空串 = 清除该字段 */
export interface MediaSecretsUpdateRequest {
  /** 目标后端；缺省时写入当前生效后端 */
  provider?: MediaCloudProviderId
  secretId?: string
  secretKey?: string
  sessionToken?: string
}

/** 清除媒体凭证；缺省 provider 时清除全部后端 */
export interface MediaSecretsClearRequest {
  provider?: MediaCloudProviderId
}

/** 存储连通性测试结果（test 不抛异常，失败信息直接给 UI） */
export interface MediaTestResult {
  ok: boolean
  provider: MediaProviderId
  message: string
  /** 额外诊断信息（如探测对象 key / 端点），便于排查 */
  detail?: string
}

// ---------- 可选依赖可视化安装（云存储 SDK，工具级） ----------

/** 可选依赖 id 与存储后端同名：cos → cos-nodejs-sdk-v5，oss → ali-oss */
export type OptionalDependencyId = 'cos' | 'oss'

export interface OptionalDependencyInfo {
  id: OptionalDependencyId
  packageName: string
  label: string
  /** 当前 Studio 进程能否解析到该依赖 */
  installed: boolean
  /** 解析位置：随 Studio 安装 / 站点项目 node_modules / Studio 用户目录 deps */
  location: 'studio' | 'project' | 'home' | null
  version: string | null
  installing: boolean
  /** 本次进程内最近一次可视化安装结果 */
  lastResult: 'ok' | 'failed' | null
  lastError: string | null
}

export interface DependencyInstallStatus {
  running: boolean
  id: OptionalDependencyId | null
  logs: string[]
  commands: string[]
  result: boolean | null
  error: string | null
  startedAt: string | null
  finishedAt: string | null
}

export interface DependencyStatusResponse {
  deps: OptionalDependencyInfo[]
  install: DependencyInstallStatus
}

export interface DependencyInstallRequest {
  id: OptionalDependencyId
}

// ---------- 项目依赖可视化安装（老项目缺 node_modules/vitepress 时） ----------

export type ProjectPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

export interface ProjectDepsStatusResponse {
  /** 项目根已能解析到 vitepress（node_modules/vitepress/package.json） */
  installed: boolean
  /** package.json 是否声明了 vitepress 依赖（否则 install 前直接报可读错误） */
  declared: boolean
  /** 按 lockfile / packageManager 字段推断的包管理器（实际执行若回退见日志） */
  packageManager: ProjectPackageManager
  /** 预计执行的安装命令（界面确认区展示） */
  command: string
  running: boolean
  logs: string[]
  commands: string[]
  result: boolean | null
  error: string | null
  startedAt: string | null
  finishedAt: string | null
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
  /** 实际写入的侧边栏前缀；子栏目会并入已有父级（如 /tech/） */
  prefix: string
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

/**
 * 旧同步冒烟构建结果：仅保留给 `runSmokeTest()` 兼容测试 / 外部调用。
 * 配置保存已改为 `VerificationRecord` 后台验证，不再在 apply 响应里返回 `SmokeResult`。
 * 成败只看退出码（与 BuildStatus 一致）；logTail 只回尾部，完整日志去「构建发布」看。
 */
export interface SmokeResult {
  /** passed=退出码 0；failed=非 0 或进程起不来；timeout=超过 240s 仍在跑；skipped=已有构建在进行 */
  state: 'passed' | 'failed' | 'timeout' | 'skipped'
  /** 从触发到拿到结果的耗时（skipped 为 0） */
  durationMs: number
  exitCode?: number | null
  /** state=skipped 时的说明 */
  reason?: string
  /** 失败时的日志尾部，供保存弹窗直接展示 */
  logTail: string[]
}

// ---------- 后台验证（配置写盘后的异步冒烟构建） ----------

/**
 * 后台验证状态。与 SmokeResult 的区别：
 * - 不阻塞保存请求，写盘成功后立即入队；
 * - `superseded` 表示已被更新的保存取代（旧构建结果仍保留在历史里）；
 * - `interrupted` 表示服务重启/进程被杀，绝不伪装成通过。
 */
export type VerificationState =
  | 'queued'
  | 'running'
  | 'passed'
  | 'failed'
  | 'timeout'
  | 'interrupted'
  | 'superseded'

export type VerificationReason = 'config' | 'shadow' | 'migrate' | 'manual' | 'retry'

export interface VerificationRecord {
  /** 本次验证唯一 id（revision + 随机后缀） */
  id: string
  /** 单调递增的提交序号 */
  revision: number
  state: VerificationState
  reason: VerificationReason
  queuedAt: string
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  exitCode: number | null
  /** 失败/超时时的日志尾部 */
  logTail: string[]
  /** 触发本次验证的那次写入备份；失败时可直接回滚 */
  backupId: string | null
  /** 构建输入指纹：相同则复用上次 passed，不重复构建 */
  fingerprint: string
  /** 是否真的跑了构建（指纹复用/无需构建时为 false） */
  buildRan: boolean
  /** 被哪个 revision 取代（仅 superseded） */
  supersededBy?: number
  /** 写盘前的快速检查提示（不阻断写入） */
  warnings?: string[]
}

export interface VerifyStatusResponse {
  latest: VerificationRecord | null
  history: VerificationRecord[]
  /** 构建进程当前是否在跑（手动构建也算） */
  running: boolean
  /** 是否有排队中的验证（去抖窗口内也算） */
  pending: boolean
}

export interface DiagnosticItem {
  severity: 'error' | 'warning' | 'info'
  /** robots / sitemap 由服务端诊断产生，前端只按 severity 渲染 */
  kind:
    | 'broken-link'
    | 'missing-title'
    | 'missing-description'
    | 'invalid-frontmatter'
    | 'robots'
    | 'sitemap'
    /** 首页（layout: home）误写了与文件名相同的 title，会顶掉回退的站点名称 */
    | 'home-title'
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
  /** 生成内容本身没问题、但部署后可能失效的提醒（如 GitHub Pages 未设置 base） */
  warnings?: string[]
}

export interface DeployApplyResponse {
  ok: boolean
  written: string[]
}

// ---------- 栏目发布（index.md 作为栏目页） ----------

/** 一次栏目页写入（目标栏目页或逐级父栏目聚合页） */
export interface ColumnIndexWriteSummary {
  dir: string
  relPath: string
  kind: 'target' | 'ancestor'
  /** 写入前内容 sha1；文件不存在为 null（乐观锁基准） */
  hash: string | null
  created: boolean
  /** 写入后较写入前是否真的有变化 */
  changed: boolean
  /** 已有内容但没有 Studio 列表标记（target 仅在发布流允许追加） */
  requiresMarker: boolean
}

/** 被跳过的栏目页（关闭自动列表 / 无 index.md / 无标记） */
export interface ColumnIndexSkipSummary {
  dir: string
  relPath: string
  kind: 'target' | 'ancestor'
  reason: 'disabled' | 'missing' | 'no-marker' | 'empty'
}

/** 父级栏目页当前的收录状态（发布检测用） */
export interface ColumnAncestorState {
  dir: string
  relPath: string
  exists: boolean
  hasListBlock: boolean
  autoList: boolean
  /** 当前文章是否已在该父栏目聚合页的列表区块内 */
  inList: boolean
}

export interface PublishCheckRequest {
  relPath: string
  /** 客户端当前栏目设置（可能含未保存的 autoList 开关），缺省用磁盘配置 */
  columns?: StudioConfig['columns']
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
  /** 本栏目是否开启自动列表 */
  autoList: boolean
  /** 是否需要更新栏目页（目标页或任一受管父级聚合页） */
  needsPublish: boolean
  /** 父级栏目页状态（由深到浅） */
  ancestors: ColumnAncestorState[]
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
  /** 客户端当前完整侧边栏（可能含未保存修改）；服务端自行解析归属前缀，缺省用磁盘配置 */
  sidebar?: SidebarValue
  /** 兼容旧客户端：只传某个前缀下的条目 */
  sidebarExisting?: SidebarItem[]
  /** 客户端当前栏目设置（可能含未保存的 autoList 开关），缺省用磁盘配置 */
  columns?: StudioConfig['columns']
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
  /** 本栏目是否开启自动列表 */
  autoList: boolean
  /** 目标栏目页已有内容但没有 Studio 列表标记：发布流会在文末追加区块 */
  requiresMarker: boolean
  /** 本次将写入的栏目页（目标页 + 受管父级聚合页，仅 changed=true） */
  indexWrites: ColumnIndexWriteSummary[]
  /** 本次跳过的栏目页及原因 */
  skipped: ColumnIndexSkipSummary[]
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
  /** 兼容旧客户端：目标栏目页的预览 hash，冲突返回 409 */
  indexBaseHash?: string | null
  /** 新的多文件乐观锁：relPath → 预览时返回的 hash（新建为 null） */
  indexBaseHashes?: Record<string, string | null>
  /** 客户端当前栏目设置（可能含未保存的 autoList 开关），缺省用磁盘配置 */
  columns?: StudioConfig['columns']
}

export interface PublishApplyResponse {
  ok: boolean
  indexRel: string
  created: boolean
  hash: string
  indexWrites: ColumnIndexWriteSummary[]
  skipped: ColumnIndexSkipSummary[]
}

// ---------- 栏目同步（不依赖具体文章，补齐目录列表与侧边栏） ----------

export interface ColumnSyncPreviewRequest {
  dir: string
  /** 客户端当前完整侧边栏（可能含未保存修改）；缺省用磁盘配置 */
  sidebar?: SidebarValue
  /** 客户端当前栏目设置（可能含未保存的 autoList 开关），缺省用磁盘配置 */
  columns?: StudioConfig['columns']
}

export interface ColumnSyncPreviewResponse {
  dir: string
  indexRel: string
  /** 栏目页不存在，将新建 */
  indexCreate: boolean
  indexBefore: string | null
  indexAfter: string
  /** 栏目页是否已有 Studio 文章列表标记区块 */
  hasListBlock: boolean
  /** 已有栏目页但没有标记区块：必须先手动加标记，避免重复追加 */
  requiresMarker: boolean
  /** 本栏目是否开启自动列表 */
  autoList: boolean
  /** 写入前乐观锁（indexBefore 的 sha1；新建为 null） */
  indexHash: string | null
  /** 本次将写入的栏目页（目标页 + 受管父级聚合页，仅 changed=true） */
  indexWrites: ColumnIndexWriteSummary[]
  /** 本次跳过的栏目页及原因 */
  skipped: ColumnIndexSkipSummary[]
  /** 全部文章（直属 + 子栏目），按日期倒序 */
  articles: ColumnArticleSummary[]
  /** 子栏目文章总数 */
  descendantArticles: number
  /** 按子栏目分组的列表；叶子栏目只有直属文章组 */
  groups: ColumnArticleGroupSummary[]
  sidebar: {
    prefix: string
    mergedItems: SidebarItem[]
    addedCount: number
  }
  /** 栏目页内容与侧边栏都没有变化 */
  unchanged: boolean
}

export interface ColumnSyncApplyRequest {
  dir: string
  /** 兼容旧客户端：目标栏目页的预览 hash，冲突返回 409 */
  indexBaseHash?: string | null
  /** 新的多文件乐观锁：relPath → 预览时返回的 hash（新建为 null） */
  indexBaseHashes?: Record<string, string | null>
  /** 客户端当前栏目设置（可能含未保存的 autoList 开关），缺省用磁盘配置 */
  columns?: StudioConfig['columns']
}

export interface ColumnSyncApplyResponse {
  ok: boolean
  indexRel: string
  created: boolean
  /** 栏目页内容是否真的发生变化 */
  changed: boolean
  hash: string
  indexWrites: ColumnIndexWriteSummary[]
  skipped: ColumnIndexSkipSummary[]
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
  /** 其中会写入 studio.config.json 的键（一律以站点当前生效值写入） */
  adopted: string[]
  /** 值含函数等无法序列化内容、保留在原文件需手动处理的键 */
  manual: string[]
  /**
   * Studio 侧存有、但从未生效（被 config.mts 遮蔽）且与当前生效值不同的键。
   * 接管后会被生效值覆盖 —— 这条改动在 studio.config.json 的 diff 里能看到，
   * 单独提示是为了让用户明白 Studio 那个旧值去哪了。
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
  /** 写盘后进入后台验证队列的凭据 */
  verification: VerificationRecord
}

// ---------- 迁移接管（把已有站点的核心数据吸收进 Studio，混合接管） ----------

/** 可接管键（含动态生成标记） */
export interface MigrateKeyItem {
  key: string
  /** 值由运行时计算生成（如函数产出的侧边栏）：接管后冻结为静态快照，需用户确认 */
  dynamic: boolean
  /** 当前值摘要（展示用，已截断） */
  summary: string
}

export interface MigrateManualItem {
  key: string
  reason: string
}

export interface MigrateKeepItem {
  key: string
  /** hook=构建钩子/函数值；unsupported=Studio 暂不管理的键 */
  kind: 'hook' | 'unsupported'
  note: string
}

export interface MigrateFeaturesHint {
  /** 检测到手写 llms 生成逻辑，建议开启 features.llms */
  llms: boolean
  /** 检测到 transformPageData/transformHead，建议开启 features.seo */
  seo: boolean
  /** 检测到手写 sitemap 配置，建议开启 features.sitemap */
  sitemap: boolean
}

/**
 * 混合接管的合并入口方式：
 * managed=生成/沿用托管包装；injected=config 里已有 ...studioConfig 合并行；inject=本次写入时补上注入行。
 * 三者都没有时 studio.config.json 不会被读到，接管的键会凭空失效，因此必须落到其中之一。
 */
export type MigrateAttachMode = 'managed' | 'injected' | 'inject'

export interface MigratePreviewRequest {
  /** 本次要接管的键（缺省 = 全部可接管键） */
  keys?: string[]
  /** 用户勾选开启的 features（写入 proposed） */
  features?: StudioFeatures
  enableManaged?: boolean
}

export interface MigratePreviewResponse {
  /** esbuild/import 求值快照是否成功；false 时只有 reason 有意义 */
  evaluated: boolean
  /** 求值方式：esbuild=完整快照（含动态计算键）；import=Node 原生加载（仅托管键） */
  method?: 'esbuild' | 'import'
  reason?: string
  /** 全部可接管键（勾选状态由前端维护） */
  adopt: MigrateKeyItem[]
  /** 本次选择接管并成功从源码剥离的键（after/proposed/diff 均以此为准） */
  selected: string[]
  /** Studio 管理但无法安全剥离/序列化的键 */
  manual: MigrateManualItem[]
  /** 不接管、保留在 config.mts 继续生效的键 */
  keep: MigrateKeepItem[]
  featuresHint: MigrateFeaturesHint
  /** Studio 版会被用户已有实现顶掉/跳过的能力（勾了也不产生新效果，如实告知） */
  featuresOwned: MigrateFeaturesHint
  /** 从侧边栏/导航推导出的栏目中文名播种（不覆盖 Studio 已有条目） */
  columnsSeed: Record<string, { label: string }>
  configRelPath: string
  before: string
  after: string
  configHash: string
  proposed: StudioConfig
  diff: DiffEntry[]
  canManage: boolean
  alreadyManaged: boolean
  enableManaged: boolean
  /** 本次写入将建立的合并入口（决定 studio.config.json 是否会被读到） */
  attachMode: MigrateAttachMode
  /** 无法建立任何合并入口时的原因；非空时禁止执行迁移 */
  attachError?: string
  /** 将生成的托管包装内容（enableManaged 时返回） */
  wrapperContent?: string
}

export interface MigrateApplyRequest {
  keys: string[]
  after: string
  proposed: StudioConfig
  configHash: string
  enableManaged: boolean
}

export interface MigrateApplyResponse {
  ok: boolean
  /** 本次写入建立的合并入口（回滚时若为 inject，需注意注入行已并入该备份） */
  attachMode?: MigrateAttachMode
  backupId: string
  hash: string
  mode: StudioAttachMode
  shadowedKeys: string[]
  /** 写盘后进入后台验证队列的凭据 */
  verification: VerificationRecord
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

/** 初始化向导完成后，把脚手架生成的配置自动播种进 Studio 的结果 */
export interface SetupSeedResult {
  /** 是否真的写入了 studio.config.json 并建立了合并入口 */
  changed: boolean
  /** 已从原生配置剥离、交给 Studio 管理的键 */
  keys: string[]
  /** 最终生效的接入方式 */
  attachMode: StudioAttachMode
  /** 写前备份 id（回滚用） */
  backupId: string | null
  /** 未自动接管的原因（不阻断进入后台，用户仍可手动接管） */
  reason?: string
}

export interface SetupRecheckResponse {
  ok: boolean
  info: ProjectInfo
  seeded?: SetupSeedResult
}
