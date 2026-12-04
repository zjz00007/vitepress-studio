import type { PageNode, StudioConfig } from '../../../shared/types'

export interface ColumnOption {
  label: string
  value: string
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
 */
export function columnOptions(pages: PageNode[], labels?: StudioConfig['columns']): ColumnOption[] {
  const opts: ColumnOption[] = [{ label: '（根目录）', value: '' }]
  const walk = (nodes: PageNode[]): void => {
    for (const n of nodes) {
      if (n.type !== 'dir') continue
      if (isColumn(n)) {
        const zh = labels?.[n.route]?.label
        opts.push({ label: zh ? `${zh}（/${n.route}）` : '/' + n.route, value: n.route })
      }
      walk(n.children ?? [])
    }
  }
  walk(pages)
  return opts
}
