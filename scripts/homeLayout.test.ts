/**
 * 首页版式顺序单测：归一化规则（缺省 / 未知 id / 重复 / 部分列表）。
 *
 * 回归锁：
 * ① 字段缺失时必须得到旧版顺序 cta → cards → gallery → pricing；
 * ② 未知 id 与重复项必须被丢弃，缺的区块追加到末尾；
 * ③ 四个 id 与编辑器展示名一一对应，新增区块类型时这里会先失败。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import {
  HOME_SECTION_IDS,
  HOME_SECTION_LABELS,
  homeOrderOf,
  isHomeSectionId,
  normalizeHomeOrder
} from '../src/shared/homeLayout.js'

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

ok('HOME_SECTION_IDS / 展示名完整且唯一', () => {
  assert.deepEqual([...HOME_SECTION_IDS], ['cta', 'cards', 'gallery', 'pricing'])
  assert.equal(new Set(HOME_SECTION_IDS).size, HOME_SECTION_IDS.length)
  for (const id of HOME_SECTION_IDS) {
    assert.equal(typeof HOME_SECTION_LABELS[id], 'string')
    assert.ok(HOME_SECTION_LABELS[id].length > 0)
  }
})

ok('normalizeHomeOrder：缺省 → 旧版顺序', () => {
  assert.deepEqual(normalizeHomeOrder(undefined), ['cta', 'cards', 'gallery', 'pricing'])
  assert.deepEqual(normalizeHomeOrder(null), ['cta', 'cards', 'gallery', 'pricing'])
  assert.deepEqual(normalizeHomeOrder('pricing'), ['cta', 'cards', 'gallery', 'pricing'])
  assert.deepEqual(normalizeHomeOrder({}), ['cta', 'cards', 'gallery', 'pricing'])
})

ok('normalizeHomeOrder：完整自定义顺序原样保留', () => {
  assert.deepEqual(
    normalizeHomeOrder(['pricing', 'gallery', 'cta', 'cards']),
    ['pricing', 'gallery', 'cta', 'cards']
  )
})

ok('normalizeHomeOrder：未知 id 丢弃、重复项只留第一次', () => {
  assert.deepEqual(
    normalizeHomeOrder(['gallery', 'nope', 'cta', 'gallery', 42, 'cards']),
    ['gallery', 'cta', 'cards', 'pricing']
  )
})

ok('normalizeHomeOrder：部分列表 → 缺失项按规范顺序补到末尾', () => {
  assert.deepEqual(normalizeHomeOrder(['pricing', 'cards']), ['pricing', 'cards', 'cta', 'gallery'])
  assert.deepEqual(normalizeHomeOrder([]), ['cta', 'cards', 'gallery', 'pricing'])
})

ok('homeOrderOf：从 features 读取（编辑器 / 主题数据共用）', () => {
  assert.deepEqual(homeOrderOf({ homeOrder: ['cards', 'cta'] }), ['cards', 'cta', 'gallery', 'pricing'])
  assert.deepEqual(homeOrderOf(undefined), ['cta', 'cards', 'gallery', 'pricing'])
})

ok('isHomeSectionId：只认四个合法 id', () => {
  for (const id of HOME_SECTION_IDS) assert.equal(isHomeSectionId(id), true)
  for (const bad of ['', 'cta2', null, undefined, 1, 'Pricing']) assert.equal(isHomeSectionId(bad), false)
})

console.log(`\nhomeLayout: ${passed} passed`)
