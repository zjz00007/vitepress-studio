/**
 * 后台验证中心：把「配置写盘后的冒烟构建」从请求路径搬到后台任务路径。
 *
 * 设计目标（见 ARCHITECTURE 4.1）：
 * - 保存请求只做校验 / 备份 / 写盘 / 主题同步，立即返回；构建在后台跑；
 * - 验证绝不静默跳过：新保存会取代旧任务（latest wins），而不是像旧 runSmokeTest 那样 skipped；
 * - 结果可恢复：状态落 .vitepress/.studio/verify-state.json，刷新页面 / 重启服务后仍能看到；
 * - 失败可回滚：记录触发本次验证的 backupId，前端可直接调用 /api/backup/restore；
 * - 手动构建与验证共用一个 BuildScheduler，避免同时跑两次构建。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { BuildScheduler, BuildStatus } from './build.js'
import { findWrapper } from './managed.js'
import { planThemeFiles } from './theme.js'
import { findBrokenLinks } from './links.js'
import { readStudioConfig } from './studioConfig.js'
import type {
  StudioConfig,
  VerificationReason,
  VerificationRecord,
  VerificationState,
  VerifyStatusResponse
} from '../shared/types.js'

const VERIFY_TIMEOUT_MS = 240_000
const VERIFY_LOG_TAIL = 40
const HISTORY_LIMIT = 12
/** 保存后稍等一会再构建：连续保存只跑一次；同时给用户留出继续操作的时间 */
const DEBOUNCE_MS = 1_800
/** 去抖最多推迟这么久（用户一直保存时也要保证最终验证） */
const MAX_DEBOUNCE_MS = 10_000

interface PersistedState {
  version: 1
  revision: number
  latest: VerificationRecord | null
  history: VerificationRecord[]
  lastPassedFingerprint: string | null
}

export interface VerificationCommitInput {
  config: StudioConfig
  reason: VerificationReason
  backupId: string | null
  /** 写盘前快速检查的提示（不阻断写入） */
  warnings?: string[]
}

export interface VerificationCenterOptions {
  root: string
  srcDirAbs: string
  vitepressDir: string
  build: BuildScheduler
  onChange?: (status: VerifyStatusResponse) => void
  /** 连续保存的去抖窗口；测试可调小 */
  debounceMs?: number
  /** 去抖最多推迟多久 */
  maxDebounceMs?: number
  /** 单次构建验证超时 */
  timeoutMs?: number
}

/**
 * 写盘前快速检查：只做毫秒级、不会误伤已有问题的提示，不阻断写入。
 * 真正的构建验证由后台任务完成。
 */
export function fastCheckConfig(config: StudioConfig, srcDirAbs: string): string[] {
  const warnings: string[] = []
  if (config.base && !config.base.startsWith('/')) {
    warnings.push('base 通常应以 / 开头，构建验证会给出准确错误')
  }
  try {
    const broken = findBrokenLinks(config, srcDirAbs)
    if (broken.length > 0) {
      const sample = broken
        .slice(0, 3)
        .map((b) => `${b.where} → ${b.link}`)
        .join('；')
      warnings.push(`导航/侧边栏有 ${broken.length} 个链接找不到目标页面：${sample}`)
    }
  } catch {
    /* 快速检查失败不阻断保存，交给后台构建 */
  }
  return warnings
}

export class VerificationCenter {
  private revision = 0
  private latest: VerificationRecord | null = null
  private history: VerificationRecord[] = []
  private lastPassedFingerprint: string | null = null

  private pending: VerificationRecord | null = null
  private active: VerificationRecord | null = null
  private timer: NodeJS.Timeout | null = null
  private batchStartedAt = 0
  private inflight: Promise<void> | null = null
  private disposed = false
  /** 文件系统变动计数：让「同样的配置 + 变了内容」不会被误判为可复用 */
  private contentVersion = 0
  /**
   * 进程内随机盐：状态文件里的 lastPassedFingerprint 不跨进程复用。
   * 服务重启期间可能改过内容，但 watcher 没看到；宁可多跑一次构建，也不拿旧结果冒充通过。
   */
  private readonly instanceSalt = crypto.randomBytes(8).toString('hex')

  private readonly stateFile: string
  private readonly debounceMs: number
  private readonly maxDebounceMs: number
  private readonly timeoutMs: number

  constructor(private opts: VerificationCenterOptions) {
    this.stateFile = path.join(opts.vitepressDir, '.studio', 'verify-state.json')
    this.debounceMs = opts.debounceMs ?? DEBOUNCE_MS
    this.maxDebounceMs = opts.maxDebounceMs ?? MAX_DEBOUNCE_MS
    this.timeoutMs = opts.timeoutMs ?? VERIFY_TIMEOUT_MS
    this.restore()
  }

  /** 写盘 / 新建 / 删除文件后由 SyncWatcher 调用；只影响指纹，不触发构建 */
  noteContentChanged(filePath: string): void {
    // studio.config.json 的内容已经进入指纹；跳过它可以避免每次保存都被自己的 watcher 事件二次失效
    if (path.basename(filePath) === 'studio.config.json') return
    // 构建产物不是源码：VitePress 1.x 会写 .vitepress/.temp（旧版缓存目录），
    // 若把它算进内容版本，每次构建都会让下一次指纹失效，指纹复用永远命中不了。
    const normalized = filePath.replace(/\\/g, '/')
    if (
      // 目录本身（无尾部斜杠）和目录内文件都要忽略
      /\/\.vitepress\/(?:\.temp|cache|dist)(?:\/|$)/.test(normalized) ||
      /\/\.studio(?:\/|$)/.test(normalized)
    ) {
      return
    }
    if (process.env.VP_STUDIO_DEBUG_VERIFY) {
      console.error(`[verify] content changed: ${filePath}`)
    }
    this.contentVersion++
  }

  /**
   * 提交一次验证。返回的 record 已进入 latest（queued / 指纹复用 passed）。
   * 调用方只需把 record 带回前端，不需要等构建。
   */
  commit(input: VerificationCommitInput): VerificationRecord {
    const revision = ++this.revision
    const fingerprint = this.computeFingerprint(input.config)
    if (process.env.VP_STUDIO_DEBUG_VERIFY) {
      console.error(
        `[verify] commit rev=${revision} fingerprint=${fingerprint} contentVersion=${this.contentVersion}`
      )
    }
    const record: VerificationRecord = {
      id: `${revision}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      revision,
      state: 'queued',
      reason: input.reason,
      queuedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      exitCode: null,
      logTail: [],
      backupId: input.backupId,
      fingerprint,
      buildRan: false,
      warnings: input.warnings?.length ? input.warnings : undefined
    }

    // 构建输入完全一致：直接复用上次通过结果，不重复跑构建。
    // 注意先取消仍在排队的旧任务，否则旧任务稍后启动会把 latest 覆盖回旧配置。
    if (fingerprint && fingerprint === this.lastPassedFingerprint) {
      this.cancelTimer()
      this.batchStartedAt = 0
      if (this.pending) {
        this.pending.state = 'superseded'
        this.pending.supersededBy = revision
        this.pending.finishedAt = new Date().toISOString()
        this.upsert(this.pending)
        this.pending = null
      }
      record.state = 'passed'
      record.finishedAt = new Date().toISOString()
      record.durationMs = 0
      record.buildRan = false
      this.push(record)
      return record
    }

    // 尚未开始的排队任务被新保存取代：明确标记，不留下一个永远 queued 的幽灵
    if (this.pending) {
      this.pending.state = 'superseded'
      this.pending.supersededBy = revision
      this.pending.finishedAt = new Date().toISOString()
      this.upsert(this.pending)
      this.pending = null
    }

    this.push(record)
    this.pending = record
    if (!this.batchStartedAt) this.batchStartedAt = Date.now()
    this.schedule()
    return record
  }

  /** 手动构建：如果当前有未验证的提交，让它顺带完成验证，避免双跑 */
  startManual(): BuildStatus {
    // 已有构建在跑：不要取消排队任务的定时器，否则这次保存会永远停在 queued。
    // 让现有构建结束后由后台队列补跑本次验证。
    if (this.build().isRunning()) {
      if (this.pending && this.timer === null && !this.inflight) this.schedule(0)
      return this.build().status()
    }
    this.cancelTimer()

    if (this.pending) {
      const rec = this.pending
      this.pending = null
      void this.begin(rec)
      return this.build().status()
    }

    // 即使上一次验证已经通过，也把这次手动构建纳入验证记录：
    // 否则构建结束后没有 verify-changed 事件，顶栏会永远停在「构建中」。
    // 手动构建没有对应的写盘备份，backupId 用 null，避免 UI 误提供「回滚本次保存」。
    try {
      const disk = readStudioConfig(this.opts.vitepressDir)
      const rec = this.makeManualRecord(disk.config, null)
      this.push(rec)
      void this.begin(rec)
      return this.build().status()
    } catch {
      // studio.config.json 损坏时不要让「构建」按钮 500：直接起构建，让构建日志给出真实错误
      return this.build().start()
    }
  }

  /** 手动重试验证当前磁盘配置（不产生新的用户保存，只重跑构建） */
  retry(): VerifyStatusResponse {
    this.cancelTimer()
    const disk = readStudioConfig(this.opts.vitepressDir)
    const rec = this.makeManualRecord(disk.config, this.latest?.backupId ?? null, 'retry')
    this.push(rec)
    if (this.pending) {
      this.pending.state = 'superseded'
      this.pending.supersededBy = rec.revision
      this.pending.finishedAt = new Date().toISOString()
      this.upsert(this.pending)
    }
    this.pending = rec
    this.batchStartedAt = Date.now()
    this.schedule(0)
    return this.status()
  }

  /**
   * 启动时调用：上次进程退出时遗留的 latest 被降级为 interrupted，说明那次保存
   * 的验证还没做完。重新排队验证当前磁盘配置，避免用户重启后一直看到「验证中断」。
   * 只处理 latest，真实失败 / 超时不自动重试（需要用户看日志决定）。
   */
  resumeInterrupted(): boolean {
    if (this.disposed || this.latest?.state !== 'interrupted') return false
    try {
      this.retry()
      return true
    } catch {
      // studio.config.json 读不到等异常：保留 interrupted 记录，不阻塞启动
      return false
    }
  }

  status(): VerifyStatusResponse {
    return {
      latest: this.latest,
      history: [...this.history],
      running: this.build().isRunning() || this.active?.state === 'running',
      // inflight 且 active 为空：拿到任务但还在等旧构建结束，仍然算「排队中」
      pending:
        Boolean(this.pending) ||
        this.timer !== null ||
        (this.inflight !== null && this.active === null)
    }
  }

  /** 重建上下文 / 服务退出时调用：停掉定时器，后台构建由 BuildScheduler.stop() 负责 */
  dispose(): void {
    this.disposed = true
    this.cancelTimer()
    this.pending = null
  }

  // ---------- 内部 ----------

  private build(): BuildScheduler {
    return this.opts.build
  }

  private makeManualRecord(
    config: StudioConfig,
    backupId: string | null,
    reason: VerificationReason = 'manual'
  ): VerificationRecord {
    const revision = ++this.revision
    return {
      id: `${revision}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      revision,
      state: 'queued',
      reason,
      queuedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      exitCode: null,
      logTail: [],
      backupId,
      fingerprint: this.computeFingerprint(config),
      buildRan: false
    }
  }

  private schedule(delay = this.debounceMs): void {
    if (this.disposed) return
    this.cancelTimer()
    const elapsed = this.batchStartedAt ? Date.now() - this.batchStartedAt : 0
    const wait = Math.max(0, Math.min(delay, this.maxDebounceMs - elapsed))
    this.timer = setTimeout(() => {
      this.timer = null
      this.batchStartedAt = 0
      this.flush()
    }, wait)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  private cancelTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private flush(): void {
    if (this.disposed || this.inflight) return
    this.inflight = this.runQueue().finally(() => {
      this.inflight = null
      if (this.pending && !this.disposed) this.schedule(0)
    })
  }

  private async runQueue(): Promise<void> {
    while (!this.disposed) {
      const rec = this.pending
      if (!rec) return
      this.pending = null

      // 后台已有构建在跑：
      // - 它在本 revision 提交之后启动 → 已经覆盖本次写入，直接等它的结果；
      // - 它启动得更早 → 等它结束再跑自己的，避免两个 vitepress build 抢同一份产物。
      if (this.build().isRunning()) {
        const startedAt = this.build().status().startedAt
        const coversCurrent =
          Boolean(startedAt) && Date.parse(startedAt as string) >= Date.parse(rec.queuedAt)
        if (coversCurrent) {
          await this.observe(rec)
          continue
        }
        await this.waitForBuildStop()
        if (this.disposed) return
      }

      // 等旧构建的这段时间里如果又来了新保存：本次已过期，直接取代，不再为它多跑一次
      const newer = this.pending as VerificationRecord | null
      if (newer) {
        rec.state = 'superseded'
        rec.supersededBy = newer.revision
        rec.finishedAt = new Date().toISOString()
        this.upsert(rec)
        continue
      }
      // 新保存可能已经指纹复用直接 passed（此时 pending 为空，但 revision 已经更大）。
      // 旧任务不能继续跑构建，否则既浪费一次构建，又会把 latest 指回旧记录。
      if (rec.revision < this.revision) {
        rec.state = 'superseded'
        rec.supersededBy = this.revision
        rec.finishedAt = new Date().toISOString()
        this.upsert(rec)
        continue
      }

      // 等构建的这段时间里，可能已经有同指纹的通过结果（例如连续两次保存相同配置）
      if (rec.fingerprint && rec.fingerprint === this.lastPassedFingerprint) {
        this.finishReused(rec)
        continue
      }

      await this.begin(rec)
    }
  }

  private waitForBuildStop(): Promise<void> {
    return (async () => {
      while (!this.disposed && this.build().isRunning()) {
        // waitUntilDone 在超时后仍可能 running；再等一轮，不在这里判定业务结果
        await this.build().waitUntilDone(60_000)
      }
    })()
  }

  /** 观察一个启动于本次提交之后的现有构建（通常是用户手动点的「构建」） */
  private async observe(rec: VerificationRecord): Promise<void> {
    rec.state = 'running'
    rec.startedAt = this.build().status().startedAt
    this.upsert(rec)
    await this.watch(rec)
  }

  private begin(rec: VerificationRecord): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.active = rec
    rec.state = 'running'
    rec.startedAt = new Date().toISOString()
    this.upsert(rec)

    const started = this.build().start()
    // 进程都起不来：立刻失败，不能等超时
    if (!started.running && started.lastResult === false) {
      this.finish(rec, started)
      return Promise.resolve()
    }
    return this.watch(rec)
  }

  private async watch(rec: VerificationRecord): Promise<void> {
    await this.build().waitUntilDone(this.timeoutMs)
    if (this.disposed) return
    const st = this.build().status()
    if (st.running) {
      // 构建进程仍在跑：如实报 timeout，不伪装成通过；下一次保存会在它结束后再排队
      rec.state = 'timeout'
      rec.exitCode = null
      rec.finishedAt = new Date().toISOString()
      rec.durationMs = rec.startedAt ? Date.now() - Date.parse(rec.startedAt) : null
      rec.logTail = st.logs.slice(-VERIFY_LOG_TAIL)
      rec.buildRan = true
      this.finishRecord(rec)
      return
    }
    this.finish(rec, st)
  }

  private finish(rec: VerificationRecord, st: BuildStatus): void {
    rec.state = st.lastResult ? 'passed' : 'failed'
    rec.exitCode = st.exitCode
    rec.finishedAt = new Date().toISOString()
    rec.durationMs = rec.startedAt ? Date.now() - Date.parse(rec.startedAt) : 0
    rec.logTail = st.logs.slice(-VERIFY_LOG_TAIL)
    rec.buildRan = true
    this.finishRecord(rec)
  }

  private finishReused(rec: VerificationRecord): void {
    rec.state = 'passed'
    rec.finishedAt = new Date().toISOString()
    rec.durationMs = 0
    rec.buildRan = false
    this.finishRecord(rec)
  }

  private finishRecord(rec: VerificationRecord): void {
    if (this.active?.id === rec.id) this.active = null
    // 已经有更新的提交：保留真实结果（失败不能被藏起来），只标注被谁取代。
    // 此时不要把旧构建的指纹写成 lastPassedFingerprint，否则会覆盖最新一次保存的复用依据。
    if (this.revision > rec.revision) {
      rec.supersededBy = this.revision
    } else if (rec.state === 'passed' && rec.fingerprint) {
      this.lastPassedFingerprint = rec.fingerprint
    }
    this.upsert(rec)
  }

  private push(rec: VerificationRecord): void {
    this.history.unshift(rec)
    this.trimHistory()
    this.latest = rec
    this.persist()
    this.emit()
  }

  private upsert(rec: VerificationRecord): void {
    const index = this.history.findIndex((it) => it.id === rec.id)
    if (index >= 0) this.history[index] = rec
    else this.history.unshift(rec)
    this.trimHistory()
    this.latest = this.history[0] ?? null
    this.persist()
    this.emit()
  }

  private trimHistory(): void {
    this.history = this.history
      .sort((a, b) => b.revision - a.revision)
      .slice(0, HISTORY_LIMIT)
  }

  private emit(): void {
    try {
      this.opts.onChange?.(this.status())
    } catch {
      /* 通知失败不影响验证 */
    }
  }

  // ---------- 指纹 / 持久化 ----------

  /**
   * 构建输入指纹：配置、原生 config、托管包装、生成态主题文件、用户主题目录、内容版本。
   * 只用于「完全没变就不重复构建」的优化，不参与正确性判定。
   */
  private computeFingerprint(config: StudioConfig): string {
    const hash = crypto.createHash('sha1')
    hash.update('vp-studio-verify-v1\0')
    hash.update(this.instanceSalt)
    hash.update('\0')
    hash.update(String(this.contentVersion))
    // 配置对象本身也进指纹：studio.config.json 的落盘/读取时序不应成为复用依据的缺口
    hash.update('\0config\0')
    hash.update(crypto.createHash('sha1').update(JSON.stringify(config)).digest('hex'))

    const vpDir = this.opts.vitepressDir
    const candidates = [
      path.join(vpDir, 'studio.config.json'),
      path.join(vpDir, 'config.js'),
      path.join(vpDir, 'config.ts'),
      path.join(vpDir, 'config.mjs'),
      path.join(vpDir, 'config.mts'),
      path.join(vpDir, 'config.json'),
      path.join(vpDir, 'theme-user.ts'),
      path.join(vpDir, 'theme-user.mts'),
      path.join(vpDir, 'theme-user.js'),
      path.join(vpDir, 'theme-user.mjs')
    ]
    const wrapper = findWrapper(vpDir)
    if (wrapper) candidates.push(wrapper)

    for (const file of candidates) {
      try {
        if (!fs.existsSync(file)) continue
        hash.update(path.relative(this.opts.root, file).replace(/\\/g, '/'))
        hash.update('\0')
        hash.update(crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex'))
      } catch {
        /* 读不到的文件不参与指纹 */
      }
    }

    try {
      const plan = planThemeFiles(vpDir, config)
      for (const [rel, content] of plan.files) {
        hash.update(rel)
        hash.update('\0')
        hash.update(crypto.createHash('sha1').update(content).digest('hex'))
      }
      if (plan.injectCss) hash.update('inject-css\0' + plan.injectCss)
    } catch {
      /* 主题规划失败时保持保守：仍允许构建验证 */
      hash.update('theme-plan-failed')
    }

    hash.update(this.hashTree(path.join(vpDir, 'theme'), 0))
    return hash.digest('hex')
  }

  /** 用户主题目录的轻量指纹：路径 + 大小 + mtime，不读大文件内容 */
  private hashTree(dir: string, depth: number): string {
    if (depth > 6) return ''
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return ''
    }
    const parts: string[] = []
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      try {
        if (entry.isDirectory()) {
          parts.push(`${entry.name}/`, this.hashTree(full, depth + 1))
        } else if (entry.isFile()) {
          const st = fs.statSync(full)
          parts.push(`${entry.name}:${st.size}:${Math.trunc(st.mtimeMs)}`)
        }
      } catch {
        /* 忽略读不到的文件 */
      }
    }
    return parts.join('|')
  }

  private restore(): void {
    try {
      const raw = fs.readFileSync(this.stateFile, 'utf-8')
      const parsed = JSON.parse(raw) as PersistedState
      if (parsed?.version !== 1) return
      if (Number.isFinite(parsed.revision)) this.revision = parsed.revision
      this.lastPassedFingerprint = parsed.lastPassedFingerprint ?? null
      this.history = Array.isArray(parsed.history) ? parsed.history.slice(0, HISTORY_LIMIT) : []
      if (parsed.latest && !this.history.some((it) => it.id === parsed.latest?.id)) {
        this.history.unshift(parsed.latest)
      }
      this.trimHistory()
      this.latest = this.history[0] ?? null
      // 重启 / 崩溃时构建进程已经没了：running/queued 必须如实降级，绝不能显示「通过」。
      // 历史里可能还留着被崩溃截断的旧任务，一并降级，避免 UI 永远显示「等待验证」。
      let changed = false
      for (const rec of this.history) {
        if (rec.state !== 'running' && rec.state !== 'queued') continue
        rec.state = 'interrupted'
        rec.finishedAt = new Date().toISOString()
        rec.durationMs = rec.startedAt ? Date.now() - Date.parse(rec.startedAt) : null
        changed = true
      }
      if (changed) {
        this.latest = this.history[0] ?? null
        this.persist()
      }
    } catch {
      /* 没有状态文件或已损坏：从空状态开始 */
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true })
      const data: PersistedState = {
        version: 1,
        revision: this.revision,
        latest: this.latest,
        history: this.history,
        lastPassedFingerprint: this.lastPassedFingerprint
      }
      fs.writeFileSync(this.stateFile, JSON.stringify(data, null, 2), 'utf-8')
    } catch {
      /* 状态文件失败不影响验证本身 */
    }
  }
}
