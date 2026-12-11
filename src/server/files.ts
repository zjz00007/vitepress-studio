import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isPathInside } from './pathUtils.js'

export interface FileNode {
  name: string
  /** 相对 srcDir 的 POSIX 路径（目录以 / 结尾便于区分） */
  relPath: string
  type: 'dir' | 'file'
  children?: FileNode[]
}

export class FileManager {
  constructor(private srcDirAbs: string) {}

  /** 解析相对路径并强制限制在 srcDir 内（防目录穿越） */
  resolve(relPath: string): string {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    const abs = path.resolve(this.srcDirAbs, clean)
    if (!isPathInside(this.srcDirAbs, abs)) {
      throw new Error(`非法路径: ${relPath}`)
    }
    return abs
  }

  /** 解析写入路径，并拒绝文档根、依赖、版本库和 .vitepress 等受保护目录 */
  resolveWritable(relPath: string): string {
    const abs = this.resolve(relPath)
    const rel = toPosix(path.relative(this.srcDirAbs, abs))
    const segments = rel.split('/')
    if (
      rel === '' ||
      segments.some((s) => ['.vitepress', '.studio', '.git', 'node_modules'].includes(s.toLowerCase()))
    ) {
      throw new Error(`不允许写入该路径: ${relPath}`)
    }
    return abs
  }

  listTree(excludeDotFiles = true): FileNode[] {
    const walk = (dir: string, depth: number): FileNode[] => {
      if (depth > 15) return []
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return []
      }
      const nodes: FileNode[] = []
      for (const e of entries) {
        if (e.name === 'node_modules' || e.name === '.vitepress') continue
        if (excludeDotFiles && e.name.startsWith('.')) continue
        const full = path.join(dir, e.name)
        const rel = toPosix(path.relative(this.srcDirAbs, full))
        if (e.isDirectory()) {
          nodes.push({ name: e.name, relPath: rel + '/', type: 'dir', children: walk(full, depth + 1) })
        } else if (e.isFile()) {
          nodes.push({ name: e.name, relPath: rel, type: 'file' })
        }
      }
      nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
      return nodes
    }
    return fs.existsSync(this.srcDirAbs) ? walk(this.srcDirAbs, 0) : []
  }

  readFile(relPath: string): { content: string; hash: string } {
    const abs = this.resolve(relPath)
    const content = stripBom(fs.readFileSync(abs, 'utf-8'))
    return { content, hash: sha1(content) }
  }

  /**
   * 写入 Markdown 文件（乐观锁：baseHash 不一致返回 null 表示冲突）。
   * 返回新 hash。
   *
   * BOM 处理与读取侧对齐：hash 比较和落盘都用去掉 BOM 后的内容，
   * 否则「读到的内容没变但 hash 变了」「写回后 BOM 静默消失」两类问题会同时出现。
   */
  writeFile(relPath: string, content: string, baseHash?: string): string | null {
    const abs = this.resolveWritable(relPath)
    if (!fs.existsSync(abs)) return null
    const next = stripBom(content)
    if (baseHash) {
      const current = sha1(stripBom(fs.readFileSync(abs, 'utf-8')))
      if (current !== baseHash) return null
    }
    fs.writeFileSync(abs, next, 'utf-8')
    return sha1(next)
  }

  create(relPath: string, type: 'file' | 'dir'): void {
    const abs = this.resolveWritable(relPath)
    if (fs.existsSync(abs)) throw new Error(`已存在: ${relPath}`)
    if (type === 'dir') {
      fs.mkdirSync(abs, { recursive: true })
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      const isMd = /\.(md|markdown)$/i.test(abs)
      const template = isMd
        ? `---\ntitle: ${path.basename(abs).replace(/\.(md|markdown)$/i, '')}\n---\n\n`
        : ''
      fs.writeFileSync(abs, template, 'utf-8')
    }
  }

  /**
   * 重命名 / 移动（同一实现），返回受影响的内部链接修正数量。
   * beforeWrite 在移动原路径及每个被改写链接的文件落盘前调用，供调用方备份。
   */
  rename(
    fromRel: string,
    toRel: string,
    beforeWrite?: (abs: string) => void
  ): { moved: boolean; linksFixed: number; isDir: boolean } {
    const from = this.resolveWritable(fromRel)
    const to = this.resolveWritable(toRel)
    if (!fs.existsSync(from)) throw new Error(`不存在: ${fromRel}`)
    if (fs.existsSync(to)) throw new Error(`目标已存在: ${toRel}`)
    const isDir = fs.statSync(from).isDirectory()
    beforeWrite?.(from)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.renameSync(from, to)
    const linksFixed = fixLinksAfterMove(this.srcDirAbs, from, to, isDir, beforeWrite)
    return { moved: true, linksFixed, isDir }
  }

  delete(relPath: string): void {
    const abs = this.resolveWritable(relPath)
    if (!fs.existsSync(abs)) throw new Error(`不存在: ${relPath}`)
    fs.rmSync(abs, { recursive: true, force: true })
  }

  exists(relPath: string): boolean {
    try {
      return fs.existsSync(this.resolve(relPath))
    } catch {
      return false
    }
  }

  absolute(relPath: string): string {
    return this.resolve(relPath)
  }

  /** 全站 Markdown 文件绝对路径列表（文章列表扫描用） */
  listMarkdownFiles(): string[] {
    return collectMarkdown(this.srcDirAbs)
  }

  /** 文档根目录绝对路径（栏目结构扫描等只读操作用） */
  get rootDir(): string {
    return this.srcDirAbs
  }

  /** 绝对路径转相对 srcDir 的 POSIX 路径 */
  relPathOf(abs: string): string {
    return toPosix(path.relative(this.srcDirAbs, abs))
  }
}

export function sha1(content: string): string {
  return crypto.createHash('sha1').update(content).digest('hex')
}

/** 去掉 UTF-8 BOM：读写两侧统一用无 BOM 内容参与 hash 与落盘 */
export function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/')
}

/**
 * 移动 / 重命名后，扫描全部文档修正指向旧位置的内部链接：
 * - 相对链接（./xxx）：文件移动精确匹配目标路径；目录移动匹配目录内所有文件
 * - 站点绝对链接（/route，含栏目页文章列表区块）：按路由重写
 */
function fixLinksAfterMove(
  srcDirAbs: string,
  fromAbs: string,
  toAbs: string,
  isDir: boolean,
  beforeWrite?: (abs: string) => void
): number {
  let fixed = 0
  const files = collectMarkdown(srcDirAbs)
  const linkRe = /(\[[^\]]*\]\()([^)\s]+)([^)]*\))/g

  // 路由 = 相对 srcDir 的 POSIX 路径去扩展名；目录移动时为目录前缀
  const fromRoute = toPosix(path.relative(srcDirAbs, fromAbs)).replace(/\.(md|markdown)$/i, '')
  const toRoute = toPosix(path.relative(srcDirAbs, toAbs)).replace(/\.(md|markdown)$/i, '')
  // 文件移动时若存在同名目录（guide/foo.md 与 guide/foo/ 并存），/foo 可能指向后者，放弃绝对链接改写避免误伤
  const ambiguous = !isDir && fs.existsSync(fromAbs.replace(/\.(md|markdown)$/i, ''))

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8')
    let changed = false
    const next = content.replace(linkRe, (match, head: string, target: string, tail: string) => {
      if (head.endsWith('!')) return match // 图片引用不动
      if (/^(https?:|mailto:|#|\/\/)/i.test(target)) return match
      if (target.startsWith('/')) {
        // 站点绝对路径（栏目页文章列表用此形式）：/fromRoute → /toRoute
        if (ambiguous || !fromRoute) return match
        const cut = target.search(/[#?]/)
        const pathPart = cut === -1 ? target : target.slice(0, cut)
        const suffix = cut === -1 ? '' : target.slice(cut)
        const bare = decodeURIComponent(pathPart.slice(1))
        let replaced: string | null = null
        if (isDir) {
          if (bare === fromRoute) replaced = `/${toRoute}`
          else if (bare.startsWith(fromRoute + '/')) {
            replaced = `/${toRoute}/${bare.slice(fromRoute.length + 1)}`
          }
        } else if (bare === fromRoute) {
          replaced = `/${toRoute}`
        }
        if (replaced === null || replaced === `/${bare}`) return match
        fixed++
        changed = true
        return `${head}${replaced}${suffix}${tail}`
      }
      const cleanTarget = target.split('#')[0].split('?')[0]
      if (!cleanTarget) return match
      const resolved = path.resolve(path.dirname(file), decodeURIComponent(cleanTarget))
      let toNew: string | null = null
      if (isDir) {
        // 目录移动：解析后落在旧目录内的都重写
        if (resolved !== fromAbs && !resolved.startsWith(fromAbs + path.sep)) return match
        const inner = path.relative(fromAbs, resolved)
        toNew = inner === '' ? toAbs : path.join(toAbs, inner)
      } else {
        if (resolved !== fromAbs) return match
        toNew = toAbs
      }
      // 计算从当前文件到新位置的新相对路径
      let rel = path.relative(path.dirname(file), toNew).replace(/\\/g, '/')
      if (!rel.startsWith('.')) rel = './' + rel
      // 保留锚点与查询
      const anchor = target.slice(cleanTarget.length)
      fixed++
      changed = true
      return `${head}${encodeURIComponent(rel).replace(/%2F/g, '/')}${anchor}${tail}`
    })
    if (changed) {
      beforeWrite?.(file)
      fs.writeFileSync(file, next, 'utf-8')
    }
  }
  return fixed
}

function collectMarkdown(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > 15) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.vitepress') continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full, depth + 1)
      else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) out.push(full)
    }
  }
  walk(root, 0)
  return out
}
