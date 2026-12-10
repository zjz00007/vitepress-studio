/**
 * 栏目管理：目录英文名与中文显示名的绑定。
 *
 * 栏目判定与前端 lib/columns.ts 一致：目录直接包含至少一个 Markdown 文件即栏目。
 * 中文名映射存放在 studio.config.json 顶层 columns 字段（key=目录路由名），
 * 走统一的 diff 预览保存流；目录本身的创建/删除是文件操作（立即生效）。
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ColumnEntry, StudioConfig } from '../shared/types.js'
import { scanPages } from './pages.js'
import { scanColumnArticles, columnIndexRelPath, LIST_START, LIST_END } from './column.js'

/**
 * 扫描全部栏目（深度优先，名称排序），label 读自配置映射。
 *
 * 除了「目录里直接有 Markdown」的传统栏目，也把「自身没有直属文章、
 * 但子栏目有文章」的纯分组目录作为聚合栏目返回（aggregate=true），
 * 这样父栏目页可以统一聚合子栏目文章。
 */
export function scanColumns(srcDirAbs: string, config: StudioConfig): ColumnEntry[] {
  const labels = config.columns ?? {}
  const out: ColumnEntry[] = []

  /** 返回该目录整棵子树的文章总数（含自身直属文章） */
  const walk = (nodes: ReturnType<typeof scanPages>): number => {
    let subtreeTotal = 0
    for (const n of nodes) {
      if (n.type !== 'dir') continue
      const childTotal = walk(n.children ?? [])
      const directArticles = scanColumnArticles(srcDirAbs, n.route)
      const directCount = directArticles.length
      const hasAnyDirectMarkdown = (n.children ?? []).some((c) => c.type === 'file')

      // 传统栏目：目录里有 Markdown；聚合栏目：自己没有 Markdown，但后代有文章
      if (hasAnyDirectMarkdown || childTotal > 0) {
        out.push({
          dir: n.route,
          label: labels[n.route]?.label ?? null,
          articles: directCount,
          descendantArticles: childTotal,
          aggregate: directCount === 0 && childTotal > 0,
          hasIndex: fs.existsSync(path.resolve(srcDirAbs, columnIndexRelPath(n.route))),
          autoList: labels[n.route]?.autoList !== false
        })
      }
      subtreeTotal += directCount + childTotal
    }
    return subtreeTotal
  }

  walk(scanPages(srcDirAbs))
  return out.sort((a, b) => a.dir.localeCompare(b.dir, 'zh-CN'))
}

/** 栏目页 index.md 初始内容（frontmatter 中文标题 + 空文章列表区块） */
export function buildColumnIndexContent(label: string): string {
  return `---\ntitle: ${label}\n---\n\n# ${label}\n\n${LIST_START}\n\n${LIST_END}\n`
}
