import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import { FileManager, sha1, stripBom } from './files.js'
import { scanColumnStats, type ColumnStat } from './columns.js'
import type { PostCreateRequest, PostSummary } from '../shared/types.js'

export interface MarkdownReadResult {
  relPath: string
  content: string
  /** 纯正文（不含 frontmatter） */
  body: string
  frontmatter: Record<string, unknown>
  hash: string
}

export interface MarkdownWriteRequest {
  relPath: string
  body?: string
  frontmatter?: Record<string, unknown>
  baseHash?: string
}

export class ContentManager {
  constructor(private files: FileManager) {}

  /**
   * 文章列表内存索引（文件系统仍是唯一真相源，这里只是读缓存）：
   * - 首次请求全量扫描一次，之后只重读变动文件（chokidar 回调 + 本地写入同步标记）
   * - 目录级变动或监听遗漏时失效；兜底每 5 分钟强制全量重建一次
   */
  private postCache: Map<string, PostSummary> | null = null
  private dirtyPostPaths = new Set<string>()
  private postCacheBuiltAt = 0
  /** 栏目结构缓存（只含目录树事实；中文名映射由调用方按配置叠加） */
  private columnStatsCache: ColumnStat[] | null = null
  private columnStatsBuiltAt = 0
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000

  read(relPath: string): MarkdownReadResult {
    const { content, hash } = this.files.readFile(relPath)
    const parsed = matter(content)
    return {
      relPath,
      content,
      body: parsed.content,
      frontmatter: parsed.data as Record<string, unknown>,
      hash
    }
  }

  /**
   * 写回 Markdown：可分别更新正文与 frontmatter，序列化时保留正文原样。
   * 返回新 hash；baseHash 冲突时返回 null。
   */
  write(req: MarkdownWriteRequest): string | null {
    const abs = this.files.resolveWritable(req.relPath)
    // 统一去掉 BOM：否则带 BOM 的文件 hash 对不上（乐观锁误报冲突），
    // 且 gray-matter 会把 BOM 当正文、认不出 frontmatter
    const current = stripBom(fs.readFileSync(abs, 'utf-8'))
    if (req.baseHash && sha1(current) !== req.baseHash) return null

    const parsed = matter(current)
    const body = req.body ?? parsed.content
    const fm = req.frontmatter ?? (parsed.data as Record<string, unknown>)
    const next = matter.stringify(body, fm)
    fs.writeFileSync(abs, next, 'utf-8')
    this.markPostPathChanged(req.relPath, 'change')
    return sha1(next)
  }

  /**
   * 全站文章列表（CMS）：排除根目录 index.md（首页），栏目目录下的 index.md 作为
   * 「栏目页」收录并标记 isColumnPage（前端只提供编辑入口）。按修改时间倒序。
   * 标题取 Frontmatter title -> 一级标题 -> 文件名（栏目页回退到目录名）。
   */
  listPosts(): PostSummary[] {
    this.ensurePostCache()
    return [...this.postCache!.values()].sort((a, b) => b.mtime.localeCompare(a.mtime))
  }

  /** 文章索引按需刷新：全量（冷启动 / TTL / 目录变动）或只重读脏文件 */
  private ensurePostCache(): void {
    const now = Date.now()
    if (!this.postCache || now - this.postCacheBuiltAt > ContentManager.CACHE_TTL_MS) {
      this.rebuildPostCache()
    } else if (this.dirtyPostPaths.size > 0) {
      for (const rel of this.dirtyPostPaths) this.refreshPostEntry(rel)
      this.dirtyPostPaths.clear()
    }
  }

  /**
   * 栏目结构统计（供「栏目管理」）：目录树只做一次轻量遍历，文章数来自共享文章索引，
   * 不再为每个目录重复读取 / 解析 Markdown。中文名由调用方用 `applyColumnConfig` 叠加。
   */
  columnStats(): ColumnStat[] {
    this.ensurePostCache()
    const now = Date.now()
    if (
      !this.columnStatsCache ||
      now - this.columnStatsBuiltAt > ContentManager.CACHE_TTL_MS
    ) {
      const directCounts = new Map<string, number>()
      for (const post of this.postCache!.values()) {
        // 栏目页 index.md 不是文章：列表里要收录，但不能算进栏目直属文章数
        if (post.draft || post.isColumnPage) continue
        const cut = post.relPath.lastIndexOf('/')
        if (cut === -1) continue // 根级文章不属于任何栏目
        const dir = post.relPath.slice(0, cut)
        directCounts.set(dir, (directCounts.get(dir) ?? 0) + 1)
      }
      this.columnStatsCache = scanColumnStats(
        this.files.rootDir,
        (dir) => directCounts.get(dir) ?? 0
      )
      this.columnStatsBuiltAt = Date.now()
    }
    return this.columnStatsCache
  }

  /** 文件结构变化后主动失效栏目缓存（未走 markPostPathChanged 的直接写入路径用） */
  invalidateColumnStats(): void {
    this.columnStatsCache = null
  }

  /**
   * 文件变动通知（chokidar 事件或本地写路径）：只把变动文件加入待更新集合，
   * 下次 listPosts() 仅重读这几个文件，不再全站扫描。
   */
  markPostPathChanged(input: string, event = 'change'): void {
    // 任何文件变动都可能影响栏目结构（新增/删除/草稿状态），先失效再走文章索引增量
    this.columnStatsCache = null
    if (event === 'addDir' || event === 'unlinkDir') {
      this.postCache = null // 目录增删/移动较罕见，直接失效，下次全量重建
      return
    }
    if (!this.postCache) return
    const rel = path.isAbsolute(input) ? this.files.relPathOf(input) : input.replace(/\\/g, '/')
    if (rel.startsWith('..') || !/\.(md|markdown)$/i.test(rel)) return
    // 只忽略根目录首页 index.md；栏目目录下的 index.md 是栏目页，需要进入文章索引
    if (/^index\.(md|markdown)$/i.test(rel)) return
    this.dirtyPostPaths.add(rel)
  }

  /** 全量重建索引（冷启动 / TTL 兜底 / 目录级变动） */
  private rebuildPostCache(): void {
    const map = new Map<string, PostSummary>()
    for (const abs of this.files.listMarkdownFiles()) {
      const post = this.buildPost(abs)
      if (post) map.set(post.relPath, post)
    }
    this.postCache = map
    this.dirtyPostPaths.clear()
    this.postCacheBuiltAt = Date.now()
  }

  /** 增量刷新单个条目：新增/修改/删除/重命名的两侧路径都走这里 */
  private refreshPostEntry(relPath: string): void {
    const abs = this.files.absolute(relPath)
    try {
      if (!fs.statSync(abs).isFile()) throw new Error('not a file')
      const post = this.buildPost(abs)
      if (post) this.postCache!.set(relPath, post)
      else this.postCache!.delete(relPath)
    } catch {
      this.postCache!.delete(relPath)
    }
  }

  /** 单文件 → PostSummary；一次读取同时取 title / draft / description / mtime */
  private buildPost(abs: string): PostSummary | null {
    const base = path.basename(abs)
    const relPath = this.files.relPathOf(abs)
    // 根目录 index.md 是首页，不属内容管理；子目录 index.md 是栏目页，收录但单独标记
    const isIndex = /^index\.(md|markdown)$/i.test(base)
    if (isIndex && !relPath.includes('/')) return null
    let draft = false
    let description: string | undefined
    let title = isIndex
      ? (relPath.slice(0, relPath.lastIndexOf('/')).split('/').pop() ?? base.replace(/\.(md|markdown)$/i, ''))
      : base.replace(/\.(md|markdown)$/i, '')
    try {
      const parsed = matter(stripBom(fs.readFileSync(abs, 'utf-8')))
      const data = parsed.data as Record<string, unknown>
      draft = data.draft === true
      if (typeof data.description === 'string' && data.description.trim()) {
        description = data.description.trim()
      }
      if (typeof data.title === 'string' && data.title.trim()) {
        title = data.title.trim()
      } else {
        const h1 = /^#\s+(.+)$/m.exec(parsed.content)
        if (h1) title = h1[1].trim()
      }
    } catch { /* 读取失败仍收录基础信息 */ }
    return {
      relPath,
      route: relPath.replace(/\.(md|markdown)$/i, ''),
      title,
      draft,
      isColumnPage: isIndex,
      ...(description ? { description } : {}),
      mtime: fs.statSync(abs).mtime.toISOString()
    }
  }

  /**
   * 创建文章（CMS 新增表单）：标题必填；文件名两种模式——
   * slug 缺省时自动生成唯一 ID（post-YYYYMMDD-xxxxxx），自定义名重名直接报错。
   */
  createPost(req: PostCreateRequest): { relPath: string; hash: string } {
    const title = (req.title ?? '').trim()
    if (!title) throw new Error('标题不能为空')
    const dir = (req.dir ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const slug = (req.slug ?? '').trim().replace(/\.md$/i, '')
    let relPath: string
    if (slug) {
      // 文件名只接受 ASCII 安全字符：中文文件名会让路由变成编码后的 URL，且与栏目目录规则不一致
      if (!/^[A-Za-z0-9._-]+$/.test(slug)) {
        throw new Error('文件名只能使用字母、数字、点、下划线和连字符，不能包含中文或特殊字符')
      }
      relPath = dir ? `${dir}/${slug}.md` : `${slug}.md`
      if (this.files.exists(relPath)) throw new Error(`文件已存在: ${relPath}`)
    } else {
      do {
        const id = generatePostId()
        relPath = dir ? `${dir}/${id}.md` : `${id}.md`
      } while (this.files.exists(relPath))
    }
    const fm: Record<string, unknown> = { title }
    const desc = (req.description ?? '').trim()
    if (desc) fm.description = desc
    if (req.draft) fm.draft = true
    const content = matter.stringify('\n', fm)
    const abs = this.files.resolveWritable(relPath)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf-8')
    this.markPostPathChanged(relPath, 'add')
    return { relPath, hash: sha1(content) }
  }
}

/** 生成时间戳文章 ID：post-20261201-a3b5c7（与图片命名规则一致） */
function generatePostId(): string {
  const d = new Date()
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const rand = Math.random().toString(36).slice(2, 8)
  return `post-${ymd}-${rand}`
}

/** 图片分类目录（public/images 下的子目录），与 shared ImageCategory 对应 */
const IMAGE_CATEGORIES = new Set(['assets', 'content'])

/** 生成时间戳文件名：img-20261201-a3b5c7.png，避免中文名/特殊字符/重名冲突 */
function timestampName(ext: string): string {
  const d = new Date()
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const rand = Math.random().toString(36).slice(2, 8)
  return `img-${ymd}-${rand}${ext}`
}

/**
 * 保存上传的图片到 public/images/<category>/（category 为空则存根目录，兼容旧数据）。
 * 系统自动重命名为时间戳文件名，返回站点内引用路径。
 */
export function saveUploadedImage(
  srcDirAbs: string,
  filename: string,
  base64Data: string,
  category?: 'assets' | 'content'
): { url: string; category: string } {
  // 仅取扩展名做白名单校验，文件名本体一律由系统生成
  const rawExt = path.extname(filename).toLowerCase()
  const ext = /^\.(png|jpe?g|gif|webp|svg|ico|avif|bmp)$/.test(rawExt) ? rawExt : '.png'
  const cat = category && IMAGE_CATEGORIES.has(category) ? category : ''
  const dir = path.join(srcDirAbs, 'public', 'images', cat)
  fs.mkdirSync(dir, { recursive: true })

  // 时间戳 + 随机串，理论上仍可能撞名，兜底再补一层
  let target = path.join(dir, timestampName(ext))
  while (fs.existsSync(target)) {
    target = path.join(dir, timestampName(ext))
  }
  fs.writeFileSync(target, Buffer.from(base64Data, 'base64'))
  const name = path.basename(target)
  return {
    url: cat ? `/images/${cat}/${name}` : `/images/${name}`,
    category: cat
  }
}
