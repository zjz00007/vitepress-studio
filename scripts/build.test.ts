/**
 * build.ts 冒烟构建单测：runSmokeTest 的状态判定。
 *
 * 这块是「配置写盘后当场验证」的判定中枢，最容易犯的两个错是
 * ① 进程起不来 / 构建失败却当成通过（用户以为配置没问题），
 * ② 去解析日志关键词而不是只看退出码（VitePress 的 warning 会带 error 字样）。
 * 用假调度器跑，不用起真构建。跑法：npm test
 */
import assert from 'node:assert/strict'
import { runSmokeTest, type BuildStatus, type SmokeScheduler } from '../src/server/build.js'

let passed = 0
function ok(name: string, fn: () => void | Promise<void>): void | Promise<void> {
  const run = async (): Promise<void> => {
    try {
      await fn()
      passed++
      console.log(`  ok ${name}`)
    } catch (e) {
      console.error(`  FAIL ${name}`)
      throw e
    }
  }
  return run()
}

function status(o: Partial<BuildStatus> = {}): BuildStatus {
  return {
    running: false,
    lastResult: null,
    exitCode: null,
    logs: [],
    startedAt: null,
    finishedAt: null,
    stats: null,
    ...o
  }
}

interface FakeOpts {
  alreadyRunning?: boolean
  /** start() 的返回值；不给则用 afterWait */
  start?: BuildStatus
  /** waitUntilDone 之后 status() 的返回值 */
  afterWait: BuildStatus
  /** 记录每次传入的超时（毫秒） */
  timeouts?: number[]
  startCount?: { n: number }
  waitCount?: { n: number }
}

function fake(o: FakeOpts): SmokeScheduler {
  let cur = o.start ?? o.afterWait
  return {
    isRunning: () => o.alreadyRunning ?? false,
    start: () => {
      if (o.startCount) o.startCount.n++
      cur = o.start ?? o.afterWait
      return cur
    },
    waitUntilDone: async (ms: number): Promise<boolean> => {
      if (o.waitCount) o.waitCount.n++
      o.timeouts?.push(ms)
      cur = o.afterWait
      return !cur.running && cur.lastResult !== false
    },
    status: () => cur
  }
}

console.log('[build] runSmokeTest：冒烟构建状态判定')

await ok('退出码 0 → passed', async () => {
  const r = await runSmokeTest(
    fake({ afterWait: status({ lastResult: true, exitCode: 0, logs: ['build ok'] }) }),
    1000
  )
  assert.equal(r.state, 'passed')
  assert.equal(r.exitCode, 0)
  assert.equal(r.durationMs >= 0, true)
})

await ok('退出码非 0 → failed（不看日志措辞）', async () => {
  const r = await runSmokeTest(
    fake({
      start: status({ running: true, lastResult: false, exitCode: 1 }),
      afterWait: status({ lastResult: false, exitCode: 1, logs: ['boom'] })
    }),
    1000
  )
  assert.equal(r.state, 'failed')
  assert.equal(r.exitCode, 1)
  assert.deepEqual(r.logTail, ['boom'])
})

await ok('日志里全是 error 字样但退出码 0 → 仍然 passed（只认退出码）', async () => {
  const r = await runSmokeTest(
    fake({
      afterWait: status({
        lastResult: true,
        exitCode: 0,
        logs: ['ERROR: something', 'error in plugin', 'failed to load', 'done']
      })
    }),
    1000
  )
  assert.equal(r.state, 'passed')
})

await ok('start() 起不来（running=false / lastResult=false）→ failed，且不等超时', async () => {
  const timeouts: number[] = []
  const waitCount = { n: 0 }
  const startCount = { n: 0 }
  const r = await runSmokeTest(
    fake({
      start: status({ running: false, lastResult: false, exitCode: -1, logs: ['构建进程启动失败'] }),
      afterWait: status({ running: false, lastResult: true, exitCode: 0 }),
      timeouts,
      startCount,
      waitCount
    }),
    1000
  )
  assert.equal(r.state, 'failed')
  assert.equal(r.exitCode, -1)
  assert.equal(startCount.n, 1)
  assert.equal(waitCount.n, 0, '起不来时不该再等一轮超时')
  assert.deepEqual(timeouts, [])
})

await ok('已有构建在跑 → skipped，且不 start', async () => {
  const startCount = { n: 0 }
  const r = await runSmokeTest(
    fake({ alreadyRunning: true, afterWait: status(), startCount, waitCount: { n: 0 } }),
    1000
  )
  assert.equal(r.state, 'skipped')
  assert.equal(r.durationMs, 0)
  assert.match(r.reason ?? '', /已有构建在进行/)
  assert.equal(startCount.n, 0)
})

await ok('已有构建在跑时也不 waitUntilDone', async () => {
  const waitCount = { n: 0 }
  await runSmokeTest(fake({ alreadyRunning: true, afterWait: status(), waitCount }), 1000)
  assert.equal(waitCount.n, 0)
})

await ok('超时后 status 仍 running → timeout（不当成通过）', async () => {
  const r = await runSmokeTest(
    fake({
      start: status({ running: true, lastResult: null }),
      afterWait: status({ running: true, lastResult: null, logs: ['still going'] })
    }),
    1000
  )
  assert.equal(r.state, 'timeout')
  assert.equal(r.exitCode, undefined)
})

await ok('超时时日志尾部照带', async () => {
  const r = await runSmokeTest(
    fake({
      start: status({ running: true, lastResult: null }),
      afterWait: status({ running: true, logs: ['a', 'b'] })
    }),
    1000
  )
  assert.deepEqual(r.logTail, ['a', 'b'])
})

await ok('logTail 只取最后 40 行（响应体不能被 400 行日志撑爆）', async () => {
  const logs = Array.from({ length: 120 }, (_, i) => `line-${i + 1}`)
  const r = await runSmokeTest(fake({ afterWait: status({ lastResult: true, exitCode: 0, logs }) }), 1000)
  assert.equal(r.logTail.length, 40)
  assert.equal(r.logTail[39], 'line-120')
  assert.equal(r.logTail[0], 'line-81')
})

await ok('把超时毫秒数原样传给调度器', async () => {
  const timeouts: number[] = []
  await runSmokeTest(fake({ afterWait: status({ lastResult: true, exitCode: 0 }), timeouts }), 12345)
  assert.deepEqual(timeouts, [12345])
})

await ok('日志为空的失败也返回空数组而不是 undefined', async () => {
  const r = await runSmokeTest(
    fake({
      start: status({ running: true, lastResult: false, exitCode: 2 }),
      afterWait: status({ lastResult: false, exitCode: 2, logs: [] })
    }),
    1000
  )
  assert.equal(r.state, 'failed')
  assert.deepEqual(r.logTail, [])
})

console.log(`[build] ${passed} 项通过`)
