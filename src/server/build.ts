import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { PROJECT_DEPS_MISSING_MESSAGE } from './projectDeps.js'
import { childEnv, spawnSafe } from './shell.js'
import type { BuildStats, BuildStatusResponse, SmokeResult } from '../shared/types.js'

/** 前后端共用的状态类型；保留别名供 scripts/build.test.ts 引用 */
export type BuildStatus = BuildStatusResponse
export type { BuildStats }

const MAX_LOG_LINES = 400

/**
 * 生产构建调度器。
 * - 合并捕获 stdout 与 stderr（VitePress 正常输出写入 stderr）
 * - 以退出码作为成功 / 失败的唯一判断依据
 * - 只调用项目根 node_modules 里的 vitepress，缺失时明确失败（不回退 npx 拉最新版）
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

    const picked = this.pickCommand()
    if ('error' in picked) {
      this.logs.push(picked.error)
      this.finishedAt = new Date().toISOString()
      this.lastResult = false
      this.exitCode = null
      return this.status()
    }
    const { command, args } = picked
    let child: ChildProcess
    try {
      // 本地 node 直调保持 args 数组 + shell:false，带空格的 node 路径不会被截断
      child = spawnSafe(command, args, {
        cwd: this.root,
        env: childEnv(),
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

    // 行缓冲 + StringDecoder：一行可能跨两个 data chunk，UTF-8 多字节字符也可能被截断
    const decoder = new StringDecoder('utf8')
    let pending = ''
    const pushLog = (line: string): void => {
      if (!line.trim()) return
      this.logs.push(line)
      // 只保留最近 MAX_LOG_LINES 行（status() 对外也是这个窗口）
      if (this.logs.length > MAX_LOG_LINES) this.logs = this.logs.slice(-MAX_LOG_LINES)
    }
    const append = (chunk: Buffer): void => {
      pending += decoder.write(chunk)
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) pushLog(line)
    }
    let finished = false
    const finish = async (code: number | null, error?: Error): Promise<void> => {
      if (finished) return
      finished = true
      // 退出时把解码器 / 行缓冲里最后一段没换行的内容补进日志
      pending += decoder.end()
      if (pending) pushLog(pending)
      pending = ''
      if (error) {
        pushLog(`构建进程启动失败: ${error.message}`)
        this.exitCode = null
        this.lastResult = false
      } else {
        // 退出码是成功 / 失败的唯一判断依据
        this.exitCode = code
        this.lastResult = code === 0
      }
      this.finishedAt = new Date().toISOString()
      if (this.child === child) this.child = null
      // 产物统计异步完成：大站点几千个文件时不能同步 stat 卡死事件循环
      try {
        this.stats = this.lastResult ? await this.collectStats() : null
      } catch {
        this.stats = null
      }
      const cbs = [...this.onDone]
      this.onDone = []
      for (const cb of cbs) cb(this.lastResult)
    }

    // 合并捕获 stdout 与 stderr，不根据输出流关键词判断成败
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (e) => { void finish(null, e) })
    child.on('exit', (code) => { void finish(code) })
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

  private pickCommand(): { command: string; args: string[] } | { error: string } {
    // 只调用项目根 node_modules 里的 vitepress；缺失时不回退 npx（避免静默拉取最新版）
    const pkgJson = path.join(path.resolve(this.root), 'node_modules', 'vitepress', 'package.json')
    const binJs = path.join(path.dirname(pkgJson), 'bin', 'vitepress.js')
    if (fs.existsSync(pkgJson) && fs.existsSync(binJs)) {
      return { command: process.execPath, args: [binJs, 'build', this.srcDir] }
    }
    return { error: PROJECT_DEPS_MISSING_MESSAGE }
  }

  /** 构建完成后统计：页面数、总大小、各扩展名占比 */
  private async collectStats(): Promise<BuildStats> {
    const dist = this.distDir()
    const byExt = new Map<string, { files: number; bytes: number }>()
    const files: string[] = []
    let pages = 0
    let totalBytes = 0

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 12) return
      let entries: fs.Dirent[]
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      const subdirs: string[] = []
      for (const e of entries) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) subdirs.push(full)
        else if (e.isFile()) files.push(full)
      }
      await Promise.all(subdirs.map((sub) => walk(sub, depth + 1)))
    }
    try {
      await walk(dist, 0)
    } catch {
      // dist 不存在时按空产物返回
    }

    // stat 分批并发，避免几千个文件同时打开句柄
    const STAT_CONCURRENCY = 64
    for (let i = 0; i < files.length; i += STAT_CONCURRENCY) {
      const chunk = files.slice(i, i + STAT_CONCURRENCY)
      const sizes = await Promise.all(
        chunk.map(async (file) => {
          try {
            return (await fs.promises.stat(file)).size
          } catch {
            return 0
          }
        })
      )
      chunk.forEach((file, index) => {
        const ext = (path.extname(file) || '(无扩展名)').toLowerCase()
        const cur = byExt.get(ext) ?? { files: 0, bytes: 0 }
        cur.files++
        cur.bytes += sizes[index]
        byExt.set(ext, cur)
        totalBytes += sizes[index]
        if (ext === '.html') pages++
      })
    }

    return {
      pages,
      totalBytes,
      byExt: [...byExt.entries()]
        .map(([ext, v]) => ({ ext, ...v }))
        .sort((a, b) => b.bytes - a.bytes)
    }
  }
}

// ---------- 旧同步冒烟构建（仅兼容测试；路由改用 VerificationCenter，见 ARCHITECTURE 4.1） ----------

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
 * 旧版同步冒烟测试：写盘后立即跑一次 `vitepress build` 并等结果。
 *
 * 仅保留给 scripts/build.test.ts 和外部兼容调用。配置保存路由已改用
 * `VerificationCenter`（后台队列 + latest wins），不会再调用本函数；
 * 因此这里的 `skipped` 语义不再影响保存安全。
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
