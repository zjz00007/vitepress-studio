/**
 * migrateSelection.ts 回归锁：迁移向导的增强功能勾选语义。
 *
 * 锁住两个 P0：
 *   1. 取消勾选必须真的关闭（不能因为从上一轮 proposed 取值而关不掉）；
 *   2. 勾选只生成 llms/seo/sitemap 增量补丁，页脚/区块/价格/广告原样保留。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import {
  canShowManagedFeature,
  composeFeaturePatch,
  hasManagedFeatureOn,
  isManagedFeatureOn,
  managedFeaturePatch,
  suggestedManagedFeatures
} from '../src/client/src/lib/migrateSelection.js'
import type { MigrateFeaturesHint, StudioFeatures } from '../src/shared/types.js'

let passed = 0
function ok(name: string, fn: () => void): void {
  try {
    fn()
    passed++
    console.log(`  ok ${name}`)
  } catch (e) {
    console.error(`  FAIL ${name}`)
    throw e
  }
}

const HINT: MigrateFeaturesHint = { llms: true, seo: true, sitemap: true }
const NONE: MigrateFeaturesHint = { llms: false, seo: false, sitemap: false }
const OWNED_NONE: MigrateFeaturesHint = { llms: false, seo: false, sitemap: false }

console.log('[migrateSelection] 预勾选与显隐')

ok('源码有提示时预勾选三项', () => {
  assert.deepEqual(suggestedManagedFeatures(HINT, OWNED_NONE, undefined), ['llms', 'seo', 'sitemap'])
})

ok('已自带实现时不再预勾选 llms / sitemap，但 seo 仍可补齐缺失标签', () => {
  const owned: MigrateFeaturesHint = { llms: true, seo: true, sitemap: true }
  assert.deepEqual(suggestedManagedFeatures(HINT, owned, undefined), ['seo'])
  assert.equal(canShowManagedFeature('llms', HINT, owned, undefined), false)
  assert.equal(canShowManagedFeature('sitemap', HINT, owned, undefined), false)
  assert.equal(canShowManagedFeature('seo', HINT, owned, undefined), true)
})

ok('磁盘上已开启的功能即使没有源码提示也必须显示并预勾选（否则无法关闭）', () => {
  const base: StudioFeatures = { llms: { enabled: true } }
  assert.equal(canShowManagedFeature('llms', NONE, OWNED_NONE, base), true)
  assert.deepEqual(suggestedManagedFeatures(NONE, OWNED_NONE, base), ['llms'])
})

console.log('[migrateSelection] 勾选补丁（P0 回归）')

ok('取消两个已开启功能中的一个：另一个保持开启，取消的显式关闭', () => {
  // 模拟磁盘基线：llms + seo 都已开启；用户现在只保留 seo
  const base: StudioFeatures = {
    llms: { enabled: true, intro: '保留我' },
    seo: { perPageMeta: true, autoDescription: true }
  }
  const patch = managedFeaturePatch(base, ['seo'])
  assert.equal(patch.llms?.enabled, false)
  assert.equal(patch.llms?.intro, '保留我') // 关掉开关但保留用户内容
  assert.equal(patch.seo?.perPageMeta, true)
  assert.equal(patch.seo?.autoDescription, true)
})

ok('基线里没有的键、未勾选时不产出（避免无意义的 diff 噪音）', () => {
  const patch = managedFeaturePatch(undefined, [])
  assert.deepEqual(patch, {})
  assert.equal(composeFeaturePatch(undefined, []), undefined)
})

ok('基线已开启且保持勾选 → compose 返回 undefined，不触发第二次预览', () => {
  const base: StudioFeatures = { llms: { enabled: true } }
  assert.equal(composeFeaturePatch(base, ['llms']), undefined)
})

ok('勾选 seo / sitemap 写入开启值', () => {
  const patch = managedFeaturePatch(undefined, ['seo', 'sitemap'])
  assert.deepEqual(patch.seo, { perPageMeta: true, autoDescription: true })
  assert.deepEqual(patch.sitemap, { enabled: true, lastmodFromFile: true })
})

ok('补丁只含三个增强键，页脚/区块/价格/广告不进入补丁', () => {
  const base: StudioFeatures = {
    footer: { enabled: true, copyright: '© x' },
    ads: { enabled: true, items: [{ image: '/a.png' }] },
    pricing: { enabled: true, plans: [{ name: 'Pro' }] }
  }
  const patch = managedFeaturePatch(base, ['llms'])
  assert.deepEqual(Object.keys(patch).sort(), ['llms'])
  assert.equal('footer' in patch, false)
  assert.equal('ads' in patch, false)
  assert.equal('pricing' in patch, false)
})

console.log('[migrateSelection] 开启态判定')

ok('seo 任一子开关为 true 即视为开启', () => {
  assert.equal(isManagedFeatureOn({ seo: { autoDescription: true } }, 'seo'), true)
  assert.equal(isManagedFeatureOn({ seo: { perPageMeta: false, autoDescription: false } }, 'seo'), false)
})

ok('hasManagedFeatureOn 只看三个增强键，页脚不算', () => {
  assert.equal(hasManagedFeatureOn({ footer: { enabled: true } }), false)
  assert.equal(hasManagedFeatureOn({ llms: { enabled: true } }), true)
})

console.log(`[migrateSelection] ${passed} 项通过`)
