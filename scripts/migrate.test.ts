/**
 * 迁移相关单元测试：合并入口规划（attachPlan）+ 栏目播种（migrateColumns）
 * + features 合并（migrate）+ 注入识别（inject）+ 遮蔽键检测（adopt）。
 * 这些是 P0-1（接管后 studio.config.json 没人读、字段凭空失效）和
 * P1-4（迁移完成后黄色警告条误报）的回归防线。跑法：npm test
 */
import assert from 'node:assert/strict'
import { mergeFeaturePatch } from '../src/server/migrate.js'
import { applyColumnsSeed, seedColumns } from '../src/server/migrateColumns.js'
import { planAttach } from '../src/server/attachPlan.js'
import { hasStudioConfigEntry } from '../src/server/inject.js'
import { detectShadowedConfigKeys } from '../src/server/adopt.js'
import { STUDIO_MANAGED_KEYS } from '../src/server/studioConfig.js'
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

const SRC = 'export default defineConfig({\n  title: "x",\n  sitemap: { hostname: "https://a.b" }\n})\n'
const INJECTABLE = 'export default defineConfig({\n  sitemap: { hostname: "https://a.b" }\n})\n'
const NOT_INJECTABLE = 'export default makeConfig()\n'

console.log('[migrate] planAttach：合并入口规划')

ok('已托管 → 直接用剥离结果，不再改动源码', () => {
  const p = planAttach({ source: SRC, canManage: true, alreadyManaged: true, alreadyInjected: false, enableManaged: true })
  assert.equal(p.mode, 'managed')
  assert.equal(p.content, SRC)
  assert.equal(p.error, undefined)
})

ok('勾选托管且可托管 → managed', () => {
  const p = planAttach({ source: SRC, canManage: true, alreadyManaged: false, alreadyInjected: false, enableManaged: true })
  assert.equal(p.mode, 'managed')
  assert.equal(p.content, SRC)
})

ok('取消勾选托管 → 降级注入，绝不留下无入口的坏状态', () => {
  const p = planAttach({ source: INJECTABLE, canManage: true, alreadyManaged: false, alreadyInjected: false, enableManaged: false })
  assert.equal(p.mode, 'inject')
  assert.equal(p.error, undefined)
  assert.ok(p.content.includes("import studioConfig from './studio.config.json'"))
  assert.ok(p.content.includes('...studioConfig,'))
  // 注入只加合并入口，不会把已经剥离掉的键带回来
  assert.ok(!/\btitle\s*:/.test(p.content))
  assert.ok(p.content.includes('sitemap:'))
})

ok('config 目录不可用（canManage=false）→ 同样降级注入', () => {
  const p = planAttach({ source: SRC, canManage: false, alreadyManaged: false, alreadyInjected: false, enableManaged: true })
  assert.equal(p.mode, 'inject')
  assert.equal(p.error, undefined)
})

ok('已注入 → 沿用既有入口', () => {
  const p = planAttach({ source: SRC, canManage: false, alreadyManaged: false, alreadyInjected: true, enableManaged: false })
  assert.equal(p.mode, 'injected')
  assert.equal(p.content, SRC)
})

ok('既不能托管也注不进去 → 报错且源码原样返回（调用方据此拒绝写入）', () => {
  const p = planAttach({ source: NOT_INJECTABLE, canManage: false, alreadyManaged: false, alreadyInjected: false, enableManaged: false })
  assert.ok(p.error, '应当给出不可注入的原因')
  assert.equal(p.content, NOT_INJECTABLE)
})

console.log('[adopt] detectShadowedConfigKeys：分词器遮蔽键检测')

ok('标准配置检出真实遮蔽键', () => {
  const r = detectShadowedConfigKeys(SRC, STUDIO_MANAGED_KEYS)
  assert.equal(r.parsed, true)
  assert.deepEqual(r.keys, ['title'])
})

ok('类型标注里的同名字段不再误报', () => {
  const src = [
    'const toLines = (pages: { title: string; description: string; url: string }[]) =>',
    '  pages.map((p) => `${p.title}`)',
    'export default defineConfig({',
    '  sitemap: { hostname: "https://a.b" }',
    '})',
    ''
  ].join('\n')
  const r = detectShadowedConfigKeys(src, STUDIO_MANAGED_KEYS)
  assert.equal(r.parsed, true)
  assert.deepEqual(r.keys, [])
})

ok('注释里的 key: 不再误报', () => {
  const src = 'export default defineConfig({\n  // titleTemplate: 旧写法已废弃\n  sitemap: { hostname: "https://a.b" }\n})\n'
  const r = detectShadowedConfigKeys(src, STUDIO_MANAGED_KEYS)
  assert.equal(r.parsed, true)
  assert.deepEqual(r.keys, [])
})

ok('正则字面量里的 key: 不再误报', () => {
  const src = 'const re = /^description:\\s*/m\nexport default defineConfig({\n  lang: "zh-CN"\n})\n'
  const r = detectShadowedConfigKeys(src, STUDIO_MANAGED_KEYS)
  assert.equal(r.parsed, true)
  assert.deepEqual(r.keys, ['lang'])
})

ok('动态值也算遮蔽键（接管后会失效）', () => {
  const src = 'export default defineConfig({\n  title: SITE_NAME + " - 官网",\n  lang: "zh-CN"\n})\n'
  const r = detectShadowedConfigKeys(src, STUDIO_MANAGED_KEYS)
  assert.equal(r.parsed, true)
  assert.deepEqual(r.keys.sort(), ['lang', 'title'])
})

ok('括号不闭合时如实报告 parsed=false（让调用方回退正则）', () => {
  const r = detectShadowedConfigKeys('export default defineConfig({ title: "x"', STUDIO_MANAGED_KEYS)
  assert.equal(r.parsed, false)
  assert.deepEqual(r.keys, [])
})

ok('定位不到配置对象时报告 parsed=false', () => {
  const r = detectShadowedConfigKeys('export default makeConfig()\n', STUDIO_MANAGED_KEYS)
  assert.equal(r.parsed, false)
})

console.log('[migrate] seedColumns：栏目中文名播种（顶层 + 嵌套）')

/** 只需要 themeConfig 的最小构造 */
const scfg = (themeConfig: unknown): StudioConfig => ({ themeConfig } as StudioConfig)

ok('顶层栏目从 nav 取名', () => {
  const c = seedColumns(
    scfg({
      nav: [
        { text: '技术分享', link: '/tech' },
        { text: '解决方案', link: '/solutions/' }
      ],
      sidebar: {
        '/tech/': [{ text: 'x', items: [{ text: 'a', link: '/tech/guide/a' }] }],
        '/solutions/': [{ text: '首页', link: '/solutions/index' }]
      }
    })
  )
  assert.equal(c.tech?.label, '技术分享')
  assert.equal(c.solutions?.label, '解决方案')
})

ok('nav 缺失时退回首个分组文案（原有行为）', () => {
  const c = seedColumns(
    scfg({ sidebar: { '/tools/': [{ text: '常用工具', items: [{ text: 'a', link: '/tools/a' }] }] } })
  )
  assert.equal(c.tools?.label, '常用工具')
})

ok('嵌套栏目按分组的目录标识播种（tech/guide → 规范与指南）', () => {
  const c = seedColumns(
    scfg({
      nav: [{ text: '技术分享', link: '/tech' }],
      sidebar: {
        '/tech/': [
          { text: '规范与指南', items: [{ text: 'a', link: '/tech/guide/a' }, { text: 'b', link: '/tech/guide/b' }] },
          { text: '开发实践', items: [{ text: 'c', link: '/tech/dev/c' }] },
          { text: '产品使用指南', items: [{ text: 'd', link: '/tech/product/d' }] }
        ]
      }
    })
  )
  assert.equal(c.tech?.label, '技术分享')
  assert.equal(c['tech/guide']?.label, '规范与指南')
  assert.equal(c['tech/dev']?.label, '开发实践')
  assert.equal(c['tech/product']?.label, '产品使用指南')
})

ok('顶层已播的键不被分组文案覆盖（栏目名 ≠ 子栏目名）', () => {
  const c = seedColumns(
    scfg({
      nav: [{ text: '技术分享', link: '/tech' }],
      sidebar: {
        '/tech/': [
          // 目录就是栏目根的分组：groupDirKey = /tech，不得改写 nav 推导出的栏目名
          { text: '概述', items: [{ text: 'intro', link: '/tech/intro' }] },
          { text: '规范与指南', items: [{ text: 'a', link: '/tech/guide/a' }] }
        ]
      }
    })
  )
  assert.equal(c.tech?.label, '技术分享')
  assert.equal(c['tech/guide']?.label, '规范与指南')
})

ok('跨目录分组（公共前缀为空）不播种', () => {
  const c = seedColumns(
    scfg({
      nav: [{ text: '首页', link: '/' }],
      sidebar: { '/': [{ text: '公司信息', items: [{ text: '关于', link: '/about' }, { text: '联系', link: '/contact' }] }] }
    })
  )
  assert.deepEqual(c, {})
})

ok('嵌套 nav 文案优先于分组文案', () => {
  const c = seedColumns(
    scfg({
      nav: [{ text: '技术分享', link: '/tech', items: [{ text: '规范与指南（导航）', link: '/tech/guide' }] }],
      sidebar: { '/tech/': [{ text: '规范与指南', items: [{ text: 'a', link: '/tech/guide/a' }] }] }
    })
  )
  assert.equal(c['tech/guide']?.label, '规范与指南（导航）')
})

ok('组中组也会被遍历到（同一目录先遇到的分组胜出）', () => {
  const c = seedColumns(
    scfg({ sidebar: { '/tech/': [{ text: '外层', items: [{ text: '内层', items: [{ text: 'a', link: '/tech/guide/a' }] }] }] } })
  )
  assert.equal(c['tech/guide']?.label, '外层')
})

ok('sidebar 为数组 / 缺 themeConfig 时安全返回空对象', () => {
  assert.deepEqual(seedColumns(scfg([])), {})
  assert.deepEqual(seedColumns({} as StudioConfig), {})
})

console.log('[migrate] applyColumnsSeed：播种与 themeConfig 勾选解耦')

/** 求值快照里永远有 nav/sidebar，与 themeConfig 是否被勾选接管无关 */
const SNAPSHOT_THEME = {
  nav: [{ text: '技术分享', link: '/tech' }],
  sidebar: {
    '/tech/': [
      { text: '规范与指南', items: [{ text: 'a', link: '/tech/guide/a' }] },
      { text: '开发实践', items: [{ text: 'b', link: '/tech/dev/b' }] }
    ]
  }
}

ok('themeConfig 未勾选接管（proposed 没有 sidebar）时仍从快照播种', () => {
  const proposed = {} as StudioConfig
  const seed = applyColumnsSeed(proposed, { themeConfig: SNAPSHOT_THEME })
  assert.equal(seed.tech?.label, '技术分享')
  assert.equal(seed['tech/guide']?.label, '规范与指南')
  assert.equal(seed['tech/dev']?.label, '开发实践')
  // 同步写进 proposed，diff 弹窗里可见、随 apply 落盘
  assert.equal(proposed.columns?.['tech/guide']?.label, '规范与指南')
})

ok('快照没有 themeConfig 时退回磁盘 proposed 的侧边栏', () => {
  const proposed = {
    themeConfig: { sidebar: { '/tools/': [{ text: '常用工具', items: [{ text: 'a', link: '/tools/a' }] }] } }
  } as unknown as StudioConfig
  const seed = applyColumnsSeed(proposed, {})
  assert.equal(seed.tools?.label, '常用工具')
})

ok('proposed 已有的栏目条目不被播种覆盖（只播不改）', () => {
  const proposed = { columns: { tech: { label: '我的技术栏目' } } } as StudioConfig
  const seed = applyColumnsSeed(proposed, { themeConfig: SNAPSHOT_THEME })
  assert.equal(seed.tech?.label, '技术分享') // 播种源仍是快照文案
  assert.equal(proposed.columns?.tech?.label, '我的技术栏目') // 磁盘已有值优先
})

ok('两边都没有 themeConfig → 空结果且不建 columns 字段', () => {
  const proposed = {} as StudioConfig
  const seed = applyColumnsSeed(proposed, {})
  assert.deepEqual(seed, {})
  assert.equal(proposed.columns, undefined)
})

console.log('[migrate] mergeFeaturePatch：勾增强功能不抹掉其它 features')
ok('浅合并保留页脚/区块/价格/广告，只覆盖补丁里的三键', () => {
  const base = {
    footer: { enabled: true, copyright: '© x' },
    ads: { enabled: true, items: [{ image: '/a.png' }] },
    llms: { enabled: true, intro: 'old' }
  } as unknown as StudioConfig['features']
  const patch = { llms: { enabled: false } } as unknown as StudioConfig['features']
  const merged = mergeFeaturePatch(base, patch)!
  assert.equal(merged.footer?.copyright, '© x')
  assert.equal(merged.ads?.items?.[0]?.image, '/a.png')
  assert.equal(merged.llms?.enabled, false)
})

console.log('[inject] hasStudioConfigEntry：只认真实的 import + 展开')
ok('完整合并入口判为已接入', () => {
  const src = [
    "import studioConfig from './studio.config.json'",
    'export default defineConfig({',
    '  ...studioConfig,',
    "  title: 'x'",
    '})'
  ].join('\n')
  assert.equal(hasStudioConfigEntry(src), true)
})

ok('注释里提到 studio.config.json 不算已接入（P0：否则会跳过建立入口）', () => {
  const src = [
    '// 注意：这里以前试过 studio.config.json，但已移除',
    'export default defineConfig({ title: "x" })'
  ].join('\n')
  assert.equal(hasStudioConfigEntry(src), false)
})

ok('只 import 未展开不算生效', () => {
  const src = "import studioConfig from './studio.config.json'\nexport default { title: 'x' }\n"
  assert.equal(hasStudioConfigEntry(src), false)
})

ok('手写别名 import + 展开同样识别', () => {
  const src = "import cfg from './studio.config.json'\nexport default { ...cfg, title: 'x' }\n"
  assert.equal(hasStudioConfigEntry(src), true)
})

ok('import 行尾带注释 / JSON 断言时不重复注入', () => {
  const src = [
    "import studioConfig from './studio.config.json' // 已接入",
    'export default defineConfig({',
    '  ...studioConfig,',
    "  title: 'x'",
    '})'
  ].join('\n')
  assert.equal(hasStudioConfigEntry(src), true)
})

console.log(`[migrate] ${passed} 项通过`)
