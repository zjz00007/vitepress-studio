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
import fs from 'node:fs'
import {
  DEFAULT_ROBOTS_CONTENT,
  FEATURE_CONFIG_KEYS,
  FEATURE_GROUPS,
  FEATURE_IDS,
  FEATURE_ITEM_KEYS,
  canUseCarrier,
  carrierDisabledReason,
  collectUnavailableFeatures,
  featureCountLabel,
  featureNavMeta,
  isFeatureEnabled,
  resolveFeatureState,
  RUNTIME_SWITCH_PATHS,
  setFeatureEnabled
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

// ---------- P0：判据单一化 ----------

ok('resolveFeatureState：on（开关）/ effective（有内容）必须分开', () => {
  // 广告：开但无条目 → on=true, effective=false（正是「开着开关却看到未启用」的来源）
  assert.deepEqual(resolveFeatureState({ features: { ads: { enabled: true } } }, 'ads'), {
    on: true,
    effective: false
  })
  assert.deepEqual(resolveFeatureState({ features: { ads: { enabled: true, items: [] } } }, 'ads'), {
    on: true,
    effective: false
  })
  // 只有 title（历史字段、无图无链接）不算可渲染内容
  assert.deepEqual(resolveFeatureState({ features: { ads: { enabled: true, items: [{ title: 'x' }] } } }, 'ads'), {
    on: true,
    effective: false
  })
  assert.deepEqual(resolveFeatureState({ features: { ads: { enabled: true, items: [{ link: '/x' }] } } }, 'ads'), {
    on: true,
    effective: true
  })
  // 关掉后即使用条目也不生效
  assert.deepEqual(resolveFeatureState({ features: { ads: { items: [{ link: '/x' }] } } }, 'ads'), {
    on: false,
    effective: false
  })

  // 价格方案：开但无有效套餐 → on=true, effective=false（与 theme.ts 生成判据同一口径）
  assert.deepEqual(resolveFeatureState({ features: { pricing: { enabled: true } } }, 'pricing'), {
    on: true,
    effective: false
  })
  assert.deepEqual(
    resolveFeatureState({ features: { pricing: { enabled: true, plans: [{ name: '专业版' }] } } }, 'pricing'),
    { on: true, effective: true }
  )
  // 套餐只有描述（没名称/价格/权益）同样不算
  assert.equal(
    resolveFeatureState({ features: { pricing: { enabled: true, plans: [{ description: 'x' }] } } }, 'pricing').effective,
    false
  )

  // 首页区块没有 enabled 字段：有条目即 on
  assert.deepEqual(resolveFeatureState({ features: { homeBlocks: [{ type: 'cta', title: 't' }] } }, 'homeBlocks'), {
    on: true,
    effective: true
  })
  // SEO 是两个子开关，任一打开即 on
  assert.deepEqual(resolveFeatureState({ features: { seo: { autoDescription: true } } }, 'seo'), {
    on: true,
    effective: true
  })
  assert.deepEqual(resolveFeatureState({}, 'footer'), { on: false, effective: false })
})

ok('isFeatureEnabled = effective（兼容入口不再有第二套判据）', () => {
  const cfg: StudioConfig = { features: { ads: { enabled: true } } }
  assert.equal(isFeatureEnabled(cfg, 'ads'), false)
  assert.equal(resolveFeatureState(cfg, 'ads').effective, isFeatureEnabled(cfg, 'ads'))
})

ok('setFeatureEnabled：只作用于 switch 功能，保留其它字段，缺对象时自动建', () => {
  const cfg: StudioConfig = { features: { footer: { enabled: false, copyright: 'x' } } }
  assert.equal(setFeatureEnabled(cfg, 'footer', true), true)
  assert.equal(cfg.features?.footer?.enabled, true)
  assert.equal(cfg.features?.footer?.copyright, 'x', '开关不能冲掉同对象的其它字段')

  const empty: StudioConfig = {}
  assert.equal(setFeatureEnabled(empty, 'llms', true), true)
  assert.deepEqual(empty.features, { llms: { enabled: true } })

  // homeBlocks / seo 没有统一开关，调用方不该走这里
  const noSwitch: StudioConfig = {}
  assert.equal(setFeatureEnabled(noSwitch, 'homeBlocks', true), false)
  assert.equal(setFeatureEnabled(noSwitch, 'seo', true), false)
})

ok('featureNavMeta：开但无内容时给黄色警告，关闭时不显示', () => {
  assert.equal(featureNavMeta({ features: { ads: { enabled: false } } }, 'ads'), null)
  assert.deepEqual(featureNavMeta({ features: { ads: { enabled: true } } }, 'ads'), {
    text: '无广告',
    warn: true
  })
  // 有 3 条但全是历史 title 字段 → 仍然「无广告」（诚实提示）
  assert.deepEqual(
    featureNavMeta({ features: { ads: { enabled: true, items: [{ title: '1' }, { title: '2' }, { title: '3' }] } } }, 'ads'),
    { text: '无广告', warn: true }
  )
  assert.deepEqual(
    featureNavMeta({ features: { ads: { enabled: true, items: [{ link: '/x' }, { image: '/y.png' }] } } }, 'ads'),
    { text: '2 条' }
  )
  assert.deepEqual(featureNavMeta({ features: { pricing: { enabled: true } } }, 'pricing'), {
    text: '无套餐',
    warn: true
  })
})

ok('featureCountLabel：count 形态的主控件文案', () => {
  assert.equal(featureCountLabel({ features: { homeBlocks: [{ type: 'cta', title: 'a' }, { type: 'cta', title: 'b' }] } }, 'homeBlocks'), '2 个区块')
  assert.equal(featureCountLabel({ features: { homeBlocks: [] } }, 'homeBlocks'), '0 个区块')
  assert.equal(featureCountLabel({ features: { seo: { perPageMeta: true } } }, 'seo'), '1/2 项开启')
  assert.equal(featureCountLabel({}, 'seo'), '0/2 项开启')
  assert.equal(featureCountLabel({}, 'footer'), null)
})

// ---------- P0：键名单 / 目录完整性 ----------

ok('注册表：FEATURE_CONFIG_KEYS 覆盖全部功能，switch 功能必须允许 enabled', () => {
  assert.deepEqual([...FEATURE_IDS].sort(), Object.keys(FEATURE_CONFIG_KEYS).sort())
  for (const group of FEATURE_GROUPS) {
    for (const item of group.items) {
      assert.ok(FEATURE_CONFIG_KEYS[item.id], `${item.id} 缺少配置键名单`)
      assert.ok(['switch', 'count', 'none'].includes(item.master), `${item.id} 的 master 非法`)
      if (item.master === 'switch') {
        assert.ok(FEATURE_CONFIG_KEYS[item.id].includes('enabled'), `${item.id} 是 switch 却没有 enabled 键`)
      } else {
        assert.ok(!FEATURE_CONFIG_KEYS[item.id].includes('enabled'), `${item.id} 不是 switch 却声明了 enabled 键`)
      }
    }
  }
  // 嵌套条目键名单非空（防止手滑写成空数组让校验全放过）
  for (const [name, keys] of Object.entries(FEATURE_ITEM_KEYS)) {
    assert.ok(Array.isArray(keys) && keys.length > 0, `${name} 键名单为空`)
  }
})

ok('注册表：RUNTIME_SWITCH_PATHS 与 runtime 载体功能一一对应', () => {
  const runtimeIds = FEATURE_GROUPS.flatMap((g) => g.items)
    .filter((i) => i.carrier === 'runtime')
    .map((i) => i.id)
    .sort()
  assert.deepEqual(Object.keys(RUNTIME_SWITCH_PATHS).sort(), runtimeIds, '运行时开关路径必须覆盖且只覆盖 runtime 载体功能')
  // 路径必须是 `<id>.<键>` 形式，且键出现在该功能的配置键名单里（防止写成草稿字段）
  for (const [id, paths] of Object.entries(RUNTIME_SWITCH_PATHS)) {
    for (const p of paths) {
      assert.ok(p.startsWith(`${id}.`), `${id} 的开关路径 ${p} 前缀不对`)
      const key = p.slice(id.length + 1)
      assert.ok(FEATURE_CONFIG_KEYS[id as keyof typeof FEATURE_CONFIG_KEYS].includes(key), `${id} 的开关路径 ${p} 不是合法配置键`)
    }
  }
})

/**
 * UI 漏改回归锁：面板从「模板里的 v-show 分支」改成了 PANEL_COMPONENTS 映射。
 * `Record<FeatureId, Component>` 让漏接面板直接编译失败；这里再兜一层源码/文件校验，
 * 防止类型注解被退化、或面板文件被误删。
 */
ok('FeaturesView：面板走 Record<FeatureId, Component>，每个功能都有对应组件文件', () => {
  const view = fs.readFileSync(new URL('../src/client/src/views/FeaturesView.vue', import.meta.url), 'utf-8')
  assert.match(
    view,
    /Record<FeatureId, Component>/,
    '面板映射必须是 Record<FeatureId, Component>，否则新增功能漏接面板不会编译失败'
  )
  for (const item of FEATURE_GROUPS.flatMap((g) => g.items)) {
    assert.match(view, new RegExp(`\\b${item.id}:\\s*\\w+`), `${item.id} 缺少 PANEL_COMPONENTS 映射`)
    assert.match(
      view,
      new RegExp(`\\b${item.icon}:\\s*'`),
      `${item.id} 的图标 ${item.icon} 未在 ICONS 映射里登记`
    )
  }
  // 主控件必须走注册表，不能回到硬编码 id 列表（那是「加功能没开关」的根源）
  assert.ok(view.includes(`activeMeta.master === 'switch'`), '详情头主开关应读取 activeMeta.master')
  assert.ok(view.includes('featureCountLabel(studio.config, activeId)'), '计数 chip 应走 featureCountLabel')
  // 面板必须按需加载：静态 import 会把所有面板塞进同一个路由 chunk，功能越多首屏越慢
  assert.ok(view.includes('defineAsyncComponent'), '面板必须用 defineAsyncComponent 按需加载')
  assert.ok(view.includes('function asyncPanel('), '面板加载器应集中在一个 asyncPanel 工厂里')
  // 拆出去的面板组件必须真实存在，且统一从 lib/featureState 取「是否启用 / 载体是否可用」
  const panelDir = new URL('../src/client/src/components/features/', import.meta.url)
  const panels = {
    FooterPanel: 'FooterPanel.vue',
    AdsPanel: 'AdsPanel.vue',
    LlmsPanel: 'LlmsPanel.vue',
    SeoPanel: 'SeoPanel.vue',
    SitemapPanel: 'SitemapPanel.vue',
    RobotsPanel: 'RobotsPanel.vue'
  }
  for (const [name, file] of Object.entries(panels)) {
    assert.ok(
      view.includes(`() => import('../components/features/${file}')`),
      `FeaturesView 未异步引入 ${name}`
    )
    assert.ok(
      !view.includes(`import ${name} from`),
      `${name} 不能静态引入，否则会回到单个大 chunk`
    )
    const panelUrl = new URL(file, panelDir)
    assert.ok(fs.existsSync(panelUrl), `缺少面板文件 components/features/${file}`)
    const txt = fs.readFileSync(panelUrl, 'utf-8')
    assert.ok(
      txt.includes("from '../../composables/featureState'"),
      `${file} 应从 composables/featureState 取启用/可用判据，而不是自己读 enabled`
    )
  }
  // 首页区块 / 价格方案编辑器同样按需加载（它们依赖 vuedraggable 等重型模块）
  const editors = {
    HomeBlocksEditor: 'HomeBlocksEditor.vue',
    PricingEditor: 'PricingEditor.vue'
  }
  for (const [name, file] of Object.entries(editors)) {
    assert.ok(
      view.includes(`() => import('../components/${file}')`),
      `FeaturesView 未异步引入 ${name}`
    )
    assert.ok(
      !view.includes(`import ${name} from`),
      `${name} 不能静态引入，否则会回到单个大 chunk`
    )
  }
})

console.log(`features.test: ${passed} passed`)
