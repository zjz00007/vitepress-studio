/**
 * Studio「功能扩展」目录 + 适用性判据（纯数据/纯函数，前后端与保存预检共用）。
 *
 * 分层：
 * - carrier='theme'：footer / homeBlocks / pricing / ads —— 由生成的客户端主题文件承载，
 *   与托管模式无关（custom 主题需启用融合模式）。
 * - carrier='runtime'：llms / seo / sitemap / robots —— 由托管包装内嵌运行时承载，仅托管模式生效。
 *
 * 新增一个非 VitePress 原生功能（改动清单，尽量做到只有一处）：
 * 1. FEATURE_GROUPS 登记（id/图标/一句话说明/载体/**主控件形态**）；
 * 2. FEATURE_CONFIG_KEYS 登记配置键（结构校验白名单从这里派生）；
 * 3. resolveFeatureState 补启用判据（switch 有穷尽性检查，漏写编译失败）；
 * 4. FeaturesView 补详情面板（`v-show="activeId === '<id>'"`，由 features.test.ts 的回归锁兜底）；
 * 5. 载体侧补实现：theme 载体的生成逻辑（server/theme.ts）、runtime 载体的构建钩子（server/managed.ts）。
 */

import type { StudioAttachMode, StudioConfig } from './types.js'

export type FeatureCarrier = 'theme' | 'runtime'

export type FeatureId = 'footer' | 'homeBlocks' | 'pricing' | 'ads' | 'llms' | 'seo' | 'sitemap' | 'robots'

/** 左栏图标 id（FeaturesView 内置 SVG 映射，新增功能时在这里登记一种图形） */
export type FeatureIcon = 'blocks' | 'pricing' | 'footer' | 'ads' | 'llms' | 'seo' | 'sitemap' | 'robots'

/**
 * 详情头主控件的形态（**不做假统一开关**）：
 * - switch：单一 enabled 开关，开/关即启用/关闭；
 * - count：没有统一开关，只显示计数（首页区块靠条目存在、SEO 是两个独立子开关）；
 * - none：无主控件（留作扩展）。
 */
export type FeatureMaster = 'switch' | 'count' | 'none'

/**
 * robots.txt 默认规则（与托管运行时同源）：
 * 允许全部抓取，并声明 AI 内容使用信号；Sitemap 行由站点网址在构建时自动追加。
 */
export const DEFAULT_ROBOTS_CONTENT = [
  'User-agent: *',
  'Allow: /',
  'Content-Signal: search=yes, ai-train=yes, ai-input=yes'
].join('\n')

export interface FeatureMeta {
  id: FeatureId
  name: string
  /** 详情头的一句话说明（用户语言，不出现「载体 / 生成态」等实现术语） */
  summary: string
  /** 左栏图标 */
  icon: FeatureIcon
  /** 详情面板的选中 key（主从双栏里唯一标识一项功能） */
  key: string
  carrier: FeatureCarrier
  /** 详情头主控件形态（见 FeatureMaster 注释） */
  master: FeatureMaster
}

export interface FeatureGroup {
  id: string
  name: string
  desc: string
  carrier: FeatureCarrier
  items: FeatureMeta[]
}

export const FEATURE_GROUPS: FeatureGroup[] = [
  {
    id: 'content',
    name: '页面内容',
    desc: '站点页面上的可见内容，由 Studio 生成的主题文件渲染；已有自定义主题时需启用融合模式。',
    carrier: 'theme',
    items: [
      {
        id: 'homeBlocks',
        name: '首页区块',
        summary: '在官方首页下方追加 CTA 横幅、链接卡片组与图片墙，并可调整与价格方案的先后顺序。',
        icon: 'blocks',
        key: 'homeBlocks',
        carrier: 'theme',
        master: 'count'
      },
      {
        id: 'pricing',
        name: '价格方案',
        summary: '用多档套餐卡片展示价格、权益与购买按钮。',
        icon: 'pricing',
        key: 'pricing',
        carrier: 'theme',
        master: 'switch'
      },
      {
        id: 'footer',
        name: '富页脚',
        summary: '用 Logo、版权、备案号与自定义链接替换默认页脚。',
        icon: 'footer',
        key: 'footer',
        carrier: 'theme',
        master: 'switch'
      },
      {
        id: 'ads',
        name: '自定义广告位',
        summary: '文档页右侧的图片广告，与官方 Carbon Ads 并存。',
        icon: 'ads',
        key: 'ads',
        carrier: 'theme',
        master: 'switch'
      }
    ]
  },
  {
    id: 'build',
    name: '构建增强',
    desc: '由托管包装内嵌的构建钩子实现，仅在托管模式下生效。',
    carrier: 'runtime',
    items: [
      {
        id: 'llms',
        name: 'llms.txt',
        summary: '生成面向 AI 的站点索引，方便大模型抓取内容。',
        icon: 'llms',
        key: 'llms',
        carrier: 'runtime',
        master: 'switch'
      },
      {
        id: 'seo',
        name: 'SEO 增强',
        summary: '自动补全 canonical、社交分享标签与页面摘要。',
        icon: 'seo',
        key: 'seo',
        carrier: 'runtime',
        master: 'count'
      },
      {
        id: 'sitemap',
        name: 'sitemap.xml',
        summary: '生成站点地图，便于搜索引擎收录。',
        icon: 'sitemap',
        key: 'sitemap',
        carrier: 'runtime',
        master: 'switch'
      },
      {
        id: 'robots',
        name: 'robots.txt',
        summary: '生成爬虫规则文件，并可自动声明 sitemap 地址。',
        icon: 'robots',
        key: 'robots',
        carrier: 'runtime',
        master: 'switch'
      }
    ]
  }
]

// ---------- 配置键名单（结构校验**唯一来源**，服务端 isValidFeatures 从这里取） ----------

/**
 * `features.<id>` 内允许出现的键（`__` 前缀的拖拽字段另外放行）。
 * 新增功能只改这里；`Record<FeatureId, …>` 保证漏登记直接编译失败。
 */
export const FEATURE_CONFIG_KEYS: Record<FeatureId, readonly string[]> = {
  footer: ['enabled', 'logo', 'copyright', 'icp', 'policeCode', 'links'],
  /** homeBlocks 是数组，条目结构随 type 变化，逐 type 校验，无键白名单 */
  homeBlocks: [],
  pricing: ['enabled', 'title', 'description', 'plans'],
  ads: ['enabled', 'items'],
  llms: ['enabled', 'intro'],
  seo: ['perPageMeta', 'autoDescription'],
  sitemap: ['enabled', 'lastmodFromFile'],
  robots: ['enabled', 'autoSitemap', 'content']
}

/** features 内嵌数组条目的键名单（同一处维护，避免校验器里散落字面量） */
export const FEATURE_ITEM_KEYS = {
  footerLink: ['text', 'link', 'target'],
  pricingPlan: [
    'name', 'icon', 'description', 'price', 'priceSuffix', 'note',
    'buttonText', 'buttonLink', 'recommended', 'recommendedText', 'features'
  ],
  pricingFeature: ['text', 'included'],
  /** title/description 为历史字段（UI 已不提供输入），填了仍须是字符串 */
  adItem: ['title', 'image', 'description', 'link']
} as const

/** 全部功能 id（校验 features 顶层键用，顺序与目录一致） */
export const FEATURE_IDS: readonly FeatureId[] = FEATURE_GROUPS.flatMap((g) => g.items.map((i) => i.id))

/**
 * features 顶层的「非功能」配置键。
 * `homeOrder` 只描述首页区块的版式顺序，本身不是一个可开关的功能，
 * 因此不能算进 FEATURE_IDS（左栏目录 / 状态点 / 面板注册表都不该出现它）；
 * 但结构校验的顶层白名单必须放行，所以单独登记在这里。
 */
export const FEATURE_EXTRA_KEYS = ['homeOrder'] as const

/** 由构建期运行时（托管包装）承载的功能 id —— theme 载体的功能不在运行时里判断 */
export type RuntimeFeatureId = Extract<FeatureId, 'llms' | 'seo' | 'sitemap' | 'robots'>

/**
 * 托管运行时里各功能的「开关字段路径」。
 *
 * 语义与 `resolveFeatureState().on` 一致：**任一字段为 true 即视为启用**
 * （seo 没有总开关，两个子开关任一打开就算启用）。
 * `server/managed.ts` 生成包装文件时会把这张表内联进去，由运行时的
 * `__featureOn(f, id)` 统一判断；生成 JS 里**不得**再直接读 `f.xxx.enabled`，
 * 否则前端判据与构建期判据会各走一套（界面绿了、构建没产物）。
 *
 * 新增运行时功能：在这里加一行（`Record<RuntimeFeatureId, …>` 保证漏登记编译失败），
 * 再 bump `FEATURES_RUNTIME_MARKER` 让旧包装刷新。
 */
export const RUNTIME_SWITCH_PATHS: Record<RuntimeFeatureId, readonly string[]> = {
  llms: ['llms.enabled'],
  seo: ['seo.perPageMeta', 'seo.autoDescription'],
  sitemap: ['sitemap.enabled'],
  robots: ['robots.enabled']
}

// ---------- 启用状态（**唯一判据**，UI / 主题生成 / 保存预检共用） ----------

/**
 * 功能在配置里的状态，两段语义必须分开：
 * - `on`：用户视角的「已启用」——开关打开 / 区块有条目（左栏绿点、详情头开关都看它）；
 * - `effective`：真的会生效——已启用**且**有可渲染内容（广告无图无链接、价格方案无有效套餐时为 false）。
 *
 * 「开关开着但没内容」必须能被表达出来，否则会退化成「用户打开开关却看到未启用」的假象。
 */
export interface FeatureState {
  on: boolean
  effective: boolean
}

/** 计算某功能的启用状态（纯函数，不读文件系统） */
export function resolveFeatureState(config: StudioConfig, id: FeatureId): FeatureState {
  const f = config.features
  if (!f) return { on: false, effective: false }
  switch (id) {
    case 'footer': {
      const on = f.footer?.enabled === true
      return { on, effective: on }
    }
    case 'homeBlocks': {
      const on = Array.isArray(f.homeBlocks) && f.homeBlocks.length > 0
      return { on, effective: on }
    }
    case 'pricing': {
      const on = f.pricing?.enabled === true
      // 与 server/theme.ts 的 pricingHasContent 同一口径：至少一个套餐有名称/价格/权益
      const effective = on && (f.pricing?.plans ?? []).some(
        (p) => !!p && (!!p.name || !!p.price || (p.features?.length ?? 0) > 0)
      )
      return { on, effective }
    }
    case 'ads': {
      const on = f.ads?.enabled === true
      // 与 server/theme.ts 的 theme-data 过滤同一口径：至少一条有图或链接
      const effective = on && (f.ads?.items ?? []).some((it) => !!it && (!!it.image || !!it.link))
      return { on, effective }
    }
    case 'llms':
      return { on: f.llms?.enabled === true, effective: f.llms?.enabled === true }
    case 'seo': {
      const on = f.seo?.perPageMeta === true || f.seo?.autoDescription === true
      return { on, effective: on }
    }
    case 'sitemap': {
      const on = f.sitemap?.enabled === true
      return { on, effective: on }
    }
    case 'robots': {
      const on = f.robots?.enabled === true
      return { on, effective: on }
    }
  }
  // 穷尽性检查：新增 FeatureId 却漏写判据时，这里会编译失败
  const exhaustive: never = id
  void exhaustive
  return { on: false, effective: false }
}

/** 某功能是否「确实会生效」（= resolveFeatureState().effective，旧调用点的兼容入口） */
export function isFeatureEnabled(config: StudioConfig, id: FeatureId): boolean {
  return resolveFeatureState(config, id).effective
}

/**
 * 打开 / 关闭带 enabled 开关的功能（写回配置，调用方负责 markDirty）。
 * 只对 master==='switch' 的功能有效；homeBlocks / seo 走各自的编辑逻辑。
 * 返回是否真的改动，便于调用方决定要不要标脏。
 */
export function setFeatureEnabled(config: StudioConfig, id: FeatureId, on: boolean): boolean {
  if (featureMetaOf(id)?.master !== 'switch') return false
  if (!config.features) config.features = {}
  const bag = config.features as unknown as Record<string, Record<string, unknown> | undefined>
  bag[id] = { ...(bag[id] ?? {}), enabled: on }
  return true
}

/** 详情头「计数 chip」文案（master==='count' 的功能） */
export function featureCountLabel(config: StudioConfig, id: FeatureId): string | null {
  const f = config.features
  if (id === 'homeBlocks') return `${f?.homeBlocks?.length ?? 0} 个区块`
  if (id === 'seo') {
    const n = (f?.seo?.perPageMeta === true ? 1 : 0) + (f?.seo?.autoDescription === true ? 1 : 0)
    return `${n}/2 项开启`
  }
  return null
}

/**
 * 左栏名称右侧的次级信息（数量 / 内容缺失警告）。
 * 与状态点互补：不重复「已启用」，只在有额外信息时返回；不生效/不可用由调用方判定。
 */
export function featureNavMeta(config: StudioConfig, id: FeatureId): { text: string; warn?: boolean } | null {
  const state = resolveFeatureState(config, id)
  const f = config.features
  if (id === 'homeBlocks') {
    const n = f?.homeBlocks?.length ?? 0
    return n ? { text: `${n} 个区块` } : null
  }
  if (id === 'pricing') {
    if (!state.on) return null
    if (!state.effective) return { text: '无套餐', warn: true }
    return { text: `${f?.pricing?.plans?.length ?? 0} 个套餐` }
  }
  if (id === 'ads') {
    if (!state.on) return null
    if (!state.effective) return { text: '无广告', warn: true }
    return { text: `${f?.ads?.items?.length ?? 0} 条` }
  }
  if (id === 'seo') {
    const n = (f?.seo?.perPageMeta === true ? 1 : 0) + (f?.seo?.autoDescription === true ? 1 : 0)
    return n ? { text: `${n}/2` } : null
  }
  return null
}

/** 按 id 反查目录项（carrier / master 都在 item 上） */
export function featureMetaOf(id: FeatureId): FeatureMeta | undefined {
  return FEATURE_GROUPS.find((g) => g.items.some((i) => i.id === id))?.items.find((i) => i.id === id)
}

// ---------- 适用性判据（UI 门控 / 保存前预检共用） ----------

/** 与 ProjectInfo.themeState 对齐 */
export type StudioThemeState = 'free' | 'studio' | 'custom'

/** 判定功能可用性所需的项目状态（纯数据，便于单测） */
export interface FeatureContext {
  themeState: StudioThemeState
  /** custom 态是否可启用融合模式（存在可被遮蔽的用户入口） */
  themeComposeAvailable: boolean
  /** 当前配置里的融合模式开关 */
  compose: boolean
  attachMode: StudioAttachMode
}

/**
 * 载体是否可用：
 * - theme：无自定义主题，或 custom 已启用融合模式；
 * - runtime：仅托管模式。
 */
export function canUseCarrier(carrier: FeatureCarrier, ctx: FeatureContext): boolean {
  if (carrier === 'theme') {
    return ctx.themeState !== 'custom' || (ctx.compose && ctx.themeComposeAvailable)
  }
  return ctx.attachMode === 'managed'
}

/** 载体不可用时的用户可读原因 */
export function carrierDisabledReason(carrier: FeatureCarrier, ctx: FeatureContext): string | undefined {
  if (canUseCarrier(carrier, ctx)) return undefined
  if (carrier === 'theme') {
    return ctx.themeState === 'custom'
      ? '项目已有自定义主题，需先在「主题管理 → 主题外观」启用融合模式'
      : '当前项目状态不支持生成主题文件'
  }
  return '构建增强仅在托管模式生效，请先在「项目概览」启用托管'
}

export interface FeatureIssue {
  id: FeatureId
  name: string
  reason: string
}

/**
 * 收集「已启用、但当前载体不可用」的功能。
 * 保存前提示与 UI 门控共用；新增功能只要登记进 FEATURE_GROUPS 就自动纳入。
 *
 * 用 `on` 而不是 `effective`：这里要告诉用户的是「你打开的这个功能不会生效」，
 * 开关没打开时无需警告（空内容由左栏的「无套餐 / 无广告」单独提示）。
 */
export function collectUnavailableFeatures(config: StudioConfig, ctx: FeatureContext): FeatureIssue[] {
  const issues: FeatureIssue[] = []
  for (const group of FEATURE_GROUPS) {
    if (canUseCarrier(group.carrier, ctx)) continue
    const reason = carrierDisabledReason(group.carrier, ctx) ?? '当前不可用'
    for (const item of group.items) {
      if (resolveFeatureState(config, item.id).on) {
        issues.push({ id: item.id, name: item.name, reason })
      }
    }
  }
  return issues
}
