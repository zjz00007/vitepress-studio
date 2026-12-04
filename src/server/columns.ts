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

/** 扫描全部栏目（深度优先，名称排序），label 读自配置映射 */
export function scanColumns(srcDirAbs: string, config: StudioConfig): ColumnEntry[] {
  const labels = config.columns ?? {}
  const out: ColumnEntry[] = []
  const walk = (nodes: ReturnType<typeof scanPages>): void => {
    for (const n of nodes) {
      if (n.type !== 'dir') continue
      if ((n.children ?? []).some((c) => c.type === 'file')) {
        const dir = n.route
        out.push({
          dir,
          label: labels[dir]?.label ?? null,
          articles: scanColumnArticles(srcDirAbs, dir).length,
          hasIndex: fs.existsSync(path.resolve(srcDirAbs, columnIndexRelPath(dir)))
        })
      }
      walk(n.children ?? [])
    }
  }
  walk(scanPages(srcDirAbs))
  return out.sort((a, b) => a.dir.localeCompare(b.dir, 'zh-CN'))
}

/** 栏目页 index.md 初始内容（frontmatter 中文标题 + 空文章列表区块） */
export function buildColumnIndexContent(label: string): string {
  return `---\ntitle: ${label}\n---\n\n# ${label}\n\n${LIST_START}\n\n${LIST_END}\n`
}
