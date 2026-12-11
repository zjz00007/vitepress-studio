import { MAX_COLUMN_DEPTH, columnDepth } from '../../../shared/columnPath.js'
import type { ColumnEntry, PageNode, StudioConfig } from '../../../shared/types'

export interface ColumnOption {
  label: string
  value: string
  /** 目录层级（顶级 0，子栏目 1…），下拉里用于缩进展示 */
  depth?: number
}

/**
 * 「文章栏目」判定：目录直接包含至少一个 Markdown 文件。
 * 有文章的目录（如 api/）和已有栏目页的空栏目（仅 index.md）都算栏目，
 * 与用户对「文章目录」的直觉一致，也兼容栏目发布体系。
 */
function isColumn(node: PageNode): boolean {
  return (node.children ?? []).some((c) => c.type === 'file')
}

/**
 * 构建栏目下拉选项：（根目录）+ 所有文章栏目（含嵌套栏目），深度优先。
 * 传入 studio.config.columns 映射时，label 优先显示中文栏目名。
 * 嵌套栏目用全角空格 + `└` 缩进（全角空格不会被 HTML 折叠），与栏目管理表格的层级一致。
 */
export function columnOptions(pages: PageNode[], labels?: StudioConfig['columns']): ColumnOption[] {
  const opts: ColumnOption[] = [{ label: '（根目录）', value: '', depth: 0 }]
  const walk = (nodes: PageNode[]): void => {
    // 目录按路由排序，保证下拉顺序稳定，且与侧边栏列表的字母序一致
    const dirs = nodes.filter((n) => n.type === 'dir').sort((a, b) => a.route.localeCompare(b.route, 'zh-CN'))
    for (const n of dirs) {
      if (isColumn(n)) {
        const zh = labels?.[n.route]?.label
        const depth = n.route.split('/').length - 1
        const indent = '　'.repeat(depth) + (depth > 0 ? '└ ' : '')
        opts.push({
          label: zh ? `${indent}${zh}（/${n.route}）` : `${indent}/${n.route}`,
          value: n.route,
          depth
        })
      }
      walk(n.children ?? [])
    }
  }
  walk(pages)
  return opts
}

/**
 * 栏目显示名解析器：命中「最长前缀」的中文映射优先，否则按 fallback 回退。
 * - `full`：完整目录路径（内容管理表格没有单独的目录列，需要看全路径）
 * - `leaf`：目录最后一段（栏目管理表格已展示 /dir/，组头也承担了层级信息）
 *
 * 统一入口避免各处 `label ?? dir.split('/')[0]` / `label ?? dir.split('/').pop()`
 * 各写一套、所谓「回退目录名」指的是哪一段却各不相同。
 */
export function createColumnLabelResolver(
  labels?: StudioConfig['columns'],
  fallback: 'full' | 'leaf' = 'full'
): (dir: string) => string {
  const routes = Object.keys(labels ?? {}).sort((a, b) => b.length - a.length)
  return (dir: string): string => {
    const clean = dir.replace(/^\/+|\/+$/g, '')
    if (!clean) return '（根目录）'
    const hit = routes.find((r) => clean === r || clean.startsWith(r + '/'))
    if (hit) return labels?.[hit]?.label ?? hit
    return fallback === 'leaf' ? clean.split('/').pop() ?? clean : clean
  }
}

/** 栏目层级行：栏目管理、链接选择器等处共用同一套「谁是谁的子栏目」规则 */
export type ColumnRow =
  | { kind: 'group'; key: string; title: string; count: number }
  | { kind: 'col'; col: ColumnEntry; depth: number }

/**
 * 把扁平栏目列表整理成按顶级目录分组、子栏目缩进的行。
 * - 顶级目录自己是栏目（含「有子栏目文章」的聚合栏目）：只缩进子项，不再额外加组头
 * - 顶级目录只是分组（没有直属文章、子栏目也没有文章）：补一行组头
 */
export function groupColumns(columns: ColumnEntry[]): ColumnRow[] {
  const groups = new Map<string, ColumnEntry[]>()
  for (const c of columns) {
    const top = c.dir.split('/')[0] ?? c.dir
    const list = groups.get(top)
    if (list) list.push(c)
    else groups.set(top, [c])
  }
  const out: ColumnRow[] = []
  for (const [top, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))) {
    list.sort(
      (a, b) =>
        a.dir.split('/').length - b.dir.split('/').length ||
        a.dir.localeCompare(b.dir, 'zh-CN')
    )
    if (!list.some((c) => c.dir === top)) {
      out.push({ kind: 'group', key: `group:${top}`, title: top, count: list.length })
    }
    for (const col of list) {
      out.push({ kind: 'col', col, depth: col.dir.split('/').length - 1 })
    }
  }
  return out
}

/** 新建栏目「上级栏目」下拉选项：根目录 + 栏目树（组头 / 子栏目，带层级深度） */
export interface ColumnParentOption {
  label: string
  value: string
  depth: number
  kind: 'root' | 'group' | 'column'
}

/**
 * 上级栏目候选 = 根目录 + 现有栏目树（复用 groupColumns，与栏目管理表格同一套层级）。
 * 上级既可以是普通栏目，也可以是纯分组目录（组头），因此组头也作为可选项。
 * 超过 MAX_COLUMN_DEPTH 的目录不再作为候选（再建就超限了）。
 *
 * NSelect 只支持 render-label prop，不支持同名插槽；把缩进直接写进 label 最稳，
 * 下拉、选中回显和 filterable 过滤都能保持同一套父子观感（与 columnOptions 一致）。
 */
export function columnParentOptions(
  columns: ColumnEntry[],
  labels?: StudioConfig['columns']
): ColumnParentOption[] {
  const opts: ColumnParentOption[] = [
    { label: '根目录（创建顶级栏目）', value: '', depth: 0, kind: 'root' }
  ]
  for (const row of groupColumns(columns)) {
    if (row.kind === 'group') {
      if (columnDepth(row.title) >= MAX_COLUMN_DEPTH) continue
      const zh = labels?.[row.title]?.label
      opts.push({
        label: `📁 ${zh ?? row.title}（/${row.title}/）`,
        value: row.title,
        depth: 0,
        kind: 'group'
      })
    } else {
      if (columnDepth(row.col.dir) >= MAX_COLUMN_DEPTH) continue
      const name = row.col.label ?? row.col.dir.split('/').pop() ?? row.col.dir
      const branch = row.depth > 0 ? `${'　'.repeat(row.depth)}└ ` : ''
      opts.push({
        label: `${branch}${name}（/${row.col.dir}/）`,
        value: row.col.dir,
        depth: row.depth,
        kind: 'column'
      })
    }
  }
  return opts
}
