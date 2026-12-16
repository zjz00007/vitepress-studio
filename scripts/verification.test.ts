/**
 * 后台验证中心单测：去抖合并、指纹复用、不静默跳过、超时/中断、快速检查。
 *
 * 这些行为是「保存不再等构建」的安全边界：
 * - 连续保存只能跑最后一次，旧任务必须明确标记 superseded；
 * - 已有构建在跑时不能像旧 runSmokeTest 那样返回 skipped 就结束；
 * - 服务重启时 running/queued 必须降级为 interrupted，不能显示通过；
 * - 构建输入完全没变才允许复用上次通过结果。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fastCheckConfig, VerificationCenter } from '../src/server/verification.js'
import type { BuildStatus } from '../src/server/build.js'
import type { StudioConfig } from '../src/shared/types.js'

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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 假构建调度器：可以在测试里精确控制开始/结束/超时 */
class FakeBuild {
  running = false
  startedAt: string | null = null
  finishedAt: string | null = null
  lastResult: boolean | null = null
  exitCode: number | null = null
  logs: string[] = []
  starts = 0
  private waiters: Array<(ok: boolean) => void> = []

  isRunning(): boolean {
    return this.running
  }

  status(): BuildStatus {
    return {
      running: this.running,
      lastResult: this.lastResult,
      exitCode: this.exitCode,
      logs: [...this.logs],
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      stats: null
    }
  }

  start(): BuildStatus {
    if (this.running) return this.status()
    this.running = true
    this.startedAt = new Date().toISOString()
    this.finishedAt = null
    this.lastResult = null
    this.exitCode = null
    this.logs = []
    this.starts++
    return this.status()
  }

  finish(ok: boolean, code: number | null = ok ? 0 : 1, logs: string[] = []): void {
    this.running = false
    this.lastResult = ok
    this.exitCode = code
    this.logs = logs
    this.finishedAt = new Date().toISOString()
    const waiters = this.waiters
    this.waiters = []
    for (const waiter of waiters) waiter(ok)
  }

  waitUntilDone(timeoutMs = 60_000): Promise<boolean> {
    if (!this.running) return Promise.resolve(this.lastResult !== false)
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      this.waiters.push((ok) => {
        clearTimeout(timer)
        resolve(ok)
      })
    })
  }

  async stop(): Promise<void> {
    this.running = false
  }
}

function tempProject(): { root: string; vpDir: string; srcDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-verify-'))
  const vpDir = path.join(root, '.vitepress')
  const srcDir = path.join(root, 'docs')
  fs.mkdirSync(vpDir, { recursive: true })
  fs.mkdirSync(srcDir, { recursive: true })
  fs.writeFileSync(path.join(vpDir, 'studio.config.json'), '{}\n')
  return { root, vpDir, srcDir }
}

console.log('verification.test.ts')

await ok('连续保存只跑最后一次，旧任务标记 superseded', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const center = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 30,
    maxDebounceMs: 100,
    timeoutMs: 100
  })

  const first = center.commit({
    config: { title: 'first' },
    reason: 'config',
    backupId: 'b1'
  })
  const second = center.commit({
    config: { title: 'second' },
    reason: 'config',
    backupId: 'b2'
  })
  assert.equal(first.state, 'superseded')
  assert.equal(first.supersededBy, second.revision)
  assert.equal(second.state, 'queued')
  assert.equal(build.starts, 0)

  await sleep(70)
  assert.equal(build.starts, 1, '只应启动一次构建')
  assert.equal(center.status().latest?.state, 'running')
  build.finish(true, 0, ['ok'])
  await sleep(20)
  assert.equal(center.status().latest?.state, 'passed')
  center.dispose()
})

await ok('相同构建输入复用上次通过结果，不重复启动构建', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const center = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 1,
    maxDebounceMs: 10,
    timeoutMs: 100
  })
  const config: StudioConfig = { title: 'same', themeConfig: { nav: [] } }

  center.commit({ config, reason: 'config', backupId: 'b1' })
  await sleep(20)
  build.finish(true, 0)
  await sleep(20)
  assert.equal(center.status().latest?.state, 'passed')

  const reused = center.commit({ config, reason: 'config', backupId: 'b2' })
  assert.equal(reused.state, 'passed')
  assert.equal(reused.buildRan, false)
  assert.equal(build.starts, 1, '指纹一致时不应再跑一次构建')
  center.dispose()
})

await ok('已有构建在跑时不静默跳过：等它结束后补跑本次验证', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const center = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 1,
    maxDebounceMs: 10,
    timeoutMs: 200
  })

  build.start()
  await sleep(15)
  const rec = center.commit({ config: { title: 'after-manual' }, reason: 'config', backupId: 'b1' })
  await sleep(30)
  assert.equal(build.starts, 1, '不能同时起第二个构建')
  assert.equal(center.status().pending, true)

  build.finish(true, 0)
  await sleep(40)
  assert.equal(build.starts, 2, '旧构建结束后必须补跑本次验证，而不是 skipped')
  assert.equal(rec.state, 'running')
  build.finish(true, 0)
  await sleep(20)
  assert.equal(center.status().latest?.state, 'passed')
  center.dispose()
})

await ok('构建超时如实标记 timeout，不伪装成 passed', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const center = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 1,
    maxDebounceMs: 10,
    timeoutMs: 30
  })

  center.commit({ config: { title: 'timeout' }, reason: 'config', backupId: 'b1' })
  await sleep(20)
  assert.equal(build.starts, 1)
  await sleep(50)
  assert.equal(center.status().latest?.state, 'timeout')
  assert.equal(center.status().latest?.buildRan, true)
  center.dispose()
})

await ok('服务重启把 running/queued 降级为 interrupted', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const first = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 1,
    maxDebounceMs: 10,
    timeoutMs: 500
  })
  first.commit({ config: { title: 'crash' }, reason: 'config', backupId: 'b1' })
  await sleep(20)
  assert.equal(build.starts, 1)
  first.dispose()

  const second = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: new FakeBuild() as never,
    debounceMs: 1,
    maxDebounceMs: 10,
    timeoutMs: 100
  })
  assert.equal(second.status().latest?.state, 'interrupted')
  second.dispose()
})

await ok('启动时 resumeInterrupted 自动重新排队上次中断的验证', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build1 = new FakeBuild()
  const first = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build1 as never,
    debounceMs: 1,
    maxDebounceMs: 10,
    timeoutMs: 100
  })
  first.commit({ config: { title: 'crash' }, reason: 'config', backupId: 'b1' })
  await sleep(20)
  first.dispose()

  const build2 = new FakeBuild()
  const second = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build2 as never,
    debounceMs: 1,
    maxDebounceMs: 10,
    timeoutMs: 200
  })
  assert.equal(second.status().latest?.state, 'interrupted')
  assert.equal(second.resumeInterrupted(), true)
  assert.equal(second.status().latest?.reason, 'retry')
  await sleep(20)
  assert.equal(build2.starts, 1)
  build2.finish(true, 0)
  await sleep(20)
  assert.equal(second.status().latest?.state, 'passed')
  // 已通过时不会重复自动重试
  assert.equal(second.resumeInterrupted(), false)
  second.dispose()
})

await ok('快速检查只给提示，不因已有断链阻断保存', () => {
  const { srcDir } = tempProject()
  fs.writeFileSync(path.join(srcDir, 'index.md'), '# home\n')
  const warnings = fastCheckConfig(
    { title: 'x', themeConfig: { nav: [{ text: 'ok', link: '/' }, { text: 'bad', link: '/missing' }] } },
    srcDir
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /1 个链接/)
})

await ok('指纹复用会取消仍在排队的旧任务', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const center = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 10,
    maxDebounceMs: 50,
    timeoutMs: 100
  })
  const a: StudioConfig = { title: 'A' }
  center.commit({ config: a, reason: 'config', backupId: 'b1' })
  await sleep(30)
  build.finish(true, 0)
  await sleep(20)
  assert.equal(center.status().latest?.state, 'passed')

  const b = center.commit({ config: { title: 'B' }, reason: 'config', backupId: 'b2' })
  const a2 = center.commit({ config: a, reason: 'config', backupId: 'b3' })
  assert.equal(a2.state, 'passed')
  assert.equal(a2.buildRan, false)
  await sleep(60)
  assert.equal(build.starts, 1, '旧任务 B 不应在 A 复用时继续构建')
  const status = center.status()
  assert.equal(status.latest?.id, a2.id)
  assert.equal(status.history.find((it) => it.id === b.id)?.state, 'superseded')
  center.dispose()
})

await ok('已有构建时手动构建不会取消排队任务', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const center = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 50,
    maxDebounceMs: 100,
    timeoutMs: 200
  })

  build.start()
  await sleep(10)
  const rec = center.commit({ config: { title: 'queued-during-build' }, reason: 'config', backupId: 'b1' })
  const manual = center.startManual()
  assert.equal(manual.running, true)
  assert.equal(center.status().pending, true, '定时器不能被手动构建取消')

  await sleep(70)
  assert.equal(build.starts, 1)
  build.finish(true, 0)
  await sleep(40)
  assert.equal(build.starts, 2, '旧构建结束后必须补跑排队任务')
  assert.equal(rec.state, 'running')
  build.finish(true, 0)
  await sleep(20)
  assert.equal(center.status().latest?.state, 'passed')
  center.dispose()
})

await ok('旧构建完成不覆盖最新通过指纹', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const center = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 5,
    maxDebounceMs: 20,
    timeoutMs: 100
  })
  const a: StudioConfig = { title: 'fingerprint-A' }
  center.commit({ config: a, reason: 'config', backupId: 'b1' })
  await sleep(20)
  build.finish(true, 0)
  await sleep(20)

  const b = center.commit({ config: { title: 'fingerprint-B' }, reason: 'config', backupId: 'b2' })
  await sleep(20)
  assert.equal(build.starts, 2)
  const a2 = center.commit({ config: a, reason: 'config', backupId: 'b3' })
  assert.equal(a2.state, 'passed')

  build.finish(true, 0)
  await sleep(20)
  assert.equal(center.status().latest?.id, a2.id)
  assert.equal(center.status().latest?.state, 'passed')
  const a3 = center.commit({ config: a, reason: 'config', backupId: 'b4' })
  assert.equal(a3.state, 'passed')
  assert.equal(a3.buildRan, false, '旧 B 的通过指纹不能覆盖最新 A')
  assert.equal(build.starts, 2)
  assert.equal(center.status().history.find((it) => it.id === b.id)?.supersededBy, a2.revision)
  center.dispose()
})

await ok('等在旧构建后面的过期任务不会在复用后被补跑', async () => {
  const { root, vpDir, srcDir } = tempProject()
  const build = new FakeBuild()
  const center = new VerificationCenter({
    root,
    srcDirAbs: srcDir,
    vitepressDir: vpDir,
    build: build as never,
    debounceMs: 5,
    maxDebounceMs: 20,
    timeoutMs: 200
  })
  const a: StudioConfig = { title: 'stale-A' }
  center.commit({ config: a, reason: 'config', backupId: 'b1' })
  await sleep(20)
  build.finish(true, 0)
  await sleep(20)

  // 模拟一个已经开始的外部/手动构建
  build.start()
  const b = center.commit({ config: { title: 'stale-B' }, reason: 'config', backupId: 'b2' })
  await sleep(20)
  assert.equal(center.status().pending, true)
  assert.equal(center.status().history.find((it) => it.id === b.id)?.state, 'queued')

  // B 还没开始，A 的相同配置先通过指纹复用；B 已经过期
  const a2 = center.commit({ config: a, reason: 'config', backupId: 'b3' })
  assert.equal(a2.state, 'passed')
  build.finish(true, 0)
  await sleep(40)
  assert.equal(build.starts, 2, '不应为过期 B 再启动构建')
  assert.equal(center.status().latest?.id, a2.id)
  assert.equal(center.status().history.find((it) => it.id === b.id)?.state, 'superseded')
  center.dispose()
})

console.log(`\nverification: ${passed} passed`)
