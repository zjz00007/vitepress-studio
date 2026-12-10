import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import type { StudioConfig } from '../shared/types.js'
import { extractTitle, toRoute } from './pages.js'
import { sha1, stripBom } from './files.js'
import { isPathInside } from './pathUtils.js'

/**
 * 栏目化发布：目录下的 index.md 即为「栏目页」（传统 CMS 的栏目概念）。
 * 文章列表以标记注释区块托管在 index.md 内，studio 只重写区块内部，
 * 区块之外的内容一字不动（零侵入原则的延续）。
 */
export const LIST_START = '<!-- studio:article-list:start -->'
export const LIST_END = '<!-- studio:article-list:end -->'

export interface ColumnArticle {
  /** 相对 srcDir 的 POSIX 路径，如 guide/test.md */
  relPath: string
  /** 路由形式（无前导 /），如 guide/test */
  route: string
  title: string
  /** 排序时间戳（ms）：frontmatter.date 优先，缺省文件 mtime */
  date: number
  /** 是否显式声明了 frontmatter date */
  dated: boolean
  /** frontmatter description；父栏目聚合列表会带在链接后面 */
  description?: string
}

/** 父栏目聚合列表中的一个分组：直属文章组，或某个子栏目的整棵子树 */
export interface ColumnArticleGroup {
  /** 分组目录（相对 srcDir）；直属文章组等于父栏目目录 */
  dir: string
  /** 分组显示名；服务端按 columns 映射补齐，直属组为「本栏目」 */
  label?: string
  articles: ColumnArticle[]
}

function sortArticles(a: ColumnArticle, b: ColumnArticle): number {
  return b.date !== a.date ? b.date - a.date : a.relPath.localeCompare(b.relPath, 'zh-CN')
}

/** 栏目页相对路径（POSIX） */
export function columnIndexRelPath(dirRel: string): string {
  return `${dirRel.replace(/\/+$/, '')}/index.md`
}

/** 该栏目是否开启「自动生成栏目页文章列表」（缺省开启，兼容老配置） */
export function columnAutoList(columns: StudioConfig['columns'] | undefined, dirRel: string): boolean {
  return columns?.[dirRel]?.autoList !== false
}

/**
 * 逐级父栏目目录（由深到浅，不含自身、不含根目录）。
 * tech/guide/deep → ['tech/guide', 'tech']
 */
export function ancestorColumnDirs(dirRel: string): string[] {
  const parts = dirRel.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  const out: string[] = []
  for (let i = parts.length - 1; i > 0; i--) out.push(parts.slice(0, i).join('/'))
  return out
}

function parseDateMs(v: unknown): number | null {
  if (v instanceof Date) {
    const t = v.getTime()
    return Number.isNaN(t) ? null : t
  }
  if (typeof v === 'string' || typeof v === 'number') {
    const d = new Date(v)
    const t = d.getTime()
    return Number.isNaN(t) ? null : t
  }
  return null
}

/**
 * 扫描栏目目录下的顶层文章（不含子目录——子目录视为子栏目），
 * 排除 index.md 与 draft: true，按 date 倒序（无 date 用文件 mtime，同时间按文件名）。
 */
export function scanColumnArticles(srcDirAbs: string, dirRel: string): ColumnArticle[] {
  const dirAbs = path.resolve(srcDirAbs, dirRel.replace(/\\/g, '/'))
  const rootWithSep = srcDirAbs.endsWith(path.sep) ? srcDirAbs : srcDirAbs + path.sep
  if (dirAbs !== srcDirAbs && !dirAbs.startsWith(rootWithSep)) {
    throw new Error(`非法目录: ${dirRel}`)
  }
  const out: ColumnArticle[] = []
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (!e.isFile() || !/\.(md|markdown)$/i.test(e.name)) continue
    if (/^index\.(md|markdown)$/i.test(e.name)) continue
    const abs = path.join(dirAbs, e.name)
    const relPath = path.relative(srcDirAbs, abs).replace(/\\/g, '/')
    let draft = false
    let fmTitle: string | undefined
    let fmDescription: string | undefined
    let dateMs: number | null = null
    try {
      const { data } = matter(stripBom(fs.readFileSync(abs, 'utf-8')))
      draft = data.draft === true
      if (typeof data.title === 'string' && data.title.trim()) fmTitle = data.title.trim()
      if (typeof data.description === 'string' && data.description.trim()) {
        fmDescription = data.description.trim().replace(/\s+/g, ' ')
      }
      dateMs = parseDateMs(data.date)
    } catch { /* 无法解析时按普通文章处理 */ }
    if (draft) continue
    out.push({
      relPath,
      route: toRoute(srcDirAbs, abs),
      title: fmTitle ?? extractTitle(abs),
      date: dateMs ?? mtimeMs(abs),
      dated: dateMs !== null,
      description: fmDescription
    })
  }
  out.sort(sortArticles)
  return out
}

function mtimeMs(abs: string): number {
  try {
    return fs.statSync(abs).mtimeMs
  } catch {
    return 0
  }
}

/** 与 scanPages 一致的目录排除规则 */
function shouldSkipDir(name: string): boolean {
  return name === 'node_modules' || name === '.vitepress' || name.startsWith('.')
}

function subdirs(dirAbs: string): string[] {
  try {
    return fs
      .readdirSync(dirAbs, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !shouldSkipDir(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))
  } catch {
    return []
  }
}

/** 收集某个子树下的全部文章（含更深层子栏目），用于父栏目聚合 */
function collectArticlesDeep(srcDirAbs: string, dirRel: string, depth: number): ColumnArticle[] {
  if (depth > 12) return []
  const out = [...scanColumnArticles(srcDirAbs, dirRel)]
  const dirAbs = path.resolve(srcDirAbs, dirRel.replace(/\\/g, '/'))
  for (const name of subdirs(dirAbs)) {
    const childRel = dirRel ? `${dirRel.replace(/\/+$/, '')}/${name}` : name
    out.push(...collectArticlesDeep(srcDirAbs, childRel, depth + 1))
  }
  out.sort(sortArticles)
  return out
}

/**
 * 扫描栏目页应展示的文章，并按子栏目分组：
 * - 父目录直属文章 -> 第一个分组（dir 等于父目录）
 * - 每个直接子目录 -> 一个分组，包含该子目录整棵子树里的文章
 * 叶子栏目只会得到「直属文章」一组，保持原来的平铺列表。
 */
export function scanColumnArticleGroups(srcDirAbs: string, dirRel: string): ColumnArticleGroup[] {
  const clean = dirRel.replace(/^\/+|\/+$/g, '')
  const groups: ColumnArticleGroup[] = []
  const direct = scanColumnArticles(srcDirAbs, clean)
  if (direct.length > 0) groups.push({ dir: clean, articles: direct })

  const dirAbs = path.resolve(srcDirAbs, clean)
  for (const name of subdirs(dirAbs)) {
    const childRel = clean ? `${clean}/${name}` : name
    const articles = collectArticlesDeep(srcDirAbs, childRel, 0)
    if (articles.length > 0) groups.push({ dir: childRel, articles })
  }
  return groups
}

/**
 * 扫描栏目页应展示的文章：直属文章 + 子栏目聚合。
 * 叶子栏目保持平铺；父栏目按直接子栏目分组，分组名优先取 columns 中文名。
 */
export function scanColumnIndexData(
  srcDirAbs: string,
  dir: string,
  columns?: StudioConfig['columns']
): { groups: ColumnArticleGroup[]; articles: ColumnArticle[]; descendantArticles: number } {
  const groups = scanColumnArticleGroups(srcDirAbs, dir).map((g) => ({
    ...g,
    label: g.dir === dir ? '本栏目' : columns?.[g.dir]?.label ?? g.dir.split('/').pop() ?? g.dir
  }))
  // 分组顺序优先跟随 columns 配置的键顺序（通常与导航/侧边栏一致），未知目录再按目录名。
  // 只有 autoList、没有 label 的条目不应影响展示顺序。
  const order = new Map<string, number>()
  for (const [key, value] of Object.entries(columns ?? {})) {
    if (value?.label) order.set(key, order.size)
  }
  groups.sort((a, b) => {
    if (a.dir === dir) return -1
    if (b.dir === dir) return 1
    const ai = order.get(a.dir)
    const bi = order.get(b.dir)
    if (ai !== undefined && bi !== undefined) return ai - bi
    if (ai !== undefined) return -1
    if (bi !== undefined) return 1
    return a.dir.localeCompare(b.dir, 'zh-CN')
  })
  const articles = groups.flatMap((g) => g.articles)
  articles.sort((a, b) =>
    b.date !== a.date ? b.date - a.date : a.relPath.localeCompare(b.relPath, 'zh-CN')
  )
  const descendantArticles = groups
    .filter((g) => g.dir !== dir)
    .reduce((n, g) => n + g.articles.length, 0)
  return { groups, articles, descendantArticles }
}

function renderArticleLines(articles: ColumnArticle[], withDescription = false): string {
  return articles
    .map((a) => {
      const desc = withDescription && a.description ? ` —— ${a.description}` : ''
      return `- [${a.title}](/${a.route})${desc}`
    })
    .join('\n')
}

/** 渲染平铺列表区块（叶子栏目的原有格式） */
function renderListBlock(articles: ColumnArticle[]): string {
  return `${LIST_START}\n${renderArticleLines(articles)}\n${LIST_END}`
}

/** 渲染父栏目聚合区块：每个子栏目一个三级标题 + 该子树文章（带 description） */
function renderGroupedListBlock(parentDir: string, groups: ColumnArticleGroup[]): string {
  const sections = groups.map((g) => {
    const label =
      g.dir === parentDir ? '本栏目' : g.label ?? g.dir.split('/').pop() ?? g.dir
    return `### ${label}\n\n${renderArticleLines(g.articles, true)}`
  })
  return `${LIST_START}\n${sections.join('\n\n')}\n${LIST_END}`
}

/** 是否需要用分组格式：只有「直属文章」一组时保持原来的平铺格式 */
function shouldRenderGroups(parentDir: string, groups: ColumnArticleGroup[]): boolean {
  return groups.length > 0 && !(groups.length === 1 && groups[0].dir === parentDir)
}

export interface BuildIndexOptions {
  /** 子栏目聚合分组；缺省按平铺列表渲染 */
  groups?: ColumnArticleGroup[]
  /** 新建栏目页时的标题；缺省用目录名 */
  title?: string
}

/**
 * 将文章列表区块写入栏目页内容：
 * - 已有区块 -> 原位替换（区块外内容不动）
 * - 无区块 -> 追加到文末
 * - 栏目页不存在 -> 生成最小栏目页
 */
export function buildIndexContent(
  current: string | null,
  dirRel: string,
  articles: ColumnArticle[],
  options?: BuildIndexOptions
): string {
  const groups = options?.groups?.filter((g) => g.articles.length > 0) ?? []
  const block = shouldRenderGroups(dirRel, groups)
    ? renderGroupedListBlock(dirRel, groups)
    : renderListBlock(articles)

  if (current !== null) {
    const s = current.indexOf(LIST_START)
    const e = current.indexOf(LIST_END)
    if (s !== -1 && e !== -1) {
      return current.slice(0, s) + block + current.slice(e + LIST_END.length)
    }
    return current.replace(/\s*$/, '') + '\n\n' + block + '\n'
  }
  const title = options?.title?.trim() || dirRel.split('/').pop() || dirRel
  return `# ${title}\n\n${block}\n`
}

/** 解析现有栏目页列表区块中的链接集合（用于判断文章是否已收录） */
export function listBlockLinks(content: string | null): Set<string> {
  const set = new Set<string>()
  if (!content) return set
  const s = content.indexOf(LIST_START)
  const e = content.indexOf(LIST_END)
  if (s === -1 || e === -1 || e < s) return set
  const seg = content.slice(s, e)
  for (const m of seg.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) set.add(m[1])
  return set
}

/** 栏目页内容 sha1（乐观锁用），不存在返回 null */
export function hashIndexContent(content: string | null): string | null {
  return content === null ? null : sha1(content)
}

/** 一次栏目页写入计划（target = 文章所在栏目，ancestor = 逐级父栏目聚合页） */
export interface ColumnIndexWrite {
  dir: string
  relPath: string
  kind: 'target' | 'ancestor'
  before: string | null
  after: string
  /** before 的 sha1（乐观锁基准）；不存在为 null */
  hash: string | null
  created: boolean
  changed: boolean
  hasListBlock: boolean
  /** 有内容但没有标记（发布流允许追加时为 true，用于前端警告） */
  requiresMarker: boolean
  autoList: boolean
}

export interface ColumnIndexSkip {
  dir: string
  relPath: string
  kind: 'target' | 'ancestor'
  reason: 'disabled' | 'missing' | 'no-marker' | 'empty'
}

export interface ColumnIndexPlan {
  writes: ColumnIndexWrite[]
  skipped: ColumnIndexSkip[]
}

export interface PlanColumnIndexOptions {
  srcDirAbs: string
  dir: string
  columns?: StudioConfig['columns']
  /** 目标栏目页已有内容但没有标记时是否允许在文末追加（发布 true；同步 false） */
  allowAppendWithoutMarker?: boolean
  /** 是否连同逐级父栏目聚合页一起规划（默认 true） */
  includeAncestors?: boolean
}

function readColumnIndexFile(srcDirAbs: string, relPath: string): string | null {
  const abs = path.resolve(srcDirAbs, relPath.replace(/\//g, path.sep))
  // 栏目目录来自客户端时可能带 ../；直接读盘前必须确认仍在 srcDir 内
  if (!isPathInside(srcDirAbs, abs)) return null
  try {
    return stripBom(fs.readFileSync(abs, 'utf-8'))
  } catch {
    return null
  }
}

function hasCompleteListBlock(content: string | null): boolean {
  return content !== null && content.includes(LIST_START) && content.includes(LIST_END)
}

/**
 * 规划一次发布/同步要写的栏目页：
 * - 目标栏目页：关闭 autoList 时跳过；不存在时创建；已有标记时原位替换；
 *   已有内容但没有标记时，只有 allowAppendWithoutMarker 才追加（避免手写列表被重复追加）。
 * - 父栏目聚合页：逐级向上；不存在、没有标记或关闭 autoList 时跳过，绝不自动创建/追加。
 */
export function planColumnIndexWrites(options: PlanColumnIndexOptions): ColumnIndexPlan {
  const { srcDirAbs, dir, columns } = options
  const allowAppend = options.allowAppendWithoutMarker === true
  const includeAncestors = options.includeAncestors !== false
  const plan: ColumnIndexPlan = { writes: [], skipped: [] }

  const targets: Array<{ dir: string; kind: 'target' | 'ancestor' }> = [{ dir, kind: 'target' }]
  if (includeAncestors) {
    for (const ancestor of ancestorColumnDirs(dir)) targets.push({ dir: ancestor, kind: 'ancestor' })
  }

  const seen = new Set<string>()
  for (const { dir: targetDir, kind } of targets) {
    if (seen.has(targetDir)) continue
    seen.add(targetDir)

    const relPath = columnIndexRelPath(targetDir)
    const autoList = columnAutoList(columns, targetDir)
    if (!autoList) {
      plan.skipped.push({ dir: targetDir, relPath, kind, reason: 'disabled' })
      continue
    }

    const before = readColumnIndexFile(srcDirAbs, relPath)
    const exists = before !== null
    const hasListBlock = hasCompleteListBlock(before)

    if (kind === 'ancestor') {
      if (!exists) {
        plan.skipped.push({ dir: targetDir, relPath, kind, reason: 'missing' })
        continue
      }
      if (!hasListBlock) {
        plan.skipped.push({ dir: targetDir, relPath, kind, reason: 'no-marker' })
        continue
      }
    } else if (exists && !hasListBlock && !allowAppend) {
      plan.skipped.push({ dir: targetDir, relPath, kind, reason: 'no-marker' })
      continue
    }

    const { groups, articles } = scanColumnIndexData(srcDirAbs, targetDir, columns)
    if (groups.length === 0 || articles.length === 0) {
      plan.skipped.push({ dir: targetDir, relPath, kind, reason: 'empty' })
      continue
    }
    const after = buildIndexContent(before, targetDir, articles, {
      groups,
      title: columns?.[targetDir]?.label
    })
    plan.writes.push({
      dir: targetDir,
      relPath,
      kind,
      before,
      after,
      hash: hashIndexContent(before),
      created: !exists,
      changed: after !== before,
      hasListBlock,
      requiresMarker: kind === 'target' && exists && !hasListBlock,
      autoList
    })
  }

  return plan
}
