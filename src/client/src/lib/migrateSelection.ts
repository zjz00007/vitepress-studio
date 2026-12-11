/**
 * 迁移向导的「增强功能勾选」纯函数（无 Vue 依赖，可单测）。
 *
 * 这段逻辑曾内联在 MigrateWizardModal.vue 里，导致两个问题（P0）：
 *   1. 取消勾选时从「上一轮服务端回显的 proposed.features」取值，功能关不掉；
 *   2. 只组装 llms/seo/sitemap 三键后整对象覆盖 features，会把页脚/区块/价格/广告抹掉。
 * 现在统一在这里：以**磁盘基线** base 为准生成「增量补丁」：
 *   - 勾选 → 写入该功能的开启值（保留 base 里的其它字段，如 llms.intro）；
 *   - 取消且 base 本来有 → 写入 enabled:false / 子开关全关（保留字段，真正关闭）；
 *   - base 本来没有 → 省略该键（不制造无意义的 diff 噪音）。
 * 未管理的键（footer/homeBlocks/pricing/ads/robots）原样保留在服务端合并结果里。
 */
import type { MigrateFeaturesHint, StudioFeatures } from '../../../shared/types'

export type ManagedFeatureId = 'llms' | 'seo' | 'sitemap'

export const MANAGED_FEATURE_IDS: readonly ManagedFeatureId[] = ['llms', 'seo', 'sitemap']

export type ManagedFeaturePatch = Pick<StudioFeatures, 'llms' | 'seo' | 'sitemap'>

/** 单个增强功能是否处于开启态（seo 任一子开关为 true 即算开启） */
export function isManagedFeatureOn(features: StudioFeatures | undefined, id: ManagedFeatureId): boolean {
  if (!features) return false
  if (id === 'llms') return features.llms?.enabled === true
  if (id === 'sitemap') return features.sitemap?.enabled === true
  return features.seo?.perPageMeta === true || features.seo?.autoDescription === true
}

/** 是否存在任一开启的增强功能（用于「依赖 siteUrl」提示） */
export function hasManagedFeatureOn(features: StudioFeatures | undefined): boolean {
  return MANAGED_FEATURE_IDS.some((id) => isManagedFeatureOn(features, id))
}

/**
 * 勾选框是否显示：
 *   - 磁盘上已经开启 → 必须显示（否则用户无法关闭）；
 *   - 配置里有等价实现且 Studio 版是纯空操作（llms/sitemap owned）→ 不显示；
 *   - 其余只在源码提示 featuresHint 时显示。
 */
export function canShowManagedFeature(
  id: ManagedFeatureId,
  hint: MigrateFeaturesHint,
  owned: MigrateFeaturesHint,
  base: StudioFeatures | undefined
): boolean {
  if (isManagedFeatureOn(base, id)) return true
  if (!hint[id]) return false
  return id === 'seo' || !owned[id]
}

/** 首次打开时预勾选：磁盘已开启的 + 源码提示且 Studio 版真能产生新效果的 */
export function suggestedManagedFeatures(
  hint: MigrateFeaturesHint,
  owned: MigrateFeaturesHint,
  base: StudioFeatures | undefined
): ManagedFeatureId[] {
  return MANAGED_FEATURE_IDS.filter(
    (id) => isManagedFeatureOn(base, id) || canShowManagedFeature(id, hint, owned, base)
  )
}

/**
 * 由磁盘基线 + 当前勾选生成 features 增量补丁。
 * 返回空对象表示「本次不传 features」，由服务端保持磁盘原值。
 */
export function managedFeaturePatch(
  base: StudioFeatures | undefined,
  active: readonly string[]
): ManagedFeaturePatch {
  const on = new Set(active)
  const patch: ManagedFeaturePatch = {}

  if (on.has('llms')) patch.llms = { ...(base?.llms ?? {}), enabled: true }
  else if (base?.llms !== undefined) patch.llms = { ...base.llms, enabled: false }

  if (on.has('seo')) patch.seo = { ...(base?.seo ?? {}), perPageMeta: true, autoDescription: true }
  else if (base?.seo !== undefined) patch.seo = { ...base.seo, perPageMeta: false, autoDescription: false }

  if (on.has('sitemap')) patch.sitemap = { ...(base?.sitemap ?? {}), enabled: true, lastmodFromFile: true }
  else if (base?.sitemap !== undefined) patch.sitemap = { ...base.sitemap, enabled: false }

  return patch
}

/** 给 /api/migrate/preview 的 features 参数；与基线完全一致时返回 undefined（不制造空 diff） */
export function composeFeaturePatch(
  base: StudioFeatures | undefined,
  active: readonly string[]
): ManagedFeaturePatch | undefined {
  const patch = managedFeaturePatch(base, active)
  if (Object.keys(patch).length === 0) return undefined
  const unchanged = MANAGED_FEATURE_IDS.every(
    (id) => JSON.stringify(patch[id]) === JSON.stringify(base?.[id])
  )
  return unchanged ? undefined : patch
}
