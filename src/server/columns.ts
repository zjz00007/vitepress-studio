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
import { scanColumnArticles, LIST_START, LIST_END } from './column.js'

/** 栏目结构统计（不含中文名映射，纯文件系统事实，可被缓存） */
export interface ColumnStat {
  /** 栏目目录路由名（相对 srcDir 的 POSIX 路径） */
  dir: string
  /** 本目录直属文章数（排除 index.md 与 draft） */
  articles: number
  /** 所有子栏目文章总数（不含本目录直属文章） */
  descendantArticles: number
  /** 没有直属文章、主要靠子栏目聚合的父栏目 */
  aggregate: boolean
  /** 是否存在栏目页 index.md */
  hasIndex: boolean
}

/**
 * 扫描栏目结构（深度优先）。文章数由调用方注入，便于复用文章索引缓存：
 * - 服务端走 `ContentManager.columnStats()`（计数来自文章索引，不再解析 Markdown）
 * - 单测/兜底走 `scanColumns()`（按目录重新解析，保证纯函数可用）
 *
 * 除了「目录里直接有 Markdown」的传统栏目，也把「自身没有直属文章、
 * 但子栏目有文章」的纯分组目录作为聚合栏目返回（aggregate=true），
 * 这样父栏目页可以统一聚合子栏目文章。
 */
export function scanColumnStats(
  srcDirAbs: string,
  countDirect: (dirRel: string) => number
): ColumnStat[] {
  const out: ColumnStat[] = []

  /** 返回该目录整棵子树的文章总数（含自身直属文章） */
  const walk = (dirAbs: string, dirRel: string, depth: number): number => {
    if (depth > 12) return 0
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true })
    } catch {
      return 0
    }

    let hasDirectMarkdown = false
    let hasIndex = false
    let childTotal = 0
    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '.vitepress' || e.name.startsWith('.')) continue
        const childRel = dirRel ? `${dirRel}/${e.name}` : e.name
        childTotal += walk(path.join(dirAbs, e.name), childRel, depth + 1)
      } else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) {
        hasDirectMarkdown = true
        // 栏目页固定是 index.md（columnIndexRelPath），index.markdown 不算
        if (/^index\.md$/i.test(e.name)) hasIndex = true
      }
    }

    const directCount = dirRel ? countDirect(dirRel) : 0
    // 根目录不是栏目（根级文章不参与任何栏目计数，与旧版 scanPages 口径一致）
    if (dirRel && (hasDirectMarkdown || childTotal > 0)) {
      out.push({
        dir: dirRel,
        articles: directCount,
        descendantArticles: childTotal,
        aggregate: directCount === 0 && childTotal > 0,
        hasIndex
      })
    }
    return directCount + childTotal
  }

  walk(srcDirAbs, '', 0)
  return out.sort((a, b) => a.dir.localeCompare(b.dir, 'zh-CN'))
}

/** 把配置里的中文名 / autoList 叠加到结构统计上（配置变化无需重扫磁盘） */
export function applyColumnConfig(stats: ColumnStat[], config: StudioConfig): ColumnEntry[] {
  const labels = config.columns ?? {}
  return stats.map((s) => ({
    ...s,
    label: labels[s.dir]?.label ?? null,
    autoList: labels[s.dir]?.autoList !== false
  }))
}

/**
 * 纯函数版栏目扫描（单测 / 无共享索引时兜底）。
 * 服务端请求走 `ContentManager.columnStats()` + `applyColumnConfig()`，避免重复解析文章。
 */
export function scanColumns(srcDirAbs: string, config: StudioConfig): ColumnEntry[] {
  return applyColumnConfig(
    scanColumnStats(srcDirAbs, (dir) => scanColumnArticles(srcDirAbs, dir).length),
    config
  )
}

/** 栏目页 index.md 初始内容（frontmatter 中文标题 + 空文章列表区块） */
export function buildColumnIndexContent(label: string): string {
  return `---\ntitle: ${label}\n---\n\n# ${label}\n\n${LIST_START}\n\n${LIST_END}\n`
}
