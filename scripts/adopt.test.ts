/**
 * adopt.ts 单元测试：配置源码的顶层字面量键删除（P1「交给 Studio 管理」的核心）。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import ts from 'typescript'
import {
  stripShadowedKeys,
  isJsonSafe,
  ADOPTABLE_KEYS,
  adoptableShadowed,
  planShadowAdopt
} from '../src/server/adopt.js'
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

/** 用 TypeScript 解析器验证结果仍是合法语法（比手工数括号可靠） */
function assertParses(code: string): void {
  const sf = ts.createSourceFile('config.mts', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const diags = (sf as unknown as { parseDiagnostics?: Array<{ messageText: unknown }> }).parseDiagnostics ?? []
  assert.equal(diags.length, 0, `结果不是合法语法，共 ${diags.length} 个解析错误:\n${code}`)
}

function removed(source: string, keys: string[]): { next: string; removed: string[] } {
  const r = stripShadowedKeys(source, keys)
  assertParses(r.next)
  return r
}

console.log('[adopt] stripShadowedKeys')

ok('标准多行配置：删除 title / description / themeConfig', () => {
  const src = [
    "import { defineConfig } from 'vitepress'",
    'export default defineConfig({',
    '  title: "My Site",',
    "  description: 'A VitePress Site',",
    '  themeConfig: {',
    '    nav: [{ text: "Home", link: "/" }],',
    '    sidebar: []',
    '  }',
    '})'
  ].join('\n')
  const r = removed(src, ['title', 'description', 'themeConfig'])
  assert.deepEqual([...r.removed].sort(), ['description', 'themeConfig', 'title'])
  assert.ok(!r.next.includes('My Site'), 'title 的值应被删除')
  assert.ok(!r.next.includes('A VitePress Site'), 'description 的值应被删除')
  assert.ok(!r.next.includes('nav:'), 'themeConfig 的内容应整体删除')
  assert.ok(r.next.includes("import { defineConfig } from 'vitepress'"), 'import 必须保留')
  assert.ok(r.next.includes('export default defineConfig({'), 'export 必须保留')
})

ok('删除中间属性时不留下空行', () => {
  const src = ['export default defineConfig({', '  title: "A",', '  lang: "zh-CN",', '  base: "/x/"', '})'].join('\n')
  const r = removed(src, ['lang'])
  assert.deepEqual(r.removed, ['lang'])
  assert.ok(r.next.includes('title: "A",'))
  assert.ok(r.next.includes('base: "/x/"'))
  assert.ok(!/\n\n/.test(r.next), `不应留下空行:\n${r.next}`)
})

ok('删除首个属性后结构仍闭合', () => {
  const src = ['export default defineConfig({', '  title: "A",', '  description: "B"', '})'].join('\n')
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, ['title'])
  assert.ok(r.next.includes('description: "B"'))
  assert.ok(!r.next.includes('"A"'))
})

ok('删除末尾属性（无尾逗号）', () => {
  const src = ['export default defineConfig({', '  title: "A",', '  lang: "zh-CN"', '})'].join('\n')
  const r = removed(src, ['lang'])
  assert.deepEqual(r.removed, ['lang'])
  assert.ok(r.next.includes('title: "A",'))
  assert.ok(!r.next.includes('zh-CN'))
})

ok('单行配置也能正确裁剪', () => {
  const src = 'export default defineConfig({ title: "A", lang: "zh-CN" })'
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, ['title'])
  assert.ok(!r.next.includes('"A"'))
  assert.ok(r.next.includes('lang: "zh-CN"'))
})

ok('注入态配置（...studioConfig 在前）', () => {
  const src = [
    "import studioConfig from './studio.config.json'",
    'export default defineConfig({',
    '  ...studioConfig,',
    '  title: "Old Title"',
    '})'
  ].join('\n')
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, ['title'])
  assert.ok(r.next.includes('...studioConfig'))
  assert.ok(!r.next.includes('Old Title'))
})

ok('箭头函数形式 defineConfig(() => ({...}))', () => {
  const src = ['export default defineConfig(() => ({', '  title: "A",', '  description: "B"', '}))'].join('\n')
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, ['title'])
  assert.ok(r.next.includes('description: "B"'))
})

ok('裸对象形式 export default {...}', () => {
  const src = ['export default {', '  title: "A",', '  base: "/docs/"', '}'].join('\n')
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, ['title'])
  assert.ok(r.next.includes('base: "/docs/"'))
})

ok('CommonJS 形式 module.exports = {...}', () => {
  const src = ['module.exports = {', '  title: "A",', '  base: "/docs/"', '}'].join('\n')
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, ['title'])
  assert.ok(r.next.includes('base: "/docs/"'))
})

ok('只删顶层，绝不动嵌套同名键', () => {
  const src = [
    'export default defineConfig({',
    '  themeConfig: {',
    '    title: "嵌套里的 title 不该被动",',
    '    nav: []',
    '  }',
    '})'
  ].join('\n')
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, [], '嵌套属性不应被识别为顶层属性')
  assert.equal(r.next, src, '源码应原样返回')
})

ok('值里的字符串 / 模板 / 注释含逗号不会误判边界', () => {
  const src = [
    'export default defineConfig({',
    '  title: "a, b, c",',
    '  description: `多行',
    '逗号, 括号 { } 都在里面`,',
    '  lang: "zh-CN"',
    '})'
  ].join('\n')
  const r = removed(src, ['title', 'description'])
  assert.deepEqual([...r.removed].sort(), ['description', 'title'])
  assert.ok(r.next.includes('lang: "zh-CN"'))
})

ok('三元表达式值不会被当成新属性提前截断', () => {
  const src = ['export default defineConfig({', '  title: cond ? "Yes" : "No",', '  lang: "zh-CN"', '})'].join('\n')
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, ['title'])
  assert.ok(r.next.includes('lang: "zh-CN"'))
})

ok('文件里有同名辅助对象时优先取 export default 的对象', () => {
  const src = [
    'const helpers = { base: "/should-not-touch/" }',
    'export default defineConfig({',
    '  base: "/real/"',
    '})'
  ].join('\n')
  const r = removed(src, ['base'])
  assert.deepEqual(r.removed, ['base'])
  assert.ok(!r.next.includes('/real/'), 'export default 里的 base 应被删除')
  assert.ok(r.next.includes('/should-not-touch/'), '辅助对象里的 base 必须保留')
})

ok('同深度的两个对象：只删 export default 那个', () => {
  const src = [
    'const helpers = { base: "/should-not-touch/" }',
    'export default {',
    '  base: "/real/"',
    '}'
  ].join('\n')
  const r = removed(src, ['base'])
  assert.deepEqual(r.removed, ['base'])
  assert.ok(!r.next.includes('/real/'), 'export default 对象里的 base 应被删除')
  assert.ok(r.next.includes('/should-not-touch/'), 'helpers 对象里的 base 必须保留')
})

ok('先声明后导出（const config = {...}; export default config）', () => {
  const src = [
    'const helpers = { base: "/should-not-touch/" }',
    'const config = {',
    '  base: "/real/",',
    '  lang: "zh-CN"',
    '}',
    'export default config'
  ].join('\n')
  const r = removed(src, ['base'])
  assert.deepEqual(r.removed, ['base'])
  assert.ok(!r.next.includes('/real/'), 'config 对象里的 base 应被删除')
  assert.ok(r.next.includes('/should-not-touch/'), 'helpers 对象里的 base 必须保留')
  assert.ok(r.next.includes('lang: "zh-CN"'))
})

ok('属性前有行注释：保留换行，否则 }) 会被整段注释掉', () => {
  const src = [
    'export default defineConfig({',
    '  ...studioConfig,',
    '  // 下面是会被接管的字段',
    '  title: "A",',
    '  description: "B",',
    '  base: "/x/"',
    '})'
  ].join('\n')
  const r = removed(src, ['title', 'description', 'base'])
  assert.deepEqual([...r.removed].sort(), ['base', 'description', 'title'])
  assert.ok(r.next.includes('// 下面是会被接管的字段\n})'), `注释行必须独占一行:\n${r.next}`)
  assert.ok(!r.next.includes('"A"') && !r.next.includes('"/x/"'))
})

ok('属性之后的独立注释不被顺手删掉', () => {
  const src = ['export default defineConfig({', '  title: "A"', '  // 这条注释要留着', '})'].join('\n')
  const r = removed(src, ['title'])
  assert.deepEqual(r.removed, ['title'])
  assert.ok(r.next.includes('// 这条注释要留着'), `注释被删了:\n${r.next}`)
})

ok('识别不到的写法原样返回并报告未删除', () => {
  const src = ['export default defineConfig(() => {', '  const cfg = { title: "A" }', '  return cfg', '})'].join('\n')
  const r = stripShadowedKeys(src, ['title'])
  assert.equal(r.next, src)
  assert.deepEqual(r.removed, [])
})

ok('源码括号不闭合时直接拒绝改写', () => {
  assert.throws(() => stripShadowedKeys('export default { title: "A"', ['title']), /未闭合/)
})

ok('空 keys / 空源码安全返回', () => {
  assert.deepEqual(stripShadowedKeys('export default {}', []), { next: 'export default {}', removed: [] })
  assert.deepEqual(stripShadowedKeys('', ['title']), { next: '', removed: [] })
})

console.log('[adopt] isJsonSafe / ADOPTABLE_KEYS')

ok('可序列化的值判定为安全', () => {
  assert.ok(isJsonSafe('a'))
  assert.ok(isJsonSafe(1))
  assert.ok(isJsonSafe(true))
  assert.ok(isJsonSafe(null))
  assert.ok(isJsonSafe({ a: [1, 'b', { c: null }] }))
})

ok('函数 / undefined / 混入函数的对象判定为不安全', () => {
  assert.ok(!isJsonSafe(() => 1))
  assert.ok(!isJsonSafe(undefined))
  assert.ok(!isJsonSafe({ editLink: { pattern: () => '' } }))
  assert.ok(!isJsonSafe([() => 1]))
})

ok('可接管键不含 locales（Studio 暂不管理）', () => {
  assert.ok(!ADOPTABLE_KEYS.includes('locales'))
  assert.ok(ADOPTABLE_KEYS.includes('title'))
  assert.ok(ADOPTABLE_KEYS.includes('themeConfig'))
  assert.deepEqual(adoptableShadowed(['title', 'locales', 'nav']), ['title'])
})

console.log('[adopt] planShadowAdopt（合并语义：站点当前生效值优先）')

/** 最小可用的 StudioConfig 形状（字段全可选） */
const cfg = (o: Record<string, unknown>): StudioConfig => o as StudioConfig

ok('Studio 侧没有该键：直接采用生效值', () => {
  const p = planShadowAdopt(cfg({}), { title: 'My Site' }, ['title'])
  assert.equal((p.proposed as Record<string, unknown>).title, 'My Site')
  assert.deepEqual(p.adopted, ['title'])
  assert.deepEqual(p.valueChanges, [], '没有旧值冲突')
})

ok('Studio 侧已有不同值：采用生效值，不采用 Studio 旧值', () => {
  // 这是本次修复的核心——旧实现保留 Studio 的 'FROM_STUDIO'，会静默改掉站点表现
  const p = planShadowAdopt(cfg({ title: 'FROM_STUDIO' }), { title: 'FROM_USER' }, ['title'])
  assert.equal((p.proposed as Record<string, unknown>).title, 'FROM_USER', '必须是 config.mts 里生效的那个值')
  assert.deepEqual(p.adopted, ['title'])
  assert.equal(p.valueChanges.length, 1)
  assert.deepEqual(p.valueChanges[0], { key: 'title', live: 'FROM_USER', studio: 'FROM_STUDIO' })
})

ok('Studio 侧值与生效值相同：无 valueChanges', () => {
  const p = planShadowAdopt(cfg({ title: 'Same' }), { title: 'Same' }, ['title'])
  assert.equal((p.proposed as Record<string, unknown>).title, 'Same')
  assert.deepEqual(p.valueChanges, [])
  assert.deepEqual(p.adopted, ['title'])
})

ok('多个键一起接管，逐个以生效值覆盖', () => {
  const disk = cfg({ title: 'STUDIO_T', lang: 'en' })
  const p = planShadowAdopt(disk, { title: 'LIVE_T', description: 'LIVE_D', lang: 'zh-CN' }, [
    'title',
    'description',
    'lang'
  ])
  const rec = p.proposed as Record<string, unknown>
  assert.equal(rec.title, 'LIVE_T')
  assert.equal(rec.description, 'LIVE_D')
  assert.equal(rec.lang, 'zh-CN')
  assert.deepEqual([...p.adopted].sort(), ['description', 'lang', 'title'])
  // title / lang 有旧值冲突，description 是新增
  assert.deepEqual(p.valueChanges.map((c) => c.key).sort(), ['lang', 'title'])
})

ok('嵌套对象的差异也报进 valueChanges（整个 themeConfig 被生效值替换）', () => {
  const disk = cfg({ themeConfig: { nav: [{ text: 'Studio', link: '/' }] } })
  const live = { themeConfig: { nav: [{ text: 'Live', link: '/live/' }] } }
  const p = planShadowAdopt(disk, live, ['themeConfig'])
  assert.deepEqual((p.proposed as Record<string, unknown>).themeConfig, live.themeConfig)
  assert.equal(p.valueChanges.length, 1)
  assert.equal(p.valueChanges[0].key, 'themeConfig')
})

ok('空 removed 原样返回，不产生任何变化', () => {
  const disk = cfg({ title: 'Keep' })
  const p = planShadowAdopt(disk, { title: 'Ignored' }, [])
  assert.deepEqual(p.proposed, disk)
  assert.deepEqual(p.adopted, [])
  assert.deepEqual(p.valueChanges, [])
})

ok('不修改入参 diskConfig（浅拷贝隔离）', () => {
  const disk = cfg({ title: 'Original' })
  planShadowAdopt(disk, { title: 'Live' }, ['title'])
  assert.equal((disk as Record<string, unknown>).title, 'Original', '入参不能被就地改写')
})

ok('与迁移向导语义一致：最终值 = config.mts 的值', () => {
  // migrate.ts 走的是 record[k] = cfg[k]，两条路径必须给出同一个结果
  const disk = cfg({ title: 'STUDIO' })
  const values = { title: 'USER' }
  const shadow = (planShadowAdopt(disk, values, ['title']).proposed as Record<string, unknown>).title
  const migrate = { ...disk } as Record<string, unknown>
  for (const k of Object.keys(values)) migrate[k] = values[k]
  assert.equal(shadow, migrate.title)
  assert.equal(shadow, 'USER')
})

console.log(`\n[adopt] ${passed} 项通过`)
