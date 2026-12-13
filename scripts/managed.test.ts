/**
 * 托管包装文件生成（managed.ts）：
 * 运行时是用户站点真正跑的东西，标记与派生标签都要跟源码对得上。
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildWrapperContent,
  enableManaged,
  FEATURES_RUNTIME_MARKER,
  wrapperNeedsRefresh,
  WRAPPER_MARKER
} from '../src/server/managed.js'
import { DEFAULT_ROBOTS_CONTENT, resolveFeatureState, RUNTIME_SWITCH_PATHS } from '../src/shared/features.js'
import type { StudioConfig } from '../src/shared/types'
import { OFFICIAL_BRAND, THEME_PRESETS, resolvedBrand } from '../src/shared/themePresets'

let failed = 0
function ok(label: string, fn: () => void): void {
  try {
    fn()
    console.log(`  ok   ${label}`)
  } catch (e) {
    failed++
    console.log(`  FAIL ${label}\n       ${(e as Error).message}`)
  }
}

console.log('1) 包装文件标记')
const wrapper = buildWrapperContent('config.mts')
ok('首行是托管标记', () => assert.ok(wrapper.startsWith(`// ⚠️ ${WRAPPER_MARKER}`)))
ok('运行时标记 = 当前版本', () => assert.ok(wrapper.includes(`// ---- ${FEATURES_RUNTIME_MARKER} ----`)))

console.log('2) 站点级派生标签（与官方 head 对齐）')
ok('og:type / og:site_name / og:locale', () => {
  assert.ok(wrapper.includes("out.push(['meta', { property: 'og:type', content: 'website' }])"))
  assert.ok(wrapper.includes("out.push(['meta', { property: 'og:site_name', content: title }])"))
  assert.ok(wrapper.includes("out.push(['meta', { property: 'og:locale', content: locale }])"))
})
ok('theme-color 按明暗两条输出（media 配对）', () => {
  assert.ok(wrapper.includes("name: 'theme-color', content: brand.light, media: '(prefers-color-scheme: light)'"))
  assert.ok(wrapper.includes("name: 'theme-color', content: brand.dark, media: '(prefers-color-scheme: dark)'"))
})
ok('llms.txt 发现链接走 __featureOn（不再自读 enabled）', () => {
  assert.ok(wrapper.includes("if (__featureOn(f, 'llms'))"))
  assert.ok(wrapper.includes("rel: 'describedby'"))
})
ok('取色表与 themePresets 同源（含预设与官方默认）', () => {
  assert.ok(wrapper.includes(OFFICIAL_BRAND.light))
  for (const p of THEME_PRESETS) {
    if (p.brand) assert.ok(wrapper.includes(p.brand.light), `缺预设 ${p.id} 主色`)
  }
  assert.ok(resolvedBrand({ preset: 'forest' }).light === THEME_PRESETS.find((p) => p.id === 'forest')!.brand!.light)
})

console.log('2.5) robots.txt 生成器')
ok('运行时包含 robots 写入函数与默认模板（与 shared 同源）', () => {
  assert.ok(wrapper.includes('function __writeRobots'))
  assert.ok(wrapper.includes(JSON.stringify(DEFAULT_ROBOTS_CONTENT)))
})
ok('开关打开即覆盖：不再因 public/robots.txt 占位而让位', () => {
  assert.ok(
    !wrapper.includes('if (existsSync(target)) return'),
    '运行时不应再按产物存在性让位（打开开关 = 用 Studio 规则覆盖）'
  )
})
ok('llms 与 robots 共用 buildEnd，Studio 先写、用户钩子后跑', () => {
  const buildEnd = wrapper.slice(wrapper.indexOf('var robotsOn'), wrapper.indexOf('return out', wrapper.indexOf('var robotsOn')))
  assert.ok(buildEnd.includes('__writeLlms'))
  assert.ok(buildEnd.includes('__writeRobots'))
  assert.ok(buildEnd.indexOf('__writeRobots') < buildEnd.indexOf('await bfn(ctx)'))
})

console.log('2.6) 开关判据单一来源（与前端 resolveFeatureState 同义）')
ok('运行时内联 RUNTIME_SWITCH_PATHS（与 shared 同源，且在函数内求值）', () => {
  const fn = wrapper.slice(wrapper.indexOf('function __featureOn'), wrapper.indexOf('function __seoSwitch'))
  assert.ok(fn.includes(`var switches = ${JSON.stringify(RUNTIME_SWITCH_PATHS)}`), '开关表应由 shared 内联进 __featureOn')
  // 回归锁：包装在 export default 处就执行 __studioFeatures，模块级 var 此刻还没初始化。
  // 表一旦被提出函数（写成 var __FEATURE_SWITCHES = …），真实构建会报 undefined.llms。
  assert.ok(!wrapper.includes('var __FEATURE_SWITCHES ='), '开关表不能放模块级 var（初始化顺序早于 export default 执行）')
})
ok('__featureOn 由路径表驱动，构建期不再自读 features.xxx.enabled', () => {
  assert.ok(wrapper.includes('function __featureOn(f, id)'))
  for (const raw of ['f.llms && f.llms.enabled', 'f.sitemap && f.sitemap.enabled', 'f.robots && f.robots.enabled']) {
    assert.ok(!wrapper.includes(raw), `运行时不应再自读 ${raw}`)
  }
  assert.ok(wrapper.includes("__featureOn(f, 'sitemap')"))
  assert.ok(wrapper.includes("__featureOn(f, 'robots')"))
})
ok('seo 两个子开关各自判断（任一打开只代表「已启用」，不能互相顶替）', () => {
  assert.ok(wrapper.includes("__seoSwitch(f, 'autoDescription')"))
  assert.ok(wrapper.includes("__seoSwitch(f, 'perPageMeta')"))
})
ok('路径表的字段与 front-end 判据逐条一致（防止表里写错键）', () => {
  const expected = {
    llms: ['llms.enabled'],
    seo: ['seo.perPageMeta', 'seo.autoDescription'],
    sitemap: ['sitemap.enabled'],
    robots: ['robots.enabled']
  } as const
  for (const [id, paths] of Object.entries(expected)) {
    assert.deepEqual([...RUNTIME_SWITCH_PATHS[id as keyof typeof expected]], [...paths], `${id} 的开关路径与判据不一致`)
  }
})
ok('旧版本包装（v5）会被判定为需要刷新，刷新后落在当前版本', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-managed-'))
  try {
    const cfgDir = path.join(dir, 'config')
    fs.mkdirSync(cfgDir)
    const file = path.join(cfgDir, 'index.mts')
    fs.writeFileSync(file, `// ⚠️ ${WRAPPER_MARKER}\n// ---- Studio features runtime v5 ----\n`)
    assert.equal(wrapperNeedsRefresh(dir), true, 'v5 包装应触发自动刷新')
    enableManaged(dir, null)
    const refreshed = fs.readFileSync(file, 'utf-8')
    assert.ok(refreshed.includes(`// ---- ${FEATURES_RUNTIME_MARKER} ----`), '刷新后应写入当前版本标记')
    assert.ok(refreshed.includes('function __featureOn(f, id)'), '刷新后应带上统一判据')
    assert.equal(wrapperNeedsRefresh(dir), false, '刷新后不应反复刷新')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

ok('生成的 __featureOn 与 resolveFeatureState().on 结论一致（穷举开关字段）', () => {
  // 直接从生成结果里取出运行时判据，避免测试里再抄一份逻辑
  const start = wrapper.indexOf('function __featureOn')
  const end = wrapper.indexOf('function __srcDirOf')
  assert.ok(start > 0 && end > start, '生成的运行时缺少开关判据段')
  const factory = new Function(`${wrapper.slice(start, end)}; return { __featureOn: __featureOn, __seoSwitch: __seoSwitch }`)
  const rt = factory() as {
    __featureOn: (f: unknown, id: string) => boolean
    __seoSwitch: (f: unknown, key: string) => boolean
  }
  const ids = Object.keys(RUNTIME_SWITCH_PATHS) as Array<keyof typeof RUNTIME_SWITCH_PATHS>
  // 全关：两边都必须 false
  for (const id of ids) {
    const cfg = { features: { [id]: {} } } as unknown as StudioConfig
    assert.equal(rt.__featureOn(cfg.features, id), false, `${id} 全关时应为 false`)
    assert.equal(resolveFeatureState(cfg, id).on, false, `${id} 全关时 resolveFeatureState 应为 false`)
  }
  // 逐个打开路径上的字段：两边必须同为 true
  for (const id of ids) {
    for (const p of RUNTIME_SWITCH_PATHS[id]) {
      const key = p.slice(id.length + 1)
      const cfg = { features: { [id]: { [key]: true } } } as unknown as StudioConfig
      assert.equal(rt.__featureOn(cfg.features, id), true, `${p}=true 时运行时应为 true`)
      assert.equal(resolveFeatureState(cfg, id).on, true, `${p}=true 时 resolveFeatureState 应为 true`)
    }
  }
  // 非布尔真值不算开启（与 resolveFeatureState 的 === true 一致）
  for (const id of ids) {
    const cfg = { features: { [id]: { [RUNTIME_SWITCH_PATHS[id][0].slice(id.length + 1)]: 'yes' } } } as unknown as StudioConfig
    assert.equal(rt.__featureOn(cfg.features, id), false, `${id} 非布尔真值不应视为开启`)
    assert.equal(resolveFeatureState(cfg, id).on, false, `${id} 非布尔真值时 resolveFeatureState 应为 false`)
  }
  // seo 子开关独立：__featureOn 只回答「有没有开」，具体钩子看 __seoSwitch
  const seoCfg = { features: { seo: { autoDescription: true, perPageMeta: false } } }
  assert.equal(rt.__seoSwitch(seoCfg.features, 'autoDescription'), true)
  assert.equal(rt.__seoSwitch(seoCfg.features, 'perPageMeta'), false)
  assert.equal(rt.__featureOn(seoCfg.features, 'seo'), true)
})

console.log('2.7) llms.txt 摘要提取')
function readLlmsRuntime() {
  const start = wrapper.indexOf('function __stripInline')
  const end = wrapper.indexOf('function __writeLlms')
  assert.ok(start > 0 && end > start, '生成的运行时缺少摘要提取段')
  return new Function(
    'readFileSync',
    `${wrapper.slice(start, end)}; return { __fmValue: __fmValue, __extractDescription: __extractDescription, __collectArticle: __collectArticle }`
  )(fs.readFileSync) as {
    __fmValue: (content: string, key: string) => string
    __extractDescription: (content: string) => string
    __collectArticle: (absFile: string, fallbackName: string) => { title: string; description: string; date: string } | null
  }
}
const llmsRt = readLlmsRuntime()

ok('YAML 折叠块 description 折叠成一行，不再把 ">-" 当正文', () => {
  const md = `---
description: >-
  第一行说明，
  第二行继续。
title: 测试
---

# 标题`
  assert.equal(llmsRt.__fmValue(md, 'description'), '第一行说明， 第二行继续。')
})

ok('空块 description 回退正文，不会输出 >- / |', () => {
  const md = `---
description: >-
title: 测试
---

# 标题

这是正文里足够长的一段描述文字，用来兜底。`
  assert.equal(llmsRt.__fmValue(md, 'description'), '')
  assert.equal(llmsRt.__extractDescription(md), '这是正文里足够长的一段描述文字，用来兜底。')
})

ok('正文摘要跳过 script setup 与纯图片行', () => {
  const md = `---
title: 组件测试
---

<script setup>
import ToolCards from '../components/ToolCards.vue'
</script>

# 组件测试

![icon-192-maskable.png](/images/x.png)

真正的正文描述，长度足够被收录为摘要。`
  assert.equal(llmsRt.__extractDescription(md), '真正的正文描述，长度足够被收录为摘要。')
})

ok('__collectArticle 读取多行 description 与 date', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-llms-'))
  try {
    const file = path.join(dir, 'post.md')
    fs.writeFileSync(file, `---
description: >-
  智能收银系统**说明**，
  支持离线收银。**
date: 2026-12-12
---

# 测试文章`)
    const art = llmsRt.__collectArticle(file, 'fallback')
    assert.ok(art)
    assert.equal(art!.description, '智能收银系统说明， 支持离线收银。')
    assert.equal(art!.date, '2026-12-12')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log('3) 去重：用户手写优先，派生值不覆盖')
ok('派生标签一律走 __hasTag 过滤', () => {
  assert.ok(wrapper.includes('__siteTags.filter(function (t) { return !__hasTag(taken, t) })'))
})
ok('页面级标签与用户 head 去重的逻辑仍在', () => {
  assert.ok(wrapper.includes("var taken = (userHead || []).concat(ctx.head || [])"))
})

console.log('4) 无用户配置时也能生成')
ok('buildWrapperContent(null) 合法', () => {
  const bare = buildWrapperContent(null)
  assert.ok(bare.includes(WRAPPER_MARKER))
  assert.ok(bare.includes(FEATURES_RUNTIME_MARKER))
})

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
