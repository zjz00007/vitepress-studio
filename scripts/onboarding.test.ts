/**
 * 老项目首次接入引导单测（lib/onboarding.ts）。
 *
 * 锁两件事：
 * ① needsAttachPrompt 的判定边界 —— 最怕的是把「新项目」也判成需要引导，
 *    初始化向导刚播种完就弹迁移向导会把用户搞懵；也怕已接入的项目被反复打扰。
 * ② 「只提示一次」的持久化 —— localStorage 不可用 / 内容损坏时不能崩，
 *    且损坏要退回「首次」而不是「永远不提示」（宁可多弹一次，不可漏掉引导）。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import {
  ATTACH_PROMPT_DEFAULT,
  attachPromptKey,
  dismissAttachPrompt,
  needsAttachPrompt,
  readAttachPrompt,
  writeAttachPrompt,
  type PromptStorage
} from '../src/client/src/lib/onboarding'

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

/** 假 localStorage，可选注入故障 */
function fakeStorage(opts: { corrupt?: boolean; throwOnWrite?: boolean } = {}): PromptStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      if (opts.throwOnWrite) throw new Error('QuotaExceededError')
      data.set(k, v)
    }
  }
}

/** 老项目基线：未接入 + 有配置文件 + Studio 从未写过 */
const OLD = {
  setupRequired: false,
  attachMode: 'none' as const,
  configRelPath: 'docs/.vitepress/config.mts',
  studioConfigExists: false
}

console.log('1) needsAttachPrompt 判定')
ok('老项目（未接入 + 有配置 + 从未写过）→ 需要引导', () => {
  assert.equal(needsAttachPrompt(OLD), true)
})
ok('已托管 → 不引导', () => {
  assert.equal(needsAttachPrompt({ ...OLD, attachMode: 'managed' }), false)
})
ok('已注入 → 不引导', () => {
  assert.equal(needsAttachPrompt({ ...OLD, attachMode: 'inject' }), false)
})
ok('初始化向导态（setupRequired）→ 不引导', () => {
  assert.equal(needsAttachPrompt({ ...OLD, setupRequired: true }), false)
})
ok('没有配置文件 → 不引导（无可接管对象）', () => {
  assert.equal(needsAttachPrompt({ ...OLD, configRelPath: null }), false)
})
ok('Studio 已写过 studio.config.json → 不引导（新项目播种过 / 已退出托管）', () => {
  assert.equal(needsAttachPrompt({ ...OLD, studioConfigExists: true }), false)
})
ok('已接入且 Studio 写过 → 不引导（两条独立，任一命中即排除）', () => {
  assert.equal(
    needsAttachPrompt({ ...OLD, attachMode: 'managed', studioConfigExists: true }),
    false
  )
})

console.log('2) 状态键按项目根隔离')
ok('不同项目根 → 不同键', () => {
  assert.notEqual(attachPromptKey('C:\\a\\site'), attachPromptKey('C:\\b\\site'))
})
ok('键带前缀，便于与其它 localStorage 数据区分', () => {
  assert.match(attachPromptKey('/site'), /^vp-studio:onboarding:/)
})

console.log('3) 读写与合并')
ok('无存量 → 返回默认（两个 false）', () => {
  assert.deepEqual(readAttachPrompt(fakeStorage(), '/s'), ATTACH_PROMPT_DEFAULT)
})
ok('写 migratePrompted 后可读回', () => {
  const st = fakeStorage()
  writeAttachPrompt(st, '/s', { migratePrompted: true })
  assert.deepEqual(readAttachPrompt(st, '/s'), { migratePrompted: true, cardDismissed: false })
})
ok('两次 patch 是合并而非覆盖', () => {
  const st = fakeStorage()
  writeAttachPrompt(st, '/s', { migratePrompted: true })
  writeAttachPrompt(st, '/s', { cardDismissed: true })
  assert.deepEqual(readAttachPrompt(st, '/s'), { migratePrompted: true, cardDismissed: true })
})
ok('另一个项目根不受影响', () => {
  const st = fakeStorage()
  writeAttachPrompt(st, '/a', { migratePrompted: true })
  assert.deepEqual(readAttachPrompt(st, '/b'), ATTACH_PROMPT_DEFAULT)
})

console.log('4) 「不再提示」= 卡片与自动弹一起关')
ok('两个标记同时置位', () => {
  const st = fakeStorage()
  const next = dismissAttachPrompt(st, '/s')
  assert.deepEqual(next, { migratePrompted: true, cardDismissed: true })
  assert.deepEqual(readAttachPrompt(st, '/s'), { migratePrompted: true, cardDismissed: true })
})
ok('回归锁：只藏卡片（migratePrompted=false）下次还会自动弹 —— 必须一起置位', () => {
  const st = fakeStorage()
  writeAttachPrompt(st, '/s', { cardDismissed: true })
  const s = readAttachPrompt(st, '/s')
  // 这正是「只置 cardDismissed」的错法：卡片没了，向导却还会弹
  assert.equal(s.cardDismissed && !s.migratePrompted, true)
  // dismissAttachPrompt 修正后不再出现该状态
  const fixed = dismissAttachPrompt(st, '/s')
  assert.equal(fixed.cardDismissed && fixed.migratePrompted, true)
})
ok('storage 为 null 时也返回两个 true（本会话内生效）', () => {
  assert.deepEqual(dismissAttachPrompt(null, '/s'), {
    migratePrompted: true,
    cardDismissed: true
  })
})
ok('已提示过的状态不会被「不再提示」抹掉', () => {
  const st = fakeStorage()
  writeAttachPrompt(st, '/s', { migratePrompted: true })
  assert.deepEqual(dismissAttachPrompt(st, '/s'), {
    migratePrompted: true,
    cardDismissed: true
  })
})

console.log('5) 异常路径（不能崩，也不能静默丢引导）')
ok('storage 为 null（隐私模式拿不到）→ 读默认、写不抛', () => {
  assert.deepEqual(readAttachPrompt(null, '/s'), ATTACH_PROMPT_DEFAULT)
  assert.deepEqual(writeAttachPrompt(null, '/s', { migratePrompted: true }), {
    migratePrompted: true,
    cardDismissed: false
  })
})
ok('存量内容非 JSON → 退回首次（宁可多弹一次）', () => {
  const st = fakeStorage()
  st.data.set(attachPromptKey('/s'), '{{{ 不是 JSON')
  assert.deepEqual(readAttachPrompt(st, '/s'), ATTACH_PROMPT_DEFAULT)
})
ok('存量字段类型不对 → 只认显式 true', () => {
  const st = fakeStorage()
  st.data.set(attachPromptKey('/s'), JSON.stringify({ migratePrompted: 'yes', cardDismissed: 1 }))
  assert.deepEqual(readAttachPrompt(st, '/s'), ATTACH_PROMPT_DEFAULT)
})
ok('写入抛异常（配额满）→ 返回内存态，不向外抛', () => {
  const st = fakeStorage({ throwOnWrite: true })
  assert.deepEqual(writeAttachPrompt(st, '/s', { migratePrompted: true }), {
    migratePrompted: true,
    cardDismissed: false
  })
})

console.log(`\n${passed} passed`)
