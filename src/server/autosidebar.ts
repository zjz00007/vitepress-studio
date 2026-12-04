import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import type { SidebarItem, SidebarValue } from '../shared/types.js'
import { extractTitle, toRoute } from './pages.js'

export type SortRule = 'filename' | 'number-prefix' | 'created'

export interface GenerateOptions {
  srcDirAbs: string
  /** 扫描范围目录（相对 srcDir，POSIX），'' 表示整个文档目录 */
  scopeDir: string
  sortRule: SortRule
}

interface ScannedEntry {
  /** 路由形式（无前导 /），index -> '' */
  route: string
  name: string
  isDir: boolean
  children?: ScannedEntry[]
}

/**
 * 扫描范围目录生成侧边栏结构（仅结构，不含合并逻辑）。
 * 目录 -> 分组（text 取目录名），文件 -> 链接（标题提取）。
 */
export function generateSidebar(opts: GenerateOptions): SidebarItem[] {
  const scopeAbs = path.resolve(opts.srcDirAbs, opts.scopeDir.replace(/\\/g, '/'))
  const rootWithSep = opts.srcDirAbs.endsWith(path.sep) ? opts.srcDirAbs : opts.srcDirAbs + path.sep
  if (!scopeAbs.startsWith(rootWithSep) && scopeAbs !== opts.srcDirAbs) {
    throw new Error(`非法目录: ${opts.scopeDir}`)
  }
  if (!fs.existsSync(scopeAbs)) return []

  const scan = (dir: string, depth: number): ScannedEntry[] => {
    if (depth > 12) return []
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const out: ScannedEntry[] = []
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        out.push({ name: e.name, route: toRoute(opts.srcDirAbs, full), isDir: true, children: scan(full, depth + 1) })
      } else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) {
        out.push({ name: e.name, route: toRoute(opts.srcDirAbs, full), isDir: false })
      }
    }
    out.sort(sortEntries(opts.sortRule, dir))
    return out
  }

  const scanned = scan(scopeAbs, 0)
  return scanned.map(toSidebarItem).filter((i): i is SidebarItem => i !== null)

  function toSidebarItem(entry: ScannedEntry): SidebarItem | null {
    if (!entry.isDir) {
      return {
        text: extractTitle(path.resolve(opts.srcDirAbs, entry.route === '' ? 'index.md' : entry.route + '.md')),
        link: '/' + entry.route
      }
    }
    const items = (entry.children ?? [])
      .filter((c) => c.isDir || !/^index\.(md|markdown)$/i.test(c.name))
      .map(toSidebarItem)
      .filter((i): i is SidebarItem => i !== null)
    if (items.length === 0) return null
    return { text: entry.name, items }
  }
}

function sortEntries(rule: SortRule, dir: string): (a: ScannedEntry, b: ScannedEntry) => number {
  return (a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    if (rule === 'number-prefix') {
      const na = leadingNumber(a.name)
      const nb = leadingNumber(b.name)
      if (na !== null && nb !== null && na !== nb) return na - nb
    } else if (rule === 'created') {
      const ta = birthTime(path.join(dir, a.name))
      const tb = birthTime(path.join(dir, b.name))
      if (ta !== tb) return ta - tb
    }
    return a.name.localeCompare(b.name, 'zh-CN')
  }
}

function leadingNumber(name: string): number | null {
  const m = /^(\d+)[\s\-_.]/.exec(name)
  return m ? Number.parseInt(m[1], 10) : null
}

function birthTime(p: string): number {
  try {
    return fs.statSync(p).birthtimeMs
  } catch {
    return 0
  }
}

function collectLinks(items: SidebarItem[], set: Set<string>): void {
  for (const item of items) {
    if (item.link) set.add(item.link)
    if (item.items) collectLinks(item.items, set)
  }
}

/**
 * 「只增不删」合并：generated 中尚不存在的新条目追加到对应位置，
 * 已有条目顺序与内容完全不动；文件删除不产生任何移除。
 */
export function mergeAddOnly(existing: SidebarItem[], generated: SidebarItem[]): SidebarItem[] {
  const result = [...existing]
  const knownLinks = new Set<string>()
  collectLinks(existing, knownLinks)

  const mergeInto = (target: SidebarItem[], source: SidebarItem[]): SidebarItem[] => {
    const out = [...target]
    for (const item of source) {
      if (!item.items) {
        if (!item.link || knownLinks.has(item.link)) continue
        out.push(item)
        knownLinks.add(item.link)
      } else {
        const idx = out.findIndex((o) => o.text === item.text && o.items)
        if (idx >= 0) {
          out[idx] = { ...out[idx], items: mergeInto(out[idx].items!, item.items) }
        } else {
          // 新分组：内部仍需过滤掉已在别处存在的链接，避免重复
          const filtered = item.items.filter((c) => !c.link || !knownLinks.has(c.link))
          if (filtered.length > 0) {
            for (const c of filtered) if (c.link) knownLinks.add(c.link)
            out.push({ ...item, items: filtered })
          }
        }
      }
    }
    return out
  }

  return mergeInto(result, generated)
}

/** 从 studio 配置取出多路径侧边栏的记录形态 */
export function normalizeSidebar(sb: SidebarValue | undefined): Record<string, SidebarItem[]> {
  if (Array.isArray(sb)) return { '/': sb }
  if (sb && typeof sb === 'object') return sb as Record<string, SidebarItem[]>
  return {}
}
