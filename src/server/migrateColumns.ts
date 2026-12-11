/**
 * 迁移预览的栏目播种（纯函数）。
 *
 * 从接管后的侧边栏多路径 + 导航推导栏目中文名，只播种、不覆盖 Studio 已有条目。
 * 与迁移的求值 / 分类流程无关，独立成模块便于单测与复用。
 */
import type { NavLink, SidebarItem, StudioConfig } from '../shared/types.js'
import { groupDirKey, normRoute } from './autosidebar.js'

/**
 * 从接管后的侧边栏多路径 + 导航推导栏目中文名（只播种，不覆盖 Studio 已有条目）。
 *
 * 分两层，因为 `scanColumns` 是递归的（目录直接含 md 即栏目）：
 *   ① 顶层栏目 `/tech/` → `tech`，文案优先取 nav（/tech → 技术分享），否则退回首个分组的文案；
 *   ② 嵌套栏目 `tech/guide` → 分组的目录标识（组内链接公共前缀，groupDirKey）+ 分组自己的文案。
 * 只播 ① 会让 tech/guide 这类嵌套栏目在栏目管理 / 新建文章 / 侧边栏编辑里退回英文目录名
 * （label 为 null → 占位符用 dir），applyColumnLabels 也拿不到 label，新分组只能是英文目录名。
 *
 * 顶层已播的键不被分组文案覆盖：分组文案可能只是子栏目名（规范与指南 ≠ 技术分享）。
 */
export function seedColumns(cfg: StudioConfig): Record<string, { label: string }> {
  const out: Record<string, { label: string }> = {}
  const sidebar = cfg.themeConfig?.sidebar
  if (!sidebar || Array.isArray(sidebar)) return out
  const navText = new Map<string, string>()
  const walkNav = (items: NavLink[]): void => {
    for (const it of items) {
      if (it.link) navText.set(normRoute(it.link), it.text)
      if (it.items) walkNav(it.items)
    }
  }
  if (cfg.themeConfig?.nav) walkNav(cfg.themeConfig.nav)

  // ① 顶层栏目
  for (const prefix of Object.keys(sidebar)) {
    const m = prefix.match(/^\/?([\w.\-]+(?:\/[\w.\-]+)*)\/?$/)
    if (!m) continue
    const dir = m[1]
    if (dir === 'index') continue
    let label = navText.get(normRoute('/' + dir))
    if (!label) {
      const items = sidebar[prefix]
      if (Array.isArray(items) && items[0]?.text) label = items[0].text
    }
    if (label) out[dir] = { label }
  }

  // ② 嵌套栏目（含组中组）
  for (const prefix of Object.keys(sidebar)) {
    const items = sidebar[prefix]
    if (!Array.isArray(items)) continue
    const walkGroups = (list: SidebarItem[]): void => {
      for (const g of list) {
        if (!g?.items) continue
        const raw = groupDirKey(g)
        if (raw) {
          const key = raw.replace(/^\//, '')
          const label = navText.get(normRoute('/' + key)) ?? (g.text || undefined)
          // 顶层已播的键（nav 推导出的栏目名）不覆盖
          if (label && !(key in out)) out[key] = { label }
        }
        walkGroups(g.items)
      }
    }
    walkGroups(items)
  }
  return out
}

/**
 * 把栏目播种应用到 proposed：数据源取「求值快照优先、磁盘 proposed 兜底」的 themeConfig。
 *
 * 栏目中文名是核心数据，不能依赖 themeConfig 是否被勾选接管：未勾选时侧边栏留在 config.mts
 * 照常生效，但 proposed 里没有 sidebar —— 直接用 proposed 播种会一条都种不上，
 * 栏目管理整页退回英文目录名（接管后「中文名没过来」的根因）。
 * 快照是求值后的生效配置，nav/sidebar 永远在；已勾选接管时两者本就是同一份对象。
 * 返回播种结果供接口回传（columnsSeed），proposed.columns 同步写入以便 diff 展示。
 */
export function applyColumnsSeed(
  proposed: StudioConfig,
  snapshot: Record<string, unknown>
): Record<string, { label: string }> {
  const themeConfig = (snapshot.themeConfig ?? proposed.themeConfig) as StudioConfig['themeConfig']
  const seed = seedColumns(themeConfig ? ({ themeConfig } as StudioConfig) : ({} as StudioConfig))
  if (Object.keys(seed).length > 0) {
    proposed.columns = { ...seed, ...proposed.columns }
  }
  return seed
}
