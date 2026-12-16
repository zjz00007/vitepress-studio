/**
 * 内容管理列表「操作」列的对齐回归锁。
 *
 * 背景：操作列是右对齐的（.ops { justify-content: flex-end }），普通文章是「编辑 + ⋯」两个元素，
 * 栏目页（index.md）没有「更多」菜单。若栏目页直接少渲染 ⋯，「编辑」就会右移一个按钮宽度，
 * 和各行的「编辑」错开（实测差 30px = ⋯ 按钮 24px + gap 6px）。
 *
 * 所以栏目页必须渲染一个同尺寸的隐藏占位，而且只能用 visibility: hidden 隐藏——
 * display: none / v-if 都不占位，等于没修。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'

const view = fs.readFileSync(new URL('../src/client/src/views/ContentView.vue', import.meta.url), 'utf-8')
const css = fs.readFileSync(new URL('../src/client/src/styles/admin.css', import.meta.url), 'utf-8')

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

// 取出操作列那段模板（从 <div class="ops"> 到并列的 </div>），避免匹配到别处
function opsBlock(source: string): string {
  const start = source.indexOf('<div class="ops">')
  assert.ok(start >= 0, 'ContentView.vue 应存在操作列 <div class="ops">')
  const end = source.indexOf('</div>', start)
  return source.slice(start, end)
}

const ops = opsBlock(view)

ok('普通文章渲染「更多」下拉（⋯）', () => {
  assert.ok(ops.includes('NDropdown'), '操作列应包含 NDropdown')
  assert.ok(/v-if="!p\.isColumnPage"/.test(ops), '⋯ 下拉应对非栏目页显示')
  assert.ok(ops.includes('⋯'), '应有 ⋯ 触发按钮')
})

ok('栏目页渲染同尺寸隐藏占位，而不是什么都不渲染', () => {
  const placeholder = ops.match(/<NButton[^>]*\bv-else\b[^>]*>/)
  assert.ok(placeholder, '必须有 v-else 分支给栏目页留占位（同尺寸 NButton）')
  const tag = placeholder![0]
  assert.ok(/size="tiny"/.test(tag), '占位按钮尺寸要和 ⋯ 一致（tiny）')
  assert.ok(/class="ops-placeholder"/.test(tag), '占位按钮应带 .ops-placeholder，由 CSS 隐藏')
})

ok('占位只隐藏不塌陷（不能用 display: none）', () => {
  const rule = css.match(/\.ops\s+\.ops-placeholder\s*\{[^}]*\}/)
  assert.ok(rule, 'admin.css 应有 .ops .ops-placeholder 规则')
  assert.ok(/visibility:\s*hidden/.test(rule![0]), '占位应用 visibility: hidden 保留占位宽高')
  assert.ok(!/display:\s*none/.test(rule![0]), 'display: none 会让占位塌陷，等于没修')
})

ok('操作列仍是右对齐（占位方案依赖这个前提）', () => {
  const rule = css.match(/\.ops\s*\{[^}]*\}/)
  assert.ok(rule, 'admin.css 应有 .ops 规则')
  assert.ok(/justify-content:\s*flex-end/.test(rule![0]), '.ops 应保持右对齐')
})

console.log(`\ncontentList.test: ${passed} passed`)
