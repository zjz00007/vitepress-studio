/**
 * Studio「功能扩展」目录 + 适用性判据（纯数据/纯函数，前后端与保存预检共用）。
 *
 * 分层：
 * - carrier='theme'：footer / homeBlocks / pricing / ads —— 由生成的客户端主题文件承载，
 *   与托管模式无关（custom 主题需启用融合模式）。
 * - carrier='runtime'：llms / seo / sitemap / robots —— 由托管包装内嵌运行时承载，仅托管模式生效。
 *
 * 新增一个非 VitePress 原生功能：在 FEATURE_GROUPS 登记（key/图标/一句话说明/载体），
 * 并在 FeaturesView 补详情面板；启用判据补到 isFeatureEnabled，
 * 结构校验补到 server/studioConfig.ts 的 isValidFeatures。
 */

import type { StudioAttachMode, StudioConfig } from './types.js'

export type FeatureCarrier = 'theme' | 'runtime'

export type FeatureId = 'footer' | 'homeBlocks' | 'pricing' | 'ads' | 'llms' | 'seo' | 'sitemap' | 'robots'

/** 左栏图标 id（FeaturesView 内置 SVG 映射，新增功能时在这里登记一种图形） */
export type FeatureIcon = 'blocks' | 'pricing' | 'footer' | 'ads' | 'llms' | 'seo' | 'sitemap' | 'robots'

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
        summary: '在官方首页下方追加 CTA 横幅、链接卡片组与图片墙。',
        icon: 'blocks',
        key: 'homeBlocks',
        carrier: 'theme'
      },
      {
        id: 'pricing',
        name: '价格方案',
        summary: '用多档套餐卡片展示价格、权益与购买按钮。',
        icon: 'pricing',
        key: 'pricing',
        carrier: 'theme'
      },
      {
        id: 'footer',
        name: '富页脚',
        summary: '用 Logo、版权、备案号与自定义链接替换默认页脚。',
        icon: 'footer',
        key: 'footer',
        carrier: 'theme'
      },
      {
        id: 'ads',
        name: '自定义广告位',
        summary: '文档页右侧的图片广告，与官方 Carbon Ads 并存。',
        icon: 'ads',
        key: 'ads',
        carrier: 'theme'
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
        carrier: 'runtime'
      },
      {
        id: 'seo',
        name: 'SEO 增强',
        summary: '自动补全 canonical、社交分享标签与页面摘要。',
        icon: 'seo',
        key: 'seo',
        carrier: 'runtime'
      },
      {
        id: 'sitemap',
        name: 'sitemap.xml',
        summary: '生成站点地图，便于搜索引擎收录。',
        icon: 'sitemap',
        key: 'sitemap',
        carrier: 'runtime'
      },
      {
        id: 'robots',
        name: 'robots.txt',
        summary: '生成爬虫规则文件，并可自动声明 sitemap 地址。',
        icon: 'robots',
        key: 'robots',
        carrier: 'runtime'
      }
    ]
  }
]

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

/** 某功能在配置里是否「已启用」（与 server/theme.ts 的生成判据保持一致） */
export function isFeatureEnabled(config: StudioConfig, id: FeatureId): boolean {
  const f = config.features
  if (!f) return false
  switch (id) {
    case 'footer':
      return f.footer?.enabled === true
    case 'homeBlocks':
      return Array.isArray(f.homeBlocks) && f.homeBlocks.length > 0
    case 'pricing':
      return f.pricing?.enabled === true
    case 'ads':
      return f.ads?.enabled === true && (f.ads.items?.length ?? 0) > 0
    case 'llms':
      return f.llms?.enabled === true
    case 'seo':
      return f.seo?.perPageMeta === true || f.seo?.autoDescription === true
    case 'sitemap':
      return f.sitemap?.enabled === true
    case 'robots':
      return f.robots?.enabled === true
  }
  // 穷尽性检查：新增 FeatureId 却漏写判据时，这里会编译失败
  const exhaustive: never = id
  void exhaustive
  return false
}

export interface FeatureIssue {
  id: FeatureId
  name: string
  reason: string
}

/**
 * 收集「已启用、但当前载体不可用」的功能。
 * 保存前提示与 UI 门控共用；新增功能只要登记进 FEATURE_GROUPS 就自动纳入。
 */
export function collectUnavailableFeatures(config: StudioConfig, ctx: FeatureContext): FeatureIssue[] {
  const issues: FeatureIssue[] = []
  for (const group of FEATURE_GROUPS) {
    if (canUseCarrier(group.carrier, ctx)) continue
    const reason = carrierDisabledReason(group.carrier, ctx) ?? '当前不可用'
    for (const item of group.items) {
      if (isFeatureEnabled(config, item.id)) {
        issues.push({ id: item.id, name: item.name, reason })
      }
    }
  }
  return issues
}
