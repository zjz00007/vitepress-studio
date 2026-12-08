import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { StudioConfig } from '../shared/types.js'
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
  const content = JSON.stringify(config, null, 2) + '\n'
  fs.writeFileSync(file, content, 'utf-8')
  return hashOf(content)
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
 * theme 字段形态校验（独立导出供单测直接 import）。
 * 允许前端拖拽残留的 __ 前缀键（cleanConfig 落盘前会剥离）。
 */
export function isValidTheme(v: unknown): boolean {
  if (!isPlainObject(v)) return false
  const t = v as Record<string, unknown>
  if (!Object.keys(t).every((k) => k.startsWith('__') || ['preset', 'brand', 'footer', 'homeBlocks', 'ads'].includes(k))) return false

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

  if (t.footer !== undefined) {
    if (!isPlainObject(t.footer)) return false
    const f = t.footer as Record<string, unknown>
    if (!Object.keys(f).every((k) => k.startsWith('__') || ['enabled', 'logo', 'copyright', 'icp', 'policeCode', 'links'].includes(k))) return false
    if (f.enabled !== undefined && typeof f.enabled !== 'boolean') return false
    for (const key of ['copyright', 'icp', 'policeCode']) {
      if (f[key] !== undefined && typeof f[key] !== 'string') return false
    }
    if (f.logo !== undefined && typeof f.logo !== 'string' && !isPlainObject(f.logo)) return false
    if (f.links !== undefined) {
      if (!Array.isArray(f.links)) return false
      for (const link of f.links) {
        if (!isPlainObject(link)) return false
        const l = link as Record<string, unknown>
        if (typeof l.text !== 'string' || typeof l.link !== 'string') return false
        if (l.target !== undefined && typeof l.target !== 'string') return false
      }
    }
  }

  if (t.homeBlocks !== undefined) {
    if (!Array.isArray(t.homeBlocks)) return false
    for (const block of t.homeBlocks) {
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

  // 广告位：与官方 Carbon Ads 并存，由生成态主题渲染进 #aside-ads-before
  if (t.ads !== undefined) {
    if (!isPlainObject(t.ads)) return false
    const a = t.ads as Record<string, unknown>
    if (!Object.keys(a).every((k) => k.startsWith('__') || ['enabled', 'items'].includes(k))) return false
    if (a.enabled !== undefined && typeof a.enabled !== 'boolean') return false
    if (a.items !== undefined) {
      if (!Array.isArray(a.items)) return false
      for (const item of a.items) {
        if (!isPlainObject(item)) return false
        const it = item as Record<string, unknown>
        // title/description 已降级为历史字段（UI 只留图片与链接），但填了仍须是字符串。
        // 既无图片也无链接的空条目不在这里拒绝 —— 存量配置里有旧版 {title:''} 残留，
        // 在这拦会让整份配置 400 保存不了；由 buildThemeDataContent 过滤、不渲染。
        for (const key of ['title', 'image', 'description', 'link']) {
          if (it[key] !== undefined && typeof it[key] !== 'string') return false
        }
      }
    }
  }
  return true
}

/** 计算写入 studio.config.json 的 diff（当前磁盘内容 vs 提议内容） */
export function previewConfigDiff(vitepressDir: string, proposed: StudioConfig): ReturnType<typeof deepDiff> {
  const { config: current } = readStudioConfig(vitepressDir)
  return deepDiff(current, proposed)
}
