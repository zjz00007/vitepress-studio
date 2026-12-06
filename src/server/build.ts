import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { spawnSafe } from './shell.js'
import type { SmokeResult } from '../shared/types.js'

export interface BuildStats {
  /** HTML 页面数 */
  pages: number
  /** 产物总大小（字节） */
  totalBytes: number
  /** 按扩展名占比 */
  byExt: Array<{ ext: string; files: number; bytes: number }>
}

export interface BuildStatus {
  running: boolean
  /** null = 从未构建；true/false = 最近一次构建结果（以退出码为唯一依据） */
  lastResult: boolean | null
  exitCode: number | null
  logs: string[]
  startedAt: string | null
  finishedAt: string | null
  stats: BuildStats | null
}

const MAX_LOG_LINES = 400

/**
 * 生产构建调度器。
 * - 合并捕获 stdout 与 stderr（VitePress 正常输出写入 stderr）
 * - 以退出码作为成功 / 失败的唯一判断依据
 * - Windows 回退 npx.cmd 时经 shell 执行（单字符串形式，规避 DEP0190 弃用警告）
 */
export class BuildScheduler {
  private child: ChildProcess | null = null
  private logs: string[] = []
  private startedAt: string | null = null
  private finishedAt: string | null = null
  private lastResult: boolean | null = null
  private exitCode: number | null = null
  private stats: BuildStats | null = null
  private onDone: Array<(ok: boolean) => void> = []

  constructor(
    private root: string,
    private srcDir: string
  ) {}

  distDir(): string {
    return path.join(this.root, this.srcDir, '.vitepress', 'dist')
  }

  isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null
  }

  status(): BuildStatus {
    return {
      running: this.isRunning(),
      lastResult: this.lastResult,
      exitCode: this.exitCode,
      logs: this.logs.slice(-MAX_LOG_LINES),
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      stats: this.stats
    }
  }

  start(): BuildStatus {
    if (this.isRunning()) return this.status()
    this.logs = []
    this.startedAt = new Date().toISOString()
    this.finishedAt = null
    this.lastResult = null
    this.exitCode = null
    this.stats = null

    const { command, args } = this.pickCommand()
    let child: ChildProcess
    try {
      // spawnSafe：Windows 的 npx.cmd 经 shell 执行（单字符串形式，规避 DEP0190），
      // 本地 node 直调保持 args 数组 + shell:false
      child = spawnSafe(command, args, {
        cwd: this.root,
        env: { ...process.env },
        windowsHide: true
      })
    } catch (e) {
      this.logs.push(`构建进程启动失败: ${(e as Error).message}`)
      this.finishedAt = new Date().toISOString()
      this.lastResult = false
      this.exitCode = null
      return this.status()
    }
    this.child = child

    const append = (chunk: Buffer): void => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) this.logs.push(line)
      }
      if (this.logs.length > MAX_LOG_LINES * 2) this.logs = this.logs.slice(-MAX_LOG_LINES)
    }
    let finished = false
    const finish = (code: number | null, error?: Error): void => {
      if (finished) return
      finished = true
      if (error) {
        this.logs.push(`构建进程启动失败: ${error.message}`)
        this.exitCode = null
        this.lastResult = false
      } else {
        // 退出码是成功 / 失败的唯一判断依据
        this.exitCode = code
        this.lastResult = code === 0
      }
      this.finishedAt = new Date().toISOString()
      if (this.lastResult) this.stats = this.collectStats()
      if (this.child === child) this.child = null
      const cbs = [...this.onDone]
      this.onDone = []
      for (const cb of cbs) cb(this.lastResult)
    }

    // 合并捕获 stdout 与 stderr，不根据输出流关键词判断成败
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (e) => finish(null, e))
    child.on('exit', (code) => finish(code))
    return this.status()
  }

  /** 服务退出时终止构建进程，避免留下孤儿 node 进程 */
  async stop(): Promise<void> {
    const child = this.child
    if (!child) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        } else {
          child.kill('SIGKILL')
        }
        resolve()
      }, 2000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      } else {
        child.kill('SIGTERM')
      }
    })
    this.child = null
  }

  /** 等待构建结束（若正在运行）；否则立即返回 */
  waitUntilDone(timeoutMs = 300000): Promise<boolean> {
    if (!this.isRunning()) return Promise.resolve(this.lastResult !== false)
    return new Promise((resolve) => {
      const callback = (ok: boolean): void => {
        clearTimeout(timer)
        resolve(ok)
      }
      const timer = setTimeout(() => {
        this.onDone = this.onDone.filter((cb) => cb !== callback)
        resolve(false)
      }, timeoutMs)
      this.onDone.push(callback)
    })
  }

  private pickCommand(): { command: string; args: string[] } {
    try {
      const req = createRequire(path.join(this.root, 'package.json'))
      const pkgJson = req.resolve('vitepress/package.json') as string
      const binJs = path.join(path.dirname(pkgJson), 'bin', 'vitepress.js')
      if (fs.existsSync(binJs)) {
        return { command: process.execPath, args: [binJs, 'build', this.srcDir] }
      }
      throw new Error('local vitepress bin not found')
    } catch {
      // 本地没装 vitepress 时回退 npx；Windows 上 npx 是 npx.cmd，由 spawnSafe 决定是否经 shell
      const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
      return { command: npx, args: ['vitepress', 'build', this.srcDir] }
    }
  }

  /** 构建完成后统计：页面数、总大小、各扩展名占比 */
  private collectStats(): BuildStats {
    const dist = this.distDir()
    const byExt = new Map<string, { files: number; bytes: number }>()
    let pages = 0
    let totalBytes = 0
    const walk = (dir: string, depth: number): void => {
      if (depth > 12) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) {
          walk(full, depth + 1)
        } else if (e.isFile()) {
          let size = 0
          try {
            size = fs.statSync(full).size
          } catch { /* ignore */ }
          const ext = (path.extname(e.name) || '(无扩展名)').toLowerCase()
          const cur = byExt.get(ext) ?? { files: 0, bytes: 0 }
          cur.files++
          cur.bytes += size
          byExt.set(ext, cur)
          totalBytes += size
          if (ext === '.html') pages++
        }
      }
    }
    if (fs.existsSync(dist)) walk(dist, 0)
    return {
      pages,
      totalBytes,
      byExt: [...byExt.entries()]
        .map(([ext, v]) => ({ ext, ...v }))
        .sort((a, b) => b.bytes - a.bytes)
    }
  }
}

// ---------- 冒烟构建（配置写盘后当场验证，见 ARCHITECTURE 4.1） ----------

const SMOKE_TIMEOUT_MS = 240_000
const SMOKE_LOG_TAIL = 40

/**
 * runSmokeTest 只依赖调度器的这四个方法 —— 抽成接口是为了能用假调度器单测
 * （scripts/build.test.ts），而不是每次都要起一个真构建。
 */
export interface SmokeScheduler {
  isRunning(): boolean
  start(): BuildStatus
  waitUntilDone(timeoutMs: number): Promise<boolean>
  status(): BuildStatus
}

/**
 * 配置类写操作完成后同步跑一次 `vitepress build`。
 *
 * 不这么做的话，配置改坏了要等用户下次手动构建才炸 —— 那时早已离开保存现场，
 * 只能靠回忆「上次改了什么」来归因。已有构建在跑时直接跳过：那次构建读的是改动前的配置。
 *
 * 成败只看退出码（与 BuildStatus 同源）；绝不解析日志关键词。
 */
export async function runSmokeTest(
  build: SmokeScheduler,
  timeoutMs: number = SMOKE_TIMEOUT_MS
): Promise<SmokeResult> {
  if (build.isRunning()) {
    return { state: 'skipped', durationMs: 0, reason: '已有构建在进行，本次未冒烟', logTail: [] }
  }
  const t0 = Date.now()
  const started = build.start()
  // start() 内部 spawn 失败会立刻返回 running=false / lastResult=false —— 必须当失败报，不能放行
  if (!started.running && started.lastResult === false) {
    return {
      state: 'failed',
      durationMs: Date.now() - t0,
      exitCode: started.exitCode,
      logTail: started.logs.slice(-SMOKE_LOG_TAIL)
    }
  }
  await build.waitUntilDone(timeoutMs)
  const st = build.status()
  const durationMs = Date.now() - t0
  if (st.running) {
    return { state: 'timeout', durationMs, logTail: st.logs.slice(-SMOKE_LOG_TAIL) }
  }
  return {
    state: st.lastResult ? 'passed' : 'failed',
    durationMs,
    exitCode: st.exitCode,
    logTail: st.logs.slice(-SMOKE_LOG_TAIL)
  }
}
