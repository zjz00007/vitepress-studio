import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import { extractTitle, toRoute } from './pages.js'
import { sha1, stripBom } from './files.js'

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
}

/** 栏目页相对路径（POSIX） */
export function columnIndexRelPath(dirRel: string): string {
  return `${dirRel.replace(/\/+$/, '')}/index.md`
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
    let dateMs: number | null = null
    try {
      const { data } = matter(stripBom(fs.readFileSync(abs, 'utf-8')))
      draft = data.draft === true
      if (typeof data.title === 'string' && data.title.trim()) fmTitle = data.title.trim()
      dateMs = parseDateMs(data.date)
    } catch { /* 无法解析时按普通文章处理 */ }
    if (draft) continue
    out.push({
      relPath,
      route: toRoute(srcDirAbs, abs),
      title: fmTitle ?? extractTitle(abs),
      date: dateMs ?? mtimeMs(abs),
      dated: dateMs !== null
    })
  }
  out.sort((a, b) =>
    b.date !== a.date ? b.date - a.date : a.relPath.localeCompare(b.relPath, 'zh-CN')
  )
  return out
}

function mtimeMs(abs: string): number {
  try {
    return fs.statSync(abs).mtimeMs
  } catch {
    return 0
  }
}

/** 渲染列表区块（含标记注释） */
function renderListBlock(articles: ColumnArticle[]): string {
  const lines = articles.map((a) => `- [${a.title}](/${a.route})`)
  return `${LIST_START}\n${lines.join('\n')}\n${LIST_END}`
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
  articles: ColumnArticle[]
): string {
  const block = renderListBlock(articles)
  if (current !== null) {
    const s = current.indexOf(LIST_START)
    const e = current.indexOf(LIST_END)
    if (s !== -1 && e !== -1) {
      return current.slice(0, s) + block + current.slice(e + LIST_END.length)
    }
    return current.replace(/\s*$/, '') + '\n\n' + block + '\n'
  }
  const dirName = dirRel.split('/').pop() ?? dirRel
  return `# ${dirName}\n\n${block}\n`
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
