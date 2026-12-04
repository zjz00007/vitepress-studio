import fs from 'node:fs'
import path from 'node:path'
import type { NavLink, StudioConfig, ThemeConfig } from '../shared/types.js'
import { normalizeSidebar } from './autosidebar.js'

export interface BrokenLink {
  /** 链接文本 */
  text: string
  link: string
  /** 发现位置，如 sidebar['/guide/'] 或 nav[0] */
  where: string
}

/** 收集 nav / sidebar 中所有站点内部链接，检查目标文档是否存在 */
export function findBrokenLinks(config: StudioConfig, srcDirAbs: string): BrokenLink[] {
  const broken: BrokenLink[] = []
  const tc = (config.themeConfig ?? {}) as ThemeConfig

  const check = (link: string, text: string, where: string): void => {
    if (!link || !link.startsWith('/') || link.startsWith('//')) return
    const route = link.replace(/^\/+/, '').replace(/\/$/, '')
    // 路由 -> 文件候选：route.md、route/index.md
    const candidates = route === '' ? ['index.md'] : [`${route}.md`, `${route}/index.md`]
    const exists = candidates.some((c) => fs.existsSync(path.join(srcDirAbs, c)))
    if (!exists) broken.push({ text, link, where })
  }

  const walkNav = (items: NavLink[], where: string): void => {
    items.forEach((item, i) => {
      check(item.link ?? '', item.text, `${where}[${i}]`)
      if (item.items) walkNav(item.items, `${where}[${i}].items`)
    })
  }
  if (tc.nav) walkNav(tc.nav, 'nav')

  const walkSidebar = (items: { text: string; link?: string; items?: unknown[] }[], where: string): void => {
    items.forEach((item, i) => {
      check(item.link ?? '', item.text, `${where}[${i}]`)
      if (Array.isArray(item.items)) walkSidebar(item.items as never, `${where}[${i}].items`)
    })
  }
  for (const [prefix, items] of Object.entries(normalizeSidebar(tc.sidebar))) {
    walkSidebar(items as never, `sidebar['${prefix}']`)
  }

  return broken
}
