/**
 * 功能扩展目录 + 适用性判据单测（纯函数，不碰文件系统）。
 *
 * 回归锁：
 * ① 目录 id 唯一、item.carrier 与分组一致（新增功能漏登记会被这里拦住）；
 * ② theme 载体：free/studio 可用，custom 需融合模式；
 * ③ runtime 载体：仅托管模式；
 * ④ isFeatureEnabled 与 server/theme.ts 的生成判据一致；
 * ⑤ collectUnavailableFeatures 能把「已启用但不可用」的功能完整列出。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import {
  DEFAULT_ROBOTS_CONTENT,
  FEATURE_GROUPS,
  canUseCarrier,
  carrierDisabledReason,
  collectUnavailableFeatures,
  isFeatureEnabled
} from '../src/shared/features.js'
import type { FeatureContext } from '../src/shared/features.js'
import type { StudioConfig } from '../src/shared/types.js'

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

const freeManaged: FeatureContext = {
  themeState: 'free',
  themeComposeAvailable: false,
  compose: false,
  attachMode: 'managed'
}
const customNoCompose: FeatureContext = {
  themeState: 'custom',
  themeComposeAvailable: true,
  compose: false,
  attachMode: 'none'
}
const customCompose: FeatureContext = {
  themeState: 'custom',
  themeComposeAvailable: true,
  compose: true,
  attachMode: 'managed'
}

ok('功能目录：id 唯一，item.carrier 与分组载体一致', () => {
  const ids = FEATURE_GROUPS.flatMap((g) => g.items.map((i) => i.id))
  assert.equal(new Set(ids).size, ids.length, `功能 id 重复：${ids.join(',')}`)
  for (const g of FEATURE_GROUPS) {
    for (const i of g.items) assert.equal(i.carrier, g.carrier, `${i.id} 的 carrier 与分组不一致`)
  }
})

ok('功能目录：每项都有图标、一句话说明与唯一 key（主从双栏导航依赖）', () => {
  const keys = FEATURE_GROUPS.flatMap((g) => g.items.map((i) => i.key))
  assert.equal(new Set(keys).size, keys.length, `功能 key 重复：${keys.join(',')}`)
  for (const g of FEATURE_GROUPS) {
    for (const i of g.items) {
      assert.ok(i.icon, `${i.id} 缺少左栏图标`)
      assert.ok(i.summary.length >= 6, `${i.id} 的一句话说明过短`)
      // 详情面板用 key 判定 v-show，key 必须稳定且非空
      assert.equal(i.key, i.id, `${i.id} 的 key 应与 id 一致（简化详情面板判定）`)
    }
  }
})

ok('canUseCarrier：theme 载体 free 可用，custom 需融合模式', () => {
  assert.ok(canUseCarrier('theme', freeManaged))
  assert.ok(!canUseCarrier('theme', customNoCompose))
  assert.ok(canUseCarrier('theme', customCompose))
  assert.equal(carrierDisabledReason('theme', freeManaged), undefined)
  assert.match(carrierDisabledReason('theme', customNoCompose) ?? '', /融合模式/)
})

ok('canUseCarrier：runtime 载体仅托管模式可用', () => {
  assert.ok(canUseCarrier('runtime', freeManaged))
  assert.ok(!canUseCarrier('runtime', { ...freeManaged, attachMode: 'inject' }))
  assert.ok(!canUseCarrier('runtime', { ...freeManaged, attachMode: 'none' }))
  assert.match(carrierDisabledReason('runtime', customNoCompose) ?? '', /托管/)
})

ok('isFeatureEnabled：页脚/区块/价格方案/广告/构建增强判据一致', () => {
  assert.ok(!isFeatureEnabled({}, 'footer'))

  const cfg: StudioConfig = {
    features: {
      footer: { enabled: true },
      homeBlocks: [{ type: 'cta', title: 't' }],
      pricing: { enabled: true, plans: [{ name: '专业版' }] },
      ads: { enabled: true, items: [{ link: 'https://x' }] },
      llms: { enabled: true },
      seo: { autoDescription: true },
      sitemap: { enabled: true },
      robots: { enabled: true }
    }
  }
  for (const id of ['footer', 'homeBlocks', 'pricing', 'ads', 'llms', 'seo', 'sitemap', 'robots'] as const) {
    assert.ok(isFeatureEnabled(cfg, id), `${id} 应为已启用`)
  }

  // 广告必须 enabled + 非空条目（与 server/theme.ts 一致）
  assert.ok(!isFeatureEnabled({ features: { ads: { enabled: true, items: [] } } }, 'ads'))
  assert.ok(!isFeatureEnabled({ features: { ads: { items: [{ link: '/x' }] } } }, 'ads'))
  assert.ok(!isFeatureEnabled({ features: { homeBlocks: [] } }, 'homeBlocks'))
  assert.ok(!isFeatureEnabled({ features: { pricing: { plans: [{ name: 'x' }] } } }, 'pricing'))
  assert.ok(!isFeatureEnabled({ features: { seo: {} } }, 'seo'))
  assert.ok(!isFeatureEnabled({ features: { robots: {} } }, 'robots'))
})

ok('robots 默认模板：允许全部抓取，Sitemap 留给构建时按站点网址追加', () => {
  assert.match(DEFAULT_ROBOTS_CONTENT, /User-agent:\s*\*/)
  assert.match(DEFAULT_ROBOTS_CONTENT, /Allow:\s*\//)
  assert.match(DEFAULT_ROBOTS_CONTENT, /Content-Signal:/)
  assert.ok(!/Sitemap:/i.test(DEFAULT_ROBOTS_CONTENT), '默认模板不应写死具体站点的 Sitemap')
})

ok('collectUnavailableFeatures：custom 未融合 + 非托管时列出全部已启用功能', () => {
  const cfg: StudioConfig = {
    features: {
      footer: { enabled: true },
      homeBlocks: [{ type: 'cta', title: 't' }],
      pricing: { enabled: true, plans: [{ name: '专业版' }] },
      ads: { enabled: true, items: [{ link: 'https://x' }] },
      llms: { enabled: true },
      sitemap: { enabled: true },
      robots: { enabled: true }
    }
  }
  const names = collectUnavailableFeatures(cfg, customNoCompose).map((i) => i.name)
  for (const n of ['富页脚', '首页区块', '价格方案', '自定义广告位', 'llms.txt', 'sitemap.xml', 'robots.txt']) {
    assert.ok(names.includes(n), `应提示 ${n}，got ${JSON.stringify(names)}`)
  }
  // 未启用的 SEO 不提示
  assert.ok(!names.includes('SEO 增强'))
})

ok('collectUnavailableFeatures：环境可用时不提示；启用融合后内容扩展不再提示', () => {
  const content: StudioConfig = {
    features: { footer: { enabled: true }, homeBlocks: [{ type: 'cta', title: 't' }] }
  }
  assert.equal(collectUnavailableFeatures(content, freeManaged).length, 0)
  assert.equal(collectUnavailableFeatures(content, customCompose).length, 0)
})

console.log(`features.test: ${passed} passed`)
