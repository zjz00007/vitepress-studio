import type { PageNode, SidebarItem, SidebarValue } from '../../../shared/types'

/** 模块级 uid 生成器：导航与侧边栏共用，保证所有拖拽列表的 item-key 不冲突 */
let uidSeed = 0
export function nextNavUid(): number {
  return ++uidSeed
}

/** 为拖拽条目补齐内部 __uid（仅存在于内存，落盘前由 cleanConfig 剥离） */
export function initNavUids<T extends { items?: T[] }>(item: T): void {
  if (!('__uid' in item)) (item as T & { __uid: number }).__uid = nextNavUid()
  for (const child of item.items ?? []) initNavUids(child)
}

/**
 * 把链接（/guide/xxx）反查为页面标题，让编辑器展示「页面名称」而不是路由。
 * 找不到对应文件时（外链、目录链接、已删除页面）原样返回链接。
 */
export function linkLabel(link: string | undefined, pages: PageNode[]): string {
  if (!link) return '选择链接'
  // 外链原样展示（含协议相对、mailto、tel），不做站内路由反查
  if (/^(https?:\/\/|\/\/|mailto:|tel:)/i.test(link)) return link
  const route = link.replace(/^\//, '').replace(/\/$/, '')
  const page = findPage(pages, route)
  return page ? page.title ?? page.name : link
}

function findPage(nodes: PageNode[], route: string): PageNode | null {
  for (const n of nodes) {
    if (n.type === 'file' && (n.route === route || `${n.route}/` === route)) return n
    if (n.children) {
      const found = findPage(n.children, route)
      if (found) return found
    }
  }
  return null
}

/** 只读地把 sidebar 统一成「路径前缀 -> 条目数组」，不改动配置 */
export function readSidebarMap(sidebar: SidebarValue | undefined): Record<string, SidebarItem[]> {
  if (Array.isArray(sidebar)) return { '/': sidebar }
  if (!sidebar || typeof sidebar !== 'object') return {}
  return sidebar as Record<string, SidebarItem[]>
}

/** 统计某组侧边栏下真正的页面链接数（分组标题不计） */
export function countSidebarLinks(items: SidebarItem[]): number {
  let n = 0
  for (const item of items) {
    if (item.link) n++
    if (item.items) n += countSidebarLinks(item.items)
  }
  return n
}
