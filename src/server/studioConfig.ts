import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { HeadConfig, StudioConfig } from '../shared/types.js'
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

/**
 * theme 字段形态校验（仅主题外观：preset / brand / compose；独立导出供单测直接 import）。
 * 页面内容扩展（footer/homeBlocks/pricing/ads）与构建增强（llms/seo/sitemap/robots）见 isValidFeatures。
 * 允许前端拖拽残留的 __ 前缀键（cleanConfig 落盘前会剥离）。
 */
export function isValidTheme(v: unknown): boolean {
  if (!isPlainObject(v)) return false
  const t = v as Record<string, unknown>
  if (!Object.keys(t).every((k) => k.startsWith('__') || ['preset', 'brand', 'compose'].includes(k))) return false
  if (t.compose !== undefined && typeof t.compose !== 'boolean') return false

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
 */
export function isValidFeatures(v: unknown): boolean {
  if (!isPlainObject(v)) return false
  const f = v as Record<string, unknown>
  if (!Object.keys(f).every((k) =>
    k.startsWith('__') || ['footer', 'homeBlocks', 'pricing', 'ads', 'llms', 'seo', 'sitemap', 'robots'].includes(k)
  )) return false

  // ---- 页面内容扩展（生成态主题文件承载） ----

  if (f.footer !== undefined) {
    if (!isPlainObject(f.footer)) return false
    const ft = f.footer as Record<string, unknown>
    if (!Object.keys(ft).every((k) => k.startsWith('__') || ['enabled', 'logo', 'copyright', 'icp', 'policeCode', 'links'].includes(k))) return false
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
    if (!Object.keys(p).every((k) => k.startsWith('__') || ['enabled', 'title', 'description', 'plans'].includes(k))) return false
    if (p.enabled !== undefined && typeof p.enabled !== 'boolean') return false
    for (const key of ['title', 'description']) {
      if (p[key] !== undefined && typeof p[key] !== 'string') return false
    }
    if (p.plans !== undefined) {
      if (!Array.isArray(p.plans)) return false
      for (const plan of p.plans) {
        if (!isPlainObject(plan)) return false
        const pl = plan as Record<string, unknown>
        if (!Object.keys(pl).every((k) =>
          k.startsWith('__') ||
          ['name', 'icon', 'description', 'price', 'priceSuffix', 'note', 'buttonText', 'buttonLink', 'recommended', 'recommendedText', 'features'].includes(k)
        )) return false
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
            if (!Object.keys(it).every((k) => k.startsWith('__') || ['text', 'included'].includes(k))) return false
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
    if (!Object.keys(a).every((k) => k.startsWith('__') || ['enabled', 'items'].includes(k))) return false
    if (a.enabled !== undefined && typeof a.enabled !== 'boolean') return false
    if (a.items !== undefined) {
      if (!Array.isArray(a.items)) return false
      for (const item of a.items) {
        if (!isPlainObject(item)) return false
        const it = item as Record<string, unknown>
        // title/description 已降级为历史字段（UI 只留图片与链接），但填了仍须是字符串。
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
    if (!isBool(l.enabled) || (l.intro !== undefined && typeof l.intro !== 'string')) return false
  }
  if (f.seo !== undefined) {
    if (!isSub(f.seo)) return false
    const s = f.seo as Record<string, unknown>
    if (!isBool(s.perPageMeta) || !isBool(s.autoDescription)) return false
  }
  if (f.sitemap !== undefined) {
    if (!isSub(f.sitemap)) return false
    const s = f.sitemap as Record<string, unknown>
    if (!isBool(s.enabled) || !isBool(s.lastmodFromFile)) return false
  }
  if (f.robots !== undefined) {
    if (!isSub(f.robots)) return false
    const r = f.robots as Record<string, unknown>
    if (!isBool(r.enabled) || !isBool(r.autoSitemap)) return false
    if (r.content !== undefined && typeof r.content !== 'string') return false
  }

  return true
}

/** 计算写入 studio.config.json 的 diff（当前磁盘内容 vs 提议内容） */
export function previewConfigDiff(vitepressDir: string, proposed: StudioConfig): ReturnType<typeof deepDiff> {
  const { config: current } = readStudioConfig(vitepressDir)
  return deepDiff(current, proposed)
}
