import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import type { SidebarItem, SidebarValue, StudioConfig } from '../shared/types.js'
import { extractTitle, toRoute } from './pages.js'

export type SortRule = 'filename' | 'number-prefix' | 'created'

/** 栏目首页文件名（index.md / index.markdown） */
const INDEX_MD_RE = /^index\.(md|markdown)$/i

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

  // 栏目首页（index.md）不进侧边栏：与子目录里跳过 index.md 的规则保持一致 ——
  // index.md 是栏目页不是文章（发布流 /api/publish/* 也是把它单独处理的）。
  // 已有侧边栏里的栏目首页（如 /tools/）靠「只增不删」原样保留，不会被这条规则影响。
  const scanned = scan(scopeAbs, 0).filter((e) => e.isDir || !INDEX_MD_RE.test(e.name))
  return scanned.map(toSidebarItem).filter((i): i is SidebarItem => i !== null)

  function toSidebarItem(entry: ScannedEntry): SidebarItem | null {
    if (!entry.isDir) {
      return {
        text: extractTitle(path.resolve(opts.srcDirAbs, entry.route === '' ? 'index.md' : entry.route + '.md')),
        link: '/' + entry.route
      }
    }
    const items = (entry.children ?? [])
      .filter((c) => c.isDir || !INDEX_MD_RE.test(c.name))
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
    if (item.link) set.add(normRoute(item.link))
    if (item.items) collectLinks(item.items, set)
  }
}

// ---------- 链接归一与目录归属 ----------
// 分组归属一律按「链接前缀（目录）」判定，不看 text：
// 原站分组名是中文栏目名（规范与指南），generateSidebar 产出的是目录名（guide），
// 按 text 匹配必然失配 → 每次新增文章都会裂出一个只有该文章的英文重复组（P2-9）。

/** 站内链接归一成「同一页面」的比较键：/tools/index ≡ /tools/ ≡ /tools；外部链接原样 */
export function normRoute(link: string): string {
  if (!link.startsWith('/')) return link
  const p = link.split(/[?#]/)[0].replace(/\/index$/, '/')
  const t = p.replace(/\/+$/, '')
  return t === '' ? '/' : t
}

/** 站内链接所属目录（POSIX、无尾斜杠）；根级页面与外部链接返回 '' */
function linkDir(link: string): string {
  if (!link.startsWith('/')) return ''
  const p = link.split(/[?#]/)[0]
  if (p.endsWith('/')) return p.replace(/\/+$/, '')
  const i = p.lastIndexOf('/')
  return i <= 0 ? '' : p.slice(0, i)
}

function commonDir(a: string, b: string): string {
  if (a === b) return a
  const A = a.split('/').filter(Boolean)
  const B = b.split('/').filter(Boolean)
  const out: string[] = []
  for (let i = 0; i < Math.min(A.length, B.length) && A[i] === B[i]; i++) out.push(A[i])
  return out.length ? '/' + out.join('/') : ''
}

/**
 * 按对象缓存 groupDirKey：合并时每个生成项都要遍历一遍已有分组，逐次重算是平方级。
 * 前提 —— 服务端从不原地改动分组（一律 `{ ...组, items: 新数组 }`），对象变了就是新对象、缓存自然失效。
 */
const dirKeyCache = new WeakMap<SidebarItem, string | null>()

/**
 * 分组的目录标识 = 组内所有站内链接所属目录的公共前缀。
 * 「规范与指南」(/tech/guide/*) → /tech/guide；「公司信息」(/about, /contact) → '' → null（不可归属）。
 * export：迁移播种栏目中文名时要用同一个判据（migrate.ts seedColumns）。
 */
export function groupDirKey(group: SidebarItem): string | null {
  const hit = dirKeyCache.get(group)
  if (hit !== undefined) return hit
  const dirs: string[] = []
  const walk = (items: SidebarItem[]): void => {
    for (const i of items) {
      if (i.link && i.link.startsWith('/')) dirs.push(linkDir(i.link))
      if (i.items) walk(i.items)
    }
  }
  walk(group.items ?? [])
  let key: string | null = null
  if (dirs.length > 0) {
    let acc = dirs[0]
    for (const d of dirs.slice(1)) {
      acc = commonDir(acc, d)
      if (acc === '') break
    }
    key = acc || null
  }
  dirKeyCache.set(group, key)
  return key
}

/** 在 target 的分组里找目录归属：完全相同，或已有分组的目录是它的祖先。取最具体（最长）者。 */
function findHostByDir(target: SidebarItem[], key: string | null): number {
  if (!key) return -1
  let best = -1
  let bestLen = -1
  target.forEach((o, i) => {
    if (!o.items) return
    const k = groupDirKey(o)
    if (!k) return
    if (k === key || key.startsWith(k + '/')) {
      if (k.length > bestLen) {
        best = i
        bestLen = k.length
      }
    }
  })
  return best
}

/**
 * 该分组会不会按目录并进 target 里的某个已有分组 —— 与 mergeAddOnly 同一判据。
 * 「是不是新分组」的统一口径：applyColumnLabels 用它判断，不再自己按文字另判一套。
 */
export function mergesIntoByDir(target: SidebarItem[], group: SidebarItem): boolean {
  return findHostByDir(target, groupDirKey(group)) >= 0
}

// ---------- 只增不删合并 ----------

export interface MergeOptions {
  /** 取链接对应文章的 frontmatter date；仅当该组本身已是 date 倒序时用于插入位置（见 placeItem） */
  dateOf?: (link: string) => string
}

/**
 * 该组已有条目是否本身就是「date 倒序」——只有这种组才按 date 插入新条目。
 * /tech/ 由原站 buildTechSidebar 按 date 倒序生成，命中；
 * /solutions/、/tools/ 是手写顺序（只有 0~2 条带 date），不命中 → 新条目追加到末尾，
 * 绝不打乱人工排好的顺序。至少 2 条有日期才敢下这个判断，避免只有 1 条时误判。
 */
function isDateSortedDesc(items: SidebarItem[], dateOf: (link: string) => string): boolean {
  let prev = ''
  let dated = 0
  for (const s of items) {
    if (s.items || !s.link) continue
    const d = dateOf(s.link)
    if (!d) continue
    if (dated > 0 && d > prev) return false
    prev = d
    dated++
  }
  return dated >= 2
}

/**
 * 新条目放进同级：已有条目是 date 倒序时按 date 插入（新文章在前，与原站
 * `sort((a,b)=>a.date<b.date?1:-1)` 一致），否则追加到末尾。
 * 两种分支都只插入、不移动任何已有条目，已有条目之间的相对顺序不变。
 */
function placeItem(target: SidebarItem[], item: SidebarItem, dateOf?: (link: string) => string): SidebarItem[] {
  const out = [...target]
  if (!dateOf || !item.link || !isDateSortedDesc(target, dateOf)) {
    out.push(item)
    return out
  }
  const d = dateOf(item.link)
  const at = out.findIndex((s) => {
    if (s.items || !s.link) return false // 分组与无链接条目不参与日期比较
    return dateOf(s.link) < d // 含空日期（'' 最小）→ 无日期者排最后，与原站一致
  })
  out.splice(at === -1 ? out.length : at, 0, item)
  return out
}

/**
 * 「只增不删」合并：generated 中尚不存在的新条目归入对应分组，
 * 已有条目顺序与内容完全不动；文件删除不产生任何移除。
 *
 * 归属判定（P2-9）：分组按目录前缀匹配，不再依赖 text —— 原站分组名是中文栏目名，
 * 扫描产出的是目录名，text 永远对不上。叶子条目同样按目录归入已有分组，
 * 否则平铺栏目（如 /solutions/）的新文章会落到分组外面成为顶层条目。
 * 落位见 placeItem：date 倒序的组按日期插，手写顺序的组追加到末尾。
 */
export function mergeAddOnly(
  existing: SidebarItem[],
  generated: SidebarItem[],
  opts: MergeOptions = {}
): SidebarItem[] {
  const { dateOf } = opts
  const knownLinks = new Set<string>()
  collectLinks(existing, knownLinks)

  const mergeInto = (target: SidebarItem[], source: SidebarItem[]): SidebarItem[] => {
    let out = [...target]
    for (const item of source) {
      if (!item.items) {
        if (!item.link || knownLinks.has(normRoute(item.link))) continue
        const host = findHostByDir(out, linkDir(item.link) || null)
        out =
          host >= 0
            ? out.map((o, i) => (i === host ? { ...o, items: placeItem(o.items!, item, dateOf) } : o))
            : placeItem(out, item, dateOf)
        knownLinks.add(normRoute(item.link))
      } else {
        // 目录归属优先；找不到再退回文字匹配（老项目标签与目录名一致时仍走原路径）
        const byDir = findHostByDir(out, groupDirKey(item))
        const idx = byDir >= 0 ? byDir : out.findIndex((o) => o.text === item.text && o.items)
        if (idx >= 0) {
          out[idx] = { ...out[idx], items: mergeInto(out[idx].items!, item.items) }
        } else {
          // 新分组：内部仍需过滤掉已在别处存在的链接，避免重复
          const filtered = item.items.filter((c) => !c.link || !knownLinks.has(normRoute(c.link)))
          if (filtered.length > 0) {
            for (const c of filtered) if (c.link) knownLinks.add(normRoute(c.link))
            out.push({ ...item, items: filtered })
          }
        }
      }
    }
    return out
  }

  return mergeInto(existing, generated)
}

/** generated 中尚不存在于 existing 的链接数（与 mergeAddOnly 同一套归一规则，保证计数与实际新增一致） */
export function countNewLinks(existing: SidebarItem[], generated: SidebarItem[]): number {
  const known = new Set<string>()
  collectLinks(existing, known)
  let n = 0
  const walk = (items: SidebarItem[]): void => {
    for (const i of items) {
      if (i.items) walk(i.items)
      else if (i.link && !known.has(normRoute(i.link))) n++
    }
  }
  walk(generated)
  return n
}

/**
 * 栏目发布/同步应写入哪个侧边栏键。
 * 已有父级侧边栏时优先并入父级（例如 tech/guide → /tech/），
 * 避免为子栏目新建一个平铺的 /tech/guide/，把原分组侧边栏顶掉。
 * 没有可归属的父级时才退回到栏目自己的 /dir/。
 */
export function resolveSidebarPrefix(sidebar: SidebarValue | undefined, dir: string): string {
  const clean = dir.replace(/^\/+|\/+$/g, '')
  const own = clean ? `/${clean}/` : '/'
  if (!sidebar || Array.isArray(sidebar)) return own
  let best = ''
  for (const raw of Object.keys(sidebar)) {
    const body = raw.replace(/^\/+|\/+$/g, '')
    const key = body ? `/${body}/` : '/'
    if (key === '/') continue
    if (own.startsWith(key) && key.length > best.length) best = key
  }
  return best || own
}

/**
 * 栏目扫描结果写入目标侧边栏前的包装：
 * - 目标是栏目自己的 /dir/：保持平铺（新栏目的独立侧边栏）
 * - 目标是父级 /tech/：包成「子栏目中文名」分组，合并时会被同目录已有分组吸收
 */
export function buildColumnSidebar(
  targetPrefix: string,
  dir: string,
  generated: SidebarItem[],
  labels?: StudioConfig['columns']
): SidebarItem[] {
  const clean = dir.replace(/^\/+|\/+$/g, '')
  if (!clean) return generated
  const own = `/${clean}/`
  if (targetPrefix === own || !clean.includes('/')) return generated
  const label = labels?.[clean]?.label ?? clean.split('/').pop() ?? clean
  return [{ text: label, collapsed: false, items: generated }]
}

/**
 * 建立「链接 → frontmatter date」解析器（带缓存）。
 * date 取法与原站 config.mts 的 buildTechSidebar 完全一致（/^date:\s*(\S+)/m），
 * 这样插入位置才能复现原站的排序结果。
 */
export function createDateResolver(srcDirAbs: string | undefined): (link: string) => string {
  const root = srcDirAbs ? path.resolve(srcDirAbs) : null
  const cache = new Map<string, string>()
  return (link: string): string => {
    const hit = cache.get(link)
    if (hit !== undefined) return hit
    let val = ''
    if (root && link.startsWith('/')) {
      const rel = link
        .split(/[?#]/)[0]
        .replace(/^\//, '')
        .replace(/\/index$/, '/')
        .replace(/\/+$/, '')
      const candidates = rel === '' ? ['index.md', 'index.markdown'] : [`${rel}.md`, `${rel}.markdown`, `${rel}/index.md`]
      for (const c of candidates) {
        const abs = path.resolve(root, c)
        if (abs !== root && !abs.startsWith(root + path.sep)) break // 越界保护
        try {
          const m = /^date:\s*(\S+)/m.exec(fs.readFileSync(abs, 'utf-8'))
          if (m) {
            val = m[1]
            break
          }
        } catch {
          /* 试下一个候选 */
        }
      }
    }
    cache.set(link, val)
    return val
  }
}

/** 从 studio 配置取出多路径侧边栏的记录形态 */
export function normalizeSidebar(sb: SidebarValue | undefined): Record<string, SidebarItem[]> {
  if (Array.isArray(sb)) return { '/': sb }
  if (sb && typeof sb === 'object') return sb as Record<string, SidebarItem[]>
  return {}
}
