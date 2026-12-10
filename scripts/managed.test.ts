/**
 * 托管包装文件生成（managed.ts）：
 * 运行时是用户站点真正跑的东西，标记与派生标签都要跟源码对得上。
 */
import assert from 'node:assert'
import { buildWrapperContent, FEATURES_RUNTIME_MARKER, WRAPPER_MARKER } from '../src/server/managed.js'
import { DEFAULT_ROBOTS_CONTENT } from '../src/shared/features.js'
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
ok('llms.txt 发现链接受 features.llms.enabled 控制', () => {
  assert.ok(wrapper.includes('if (f && f.llms && f.llms.enabled)'))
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
ok('public/robots.txt 优先：产物已存在时不覆盖', () => {
  assert.ok(wrapper.includes("if (existsSync(target)) return"))
})
ok('llms 与 robots 共用 buildEnd，Studio 先写、用户钩子后跑', () => {
  const buildEnd = wrapper.slice(wrapper.indexOf('var robotsOn'), wrapper.indexOf('return out', wrapper.indexOf('var robotsOn')))
  assert.ok(buildEnd.includes('__writeLlms'))
  assert.ok(buildEnd.includes('__writeRobots'))
  assert.ok(buildEnd.indexOf('__writeRobots') < buildEnd.indexOf('await bfn(ctx)'))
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
