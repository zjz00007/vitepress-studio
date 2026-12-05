import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import { stripBom } from './files.js'
import type { PageNode } from '../shared/types.js'

/** 扫描文档目录生成页面树（供内部页面选择器使用） */
export function scanPages(srcDirAbs: string): PageNode[] {
  const walk = (dir: string, depth: number): PageNode[] => {
    if (depth > 12) return []
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const nodes: PageNode[] = []
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.vitepress' || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        nodes.push({
          name: e.name,
          route: toRoute(srcDirAbs, full),
          type: 'dir',
          children: walk(full, depth + 1)
        })
      } else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) {
        nodes.push({
          name: e.name.replace(/\.(md|markdown)$/i, ''),
          route: toRoute(srcDirAbs, full),
          title: extractTitle(full),
          type: 'file'
        })
      }
    }
    // 目录在前、文件在后，各自按名称排序
    nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
    return nodes
  }
  return fs.existsSync(srcDirAbs) ? walk(srcDirAbs, 0) : []
}

/** 绝对路径 -> 以 / 分隔的路由形式（无扩展名，index -> ''） */
export function toRoute(srcDirAbs: string, fileAbs: string): string {
  const rel = path.relative(srcDirAbs, fileAbs).replace(/\\/g, '/')
  const noExt = rel.replace(/\.(md|markdown)$/i, '')
  return noExt === 'index' ? '' : noExt
}

/** 标题提取：Frontmatter title -> 一级标题 -> 文件名 */
export function extractTitle(fileAbs: string): string {
  try {
    const raw = stripBom(fs.readFileSync(fileAbs, 'utf-8'))
    const { data, content } = matter(raw)
    if (typeof data.title === 'string' && data.title.trim()) return data.title.trim()
    const h1 = /^#\s+(.+)$/m.exec(content)
    if (h1) return h1[1].trim()
  } catch { /* ignore */ }
  return path.basename(fileAbs).replace(/\.(md|markdown)$/i, '')
}
