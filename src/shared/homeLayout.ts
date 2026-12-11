/**
 * 首页 Studio 区块的版式顺序（纯数据 / 纯函数，前后端与单测共用）。
 *
 * 为什么单独一个字段（`features.homeOrder`）而不是依赖 homeBlocks 数组顺序：
 * - 首页有四个可排序区块，其中「价格方案」不在 homeBlocks 数组里；
 * - 关闭 / 删除某个区块时位置要保留，重新启用后回到原处；
 * - 渲染端只需要一份有序 id 列表，不必混用「数组顺序 + 数字索引」两套来源。
 *
 * 兼容规则：字段缺失、含未知 id、重复、只写了一部分时，都由 normalizeHomeOrder
 * 归一到「合法、去重、补齐」的完整列表 —— 缺省结果与旧版顺序一致。
 */
import type { HomeSectionId } from './types.js'

export const HOME_SECTION_IDS = ['cta', 'cards', 'gallery', 'pricing'] as const

/** 编辑器里每行的展示名（与功能扩展的其它文案保持同一套用户语言） */
export const HOME_SECTION_LABELS: Record<HomeSectionId, string> = {
  cta: 'CTA 横幅',
  cards: '卡片组',
  gallery: '图片墙',
  pricing: '价格方案'
}

export function isHomeSectionId(value: unknown): value is HomeSectionId {
  return typeof value === 'string' && (HOME_SECTION_IDS as readonly string[]).includes(value)
}

/**
 * 把任意输入归一成完整、无重复、顺序稳定的首页区块列表：
 * 未知 id 丢弃，重复项只留第一次出现的位置，缺的按规范顺序追加到末尾。
 */
export function normalizeHomeOrder(order: unknown): HomeSectionId[] {
  const result: HomeSectionId[] = []
  if (Array.isArray(order)) {
    for (const id of order) {
      if (isHomeSectionId(id) && !result.includes(id)) result.push(id)
    }
  }
  for (const id of HOME_SECTION_IDS) {
    if (!result.includes(id)) result.push(id)
  }
  return result
}

/** 读取配置里的顺序（服务端生成主题数据、前端编辑器共用） */
export function homeOrderOf(features: { homeOrder?: unknown } | undefined): HomeSectionId[] {
  return normalizeHomeOrder(features?.homeOrder)
}
