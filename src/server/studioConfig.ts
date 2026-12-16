import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { HeadConfig, StudioConfig } from '../shared/types.js'
import { FEATURE_CONFIG_KEYS, FEATURE_EXTRA_KEYS, FEATURE_IDS, FEATURE_ITEM_KEYS } from '../shared/features.js'
import { HOME_SECTION_IDS, isHomeSectionId } from '../shared/homeLayout.js'

import { deepDiff } from './diff.js'

export const STUDIO_CONFIG_NAME = 'studio.config.json'

/** studio.config.json 允许出现的顶层键（也是「可交给 Studio 管理」的键集合） */
export const STUDIO_CONFIG_KEYS: readonly string[] = [
  'title', 'titleTemplate', 'description', 'lang', 'base', 'siteUrl',
  'head', 'cleanUrls', 'ignoreDeadLinks', 'appearance', 'lastUpdated',
  'columns', 'features', 'theme', 'themeConfig'
]

/**
 * 托管 / 注入模式下由 Studio 统一提供的配置键。
 * 用户配置里的同名字面量键会整体遮蔽它们（合并顺序有意为之），必须提示接管或移除。
 *
 * 放在这里而不是 project.ts：project.ts 与 adopt.ts 互相引用会形成模块环，
 * 常量若留在 project.ts，adopt.ts 顶层求值 ADOPTABLE_KEYS 时可能踩到暂时性死区。
 */
export const STUDIO_MANAGED_KEYS: readonly string[] = [
  'title', 'titleTemplate', 'description', 'lang', 'base', 'siteUrl',
  'head', 'cleanUrls', 'ignoreDeadLinks', 'appearance', 'lastUpdated',
  'themeConfig', 'locales'
]

/** studio.config.json 绝对路径 */
export function studioConfigPath(vitepressDir: string): string {
  return path.join(vitepressDir, STUDIO_CONFIG_NAME)
}

export function readStudioConfig(vitepressDir: string): { config: StudioConfig; hash: string; exists: boolean } {
  const file = studioConfigPath(vitepressDir)
  if (!fs.existsSync(file)) {
    return { config: {}, hash: hashOf('{}'), exists: false }
  }
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf-8')
  } catch {
    raw = '{}'
  }
  let config: StudioConfig
  try {
    config = JSON.parse(raw) as StudioConfig
  } catch {
    throw new Error(`studio.config.json 内容不是合法 JSON，请先手动修复：${file}`)
  }
  return { config, hash: hashOf(raw), exists: true }
}

export function writeStudioConfig(vitepressDir: string, config: StudioConfig): string {
  const file = studioConfigPath(vitepressDir)
  const content = JSON.stringify(withoutEmptyDescriptionMeta(config), null, 2) + '\n'
  fs.writeFileSync(file, content, 'utf-8')
  return hashOf(content)
}

/**
 * 丢掉 head 里 content 为空的 `meta[name=description]`（落盘前的清洗，所有保存路径共用）。
 *
 * 为什么必须丢：VitePress 构建时只要 head 中存在 description 就不再自动生成
 * （`isDescriptionOverridden`），空标签会原样写进静态 HTML，站点描述彻底丢失；
 * 客户端 hydration 才把它改回 siteData.description（app/composables/head.js），
 * 于是「浏览器里看着有值、查看源码是空的」。不执行 JS 的抓取工具与 SEO 审计
 * 工具看到的就是 `content=""`，而 og:description 走 transformHead 另一条链路
 * 取站点描述 —— 这就是「og:description 有值、meta description 为空」的错位来源。
 *
 * 内容非空的 description 属于「与自动生成冲突」，由 HeadEditor 的冲突条提示用户自行移除，这里不动。
 */
export function stripEmptyDescriptionMeta(head: HeadConfig[]): HeadConfig[] {
  return head.filter((entry) => {
    if (String(entry[0] ?? '').toLowerCase() !== 'meta') return true
    const attrs = entry[1] as Record<string, string> | undefined
    if (String(attrs?.name ?? '').toLowerCase() !== 'description') return true
    return String(attrs?.content ?? '').trim() !== ''
  })
}

function withoutEmptyDescriptionMeta(config: StudioConfig): StudioConfig {
  if (!Array.isArray(config.head)) return config
  const head = stripEmptyDescriptionMeta(config.head)
  return head.length === config.head.length ? config : { ...config, head }
}

export function hashOf(content: string): string {
  return crypto.createHash('sha1').update(content).digest('hex')
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const THEME_PRESET_IDS = ['default', 'ocean', 'forest', 'violet', 'rose', 'amber']

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 只允许 keys 里出现的键；拖拽残留的 `__` 前缀字段一律放行（落盘前由 cleanConfig 剥离） */
function onlyKeys(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(obj).every((k) => k.startsWith('__') || keys.includes(k))
}

/**
 * 配置里只允许图片路径，不允许内联 base64 大图。
 *
 * 为什么必须挡：studio.config.json 会进 diff 预览、20 份备份、SSE 与 hash 计算，
 * 一张 2MB 的 base64 截图就能把它撑到十几 MB（每个备份再复制一份）。
 * 4KB 以下的小图标放行，兼容历史数据。
 */
const MAX_INLINE_IMAGE_CHARS = 4096

function hasOversizedInlineImage(value: unknown, depth = 0): boolean {
  if (depth > 8) return false
  if (typeof value === 'string') {
    return value.length > MAX_INLINE_IMAGE_CHARS && /^data:image\//i.test(value)
  }
  if (Array.isArray(value)) return value.some((v) => hasOversizedInlineImage(v, depth + 1))
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((v) =>
      hasOversizedInlineImage(v, depth + 1)
    )
  }
  return false
}

/**
 * theme 字段形态校验（仅主题外观：preset / brand / compose；独立导出供单测直接 import）。
 * 页面内容扩展（footer/homeBlocks/pricing/ads）与构建增强（llms/seo/sitemap/robots）见 isValidFeatures。
 * 允许前端拖拽残留的 __ 前缀键（cleanConfig 落盘前会剥离）。
 */
export function isValidTheme(v: unknown): boolean {
  if (!isPlainObject(v)) return false
  const t = v as Record<string, unknown>
  if (!Object.keys(t).every((k) => k.startsWith('__') || ['preset', 'brand', 'compose', 'customCss'].includes(k))) return false
  if (t.compose !== undefined && typeof t.compose !== 'boolean') return false
  if (t.customCss !== undefined && typeof t.customCss !== 'string') return false

  if (t.preset !== undefined && typeof t.preset !== 'string') return false
  if (typeof t.preset === 'string' && !THEME_PRESET_IDS.includes(t.preset)) return false

  if (t.brand !== undefined) {
    if (!isPlainObject(t.brand)) return false
    const b = t.brand as Record<string, unknown>
    if (!Object.keys(b).every((k) => k.startsWith('__') || ['light', 'dark'].includes(k))) return false
    for (const key of ['light', 'dark']) {
      const val = b[key]
      if (val !== undefined && (typeof val !== 'string' || !HEX_COLOR_RE.test(val))) return false
    }
  }

  return true
}

/**
 * features 字段形态校验（Studio 扩展功能，独立导出供单测直接 import）。
 * 页面内容类 footer/homeBlocks/pricing/ads + 构建增强类 llms/seo/sitemap/robots。
 *
 * **键名单不写字面量**：顶层键与各功能允许的键都来自 shared/features.ts
 * （FEATURE_CONFIG_KEYS / FEATURE_ITEM_KEYS），否则新增功能时要同步改三处、漏一处就静默放过。
 */
export function isValidFeatures(v: unknown): boolean {
  if (!isPlainObject(v)) return false
  const f = v as Record<string, unknown>
  if (!onlyKeys(f, [...FEATURE_IDS, ...FEATURE_EXTRA_KEYS])) return false
  // 内联 base64 大图会把 diff / 备份 / SSE 全部拖垮：配置只存路径，图片走上传接口
  if (hasOversizedInlineImage(f)) return false

  // 首页区块顺序（非功能键，只校验形态）：未知 id / 重复项直接拒绝，避免落盘脏数据
  if (f.homeOrder !== undefined) {
    if (!Array.isArray(f.homeOrder) || f.homeOrder.length > HOME_SECTION_IDS.length) return false
    const seen = new Set<string>()
    for (const id of f.homeOrder) {
      if (!isHomeSectionId(id) || seen.has(id)) return false
      seen.add(id)
    }
  }

  // ---- 页面内容扩展（生成态主题文件承载） ----

  if (f.footer !== undefined) {
    if (!isPlainObject(f.footer)) return false
    const ft = f.footer as Record<string, unknown>
    if (!onlyKeys(ft, FEATURE_CONFIG_KEYS.footer)) return false
    if (ft.enabled !== undefined && typeof ft.enabled !== 'boolean') return false
    for (const key of ['copyright', 'icp', 'policeCode']) {
      if (ft[key] !== undefined && typeof ft[key] !== 'string') return false
    }
    if (ft.logo !== undefined && typeof ft.logo !== 'string' && !isPlainObject(ft.logo)) return false
    if (ft.links !== undefined) {
      if (!Array.isArray(ft.links)) return false
      for (const link of ft.links) {
        if (!isPlainObject(link)) return false
        const l = link as Record<string, unknown>
        if (!onlyKeys(l, FEATURE_ITEM_KEYS.footerLink)) return false
        // text 是展示内容（必填）；link 可留空 → 页脚仅显示纯文字
        if (typeof l.text !== 'string') return false
        if (l.link !== undefined && typeof l.link !== 'string') return false
        if (l.target !== undefined && typeof l.target !== 'string') return false
      }
    }
  }

  if (f.homeBlocks !== undefined) {
    if (!Array.isArray(f.homeBlocks)) return false
    for (const block of f.homeBlocks) {
      if (!isPlainObject(block)) return false
      const b = block as Record<string, unknown>
      if (b.type === 'cta') {
        if (typeof b.title !== 'string') return false
        for (const key of ['description', 'primaryText', 'primaryLink', 'secondaryText', 'secondaryLink']) {
          if (b[key] !== undefined && typeof b[key] !== 'string') return false
        }
      } else if (b.type === 'cards' || b.type === 'gallery') {
        if (b.title !== undefined && typeof b.title !== 'string') return false
        if (!Array.isArray(b.items)) return false
        for (const item of b.items as unknown[]) {
          if (!isPlainObject(item)) return false
          const it = item as Record<string, unknown>
          if (b.type === 'cards' && typeof it.title !== 'string') return false
          if (b.type === 'gallery' && typeof it.image !== 'string') return false
          for (const key of Object.keys(it)) {
            if (key.startsWith('__')) continue
            if (typeof (it as Record<string, unknown>)[key] !== 'string') return false
          }
        }
      } else {
        return false
      }
    }
  }

  // 价格方案：多档套餐卡片，由生成态主题渲染进首页
  if (f.pricing !== undefined) {
    if (!isPlainObject(f.pricing)) return false
    const p = f.pricing as Record<string, unknown>
    if (!onlyKeys(p, FEATURE_CONFIG_KEYS.pricing)) return false
    if (p.enabled !== undefined && typeof p.enabled !== 'boolean') return false
    for (const key of ['title', 'description']) {
      if (p[key] !== undefined && typeof p[key] !== 'string') return false
    }
    if (p.plans !== undefined) {
      if (!Array.isArray(p.plans)) return false
      for (const plan of p.plans) {
        if (!isPlainObject(plan)) return false
        const pl = plan as Record<string, unknown>
        if (!onlyKeys(pl, FEATURE_ITEM_KEYS.pricingPlan)) return false
        if (typeof pl.name !== 'string') return false
        if (pl.recommended !== undefined && typeof pl.recommended !== 'boolean') return false
        for (const key of ['icon', 'description', 'price', 'priceSuffix', 'note', 'buttonText', 'buttonLink', 'recommendedText']) {
          if (pl[key] !== undefined && typeof pl[key] !== 'string') return false
        }
        if (pl.features !== undefined) {
          if (!Array.isArray(pl.features)) return false
          for (const item of pl.features) {
            if (!isPlainObject(item)) return false
            const it = item as Record<string, unknown>
            if (!onlyKeys(it, FEATURE_ITEM_KEYS.pricingFeature)) return false
            if (typeof it.text !== 'string') return false
            if (it.included !== undefined && typeof it.included !== 'boolean') return false
          }
        }
      }
    }
  }

  // 广告位：与官方 Carbon Ads 并存，由生成态主题渲染进 #aside-ads-before
  if (f.ads !== undefined) {
    if (!isPlainObject(f.ads)) return false
    const a = f.ads as Record<string, unknown>
    if (!onlyKeys(a, FEATURE_CONFIG_KEYS.ads)) return false
    if (a.enabled !== undefined && typeof a.enabled !== 'boolean') return false
    if (a.items !== undefined) {
      if (!Array.isArray(a.items)) return false
      for (const item of a.items) {
        if (!isPlainObject(item)) return false
        const it = item as Record<string, unknown>
        if (!onlyKeys(it, FEATURE_ITEM_KEYS.adItem)) return false
        // title/description 是历史字段（UI 不再提供输入），填了仍须是字符串。
        for (const key of ['title', 'image', 'description', 'link']) {
          if (it[key] !== undefined && typeof it[key] !== 'string') return false
        }
      }
    }
  }

  // ---- 构建增强（托管包装运行时承载，仅托管模式生效） ----
  const isBool = (x: unknown) => x === undefined || typeof x === 'boolean'
  const isSub = (x: unknown) => typeof x === 'object' && x !== null && !Array.isArray(x)
  if (f.llms !== undefined) {
    if (!isSub(f.llms)) return false
    const l = f.llms as Record<string, unknown>
    if (!onlyKeys(l, FEATURE_CONFIG_KEYS.llms)) return false
    if (!isBool(l.enabled) || (l.intro !== undefined && typeof l.intro !== 'string')) return false
  }
  if (f.seo !== undefined) {
    if (!isSub(f.seo)) return false
    const s = f.seo as Record<string, unknown>
    if (!onlyKeys(s, FEATURE_CONFIG_KEYS.seo)) return false
    if (!isBool(s.perPageMeta) || !isBool(s.autoDescription)) return false
  }
  if (f.sitemap !== undefined) {
    if (!isSub(f.sitemap)) return false
    const s = f.sitemap as Record<string, unknown>
    if (!onlyKeys(s, FEATURE_CONFIG_KEYS.sitemap)) return false
    if (!isBool(s.enabled) || !isBool(s.lastmodFromFile)) return false
  }
  if (f.robots !== undefined) {
    if (!isSub(f.robots)) return false
    const r = f.robots as Record<string, unknown>
    if (!onlyKeys(r, FEATURE_CONFIG_KEYS.robots)) return false
    if (!isBool(r.enabled) || !isBool(r.autoSitemap)) return false
    if (r.content !== undefined && typeof r.content !== 'string') return false
  }

  return true
}

/**
 * 计算写入 studio.config.json 的 diff（当前磁盘内容 vs 提议内容）。
 * 调用方已经读过磁盘配置时传 `current`，避免同一请求里重复读盘（迁移预览每次勾选都会走）。
 */
export function previewConfigDiff(
  vitepressDir: string,
  proposed: StudioConfig,
  current?: StudioConfig
): ReturnType<typeof deepDiff> {
  const base = current ?? readStudioConfig(vitepressDir).config
  return deepDiff(base, proposed)
}
