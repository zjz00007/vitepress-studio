/**
 * 项目依赖可视化安装（老项目缺 node_modules 时一键执行包管理器 install）。
 *
 * 与可选依赖（COS/OSS SDK，装到 Studio 用户目录）的区别：
 * - 这里装的是站点项目自己的依赖，cwd 固定项目根，会生成 node_modules 并可能更新锁文件；
 * - 必须由用户显式点击触发，不自动执行；服务端模式下仅管理员可用；
 * - 只执行 install，不修改 package.json；缺 vitepress 声明时直接给出可读错误；
 * - 安装成功后预览 / 构建即可解析到本地 vitepress，不再静默回退 npx 拉最新版。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { ProjectDepsStatusResponse, ProjectPackageManager } from '../shared/types.js'
import { detectPackageManager } from './project.js'
import { childEnv, spawnSafe } from './shell.js'

/** 预览 / 构建在本地缺 vitepress 时的统一提示（不再回退 npx） */
export const PROJECT_DEPS_MISSING_MESSAGE =
  '未找到本地 vitepress 依赖（node_modules/vitepress 不存在）。请先通过 Studio 顶部的「可视化安装依赖」安装项目依赖后再试。'

const MANAGERS: readonly ProjectPackageManager[] = ['npm', 'pnpm', 'yarn', 'bun']
const MAX_LOG_LINES = 800
const INSTALL_TIMEOUT = 600_000
const PROBE_TIMEOUT = 8_000
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g

function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '')
}

/** 项目根 node_modules/vitepress 是否已安装（与 detectProject.dependenciesReady 同口径） */
export function hasInstalledVitePress(root: string): boolean {
  return fs.existsSync(path.join(path.resolve(root), 'node_modules', 'vitepress', 'package.json'))
}

function readInstalledVersion(root: string): string | null {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(path.resolve(root), 'node_modules', 'vitepress', 'package.json'), 'utf-8')
    ) as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : null
  } catch {
    return null
  }
}

function checkVitePressDeclared(root: string): { ok: boolean; reason: string | null } {
  const pkgPath = path.join(path.resolve(root), 'package.json')
  if (!fs.existsSync(pkgPath)) {
    return { ok: false, reason: '未找到 package.json，无法安装项目依赖' }
  }
  let pkg: Record<string, unknown>
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as Record<string, unknown>
  } catch (e) {
    return { ok: false, reason: `package.json 解析失败：${(e as Error).message}` }
  }
  const deps = {
    ...((pkg.dependencies as Record<string, unknown> | undefined) ?? {}),
    ...((pkg.devDependencies as Record<string, unknown> | undefined) ?? {})
  }
  if (!('vitepress' in deps)) {
    return { ok: false, reason: 'package.json 未声明 vitepress 依赖，请先补齐依赖声明后再安装' }
  }
  return { ok: true, reason: null }
}

export function installCommandFor(pm: ProjectPackageManager): {
  cmd: string
  args: string[]
  display: string
} {
  if (pm === 'npm') {
    const args = ['install', '--no-audit', '--no-fund']
    return { cmd: 'npm', args, display: `npm ${args.join(' ')}` }
  }
  return { cmd: pm, args: ['install'], display: `${pm} install` }
}

export interface ProjectDepsRunnerOptions {
  /** 安装成功后的回调（index.ts 用来刷新项目探测结果） */
  onInstalled?: () => void
}

export class ProjectDepsRunner {
  private logs: string[] = []
  private commands: string[] = []
  private running = false
  private result: boolean | null = null
  private error: string | null = null
  private startedAt: string | null = null
  private finishedAt: string | null = null
  private child: ChildProcess | null = null

  constructor(
    private readonly root: string,
    private readonly opts: ProjectDepsRunnerOptions = {}
  ) {}

  private preferredManager(): ProjectPackageManager {
    const detected = detectPackageManager(this.root)
    return detected === 'unknown' ? 'npm' : detected
  }

  status(): ProjectDepsStatusResponse {
    const pm = this.preferredManager()
    const declared = checkVitePressDeclared(this.root)
    return {
      installed: hasInstalledVitePress(this.root),
      declared: declared.ok,
      packageManager: pm,
      command: installCommandFor(pm).display,
      running: this.running,
      logs: this.logs.slice(-MAX_LOG_LINES),
      commands: [...this.commands],
      result: this.result,
      error: this.error,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt
    }
  }

  /** 启动安装（不等待完成，前端轮询 status）；已安装 / 未声明时立即返回状态 */
  install(): ProjectDepsStatusResponse {
    if (this.running) return this.status()

    this.logs = []
    this.commands = []
    this.result = null
    this.error = null
    this.startedAt = new Date().toISOString()
    this.finishedAt = null

    if (hasInstalledVitePress(this.root)) {
      this.result = true
      this.running = false
      this.finishedAt = this.startedAt
      this.pushLog('已检测到 node_modules/vitepress，项目依赖已就绪，无需重复安装')
      return this.status()
    }

    const declared = checkVitePressDeclared(this.root)
    if (!declared.ok) {
      this.fail(declared.reason ?? 'package.json 未声明 vitepress 依赖，无法自动安装')
      this.finishedAt = new Date().toISOString()
      return this.status()
    }

    this.running = true
    void this.run()
    return this.status()
  }

  private pushLog(line: string): void {
    for (const l of line.split(/\r?\n/)) {
      const clean = stripAnsi(l)
      if (clean.trim()) this.logs.push(clean)
    }
    if (this.logs.length > MAX_LOG_LINES * 2) this.logs = this.logs.slice(-MAX_LOG_LINES)
  }

  private fail(message: string): void {
    this.result = false
    this.error = message
    this.pushLog(message)
  }

  private killChild(child: ChildProcess): void {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else {
      child.kill('SIGKILL')
    }
  }

  /** 探测包管理器是否可用，返回版本号；不可用返回 null */
  private probeVersion(cmd: ProjectPackageManager): Promise<string | null> {
    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        child = spawnSafe(cmd, ['--version'], { cwd: this.root, windowsHide: true, env: childEnv() })
      } catch {
        resolve(null)
        return
      }
      let out = ''
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const done = (value: string | null): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve(value)
      }
      child.stdout?.on('data', (c: Buffer) => (out += c.toString()))
      child.stderr?.on('data', (c: Buffer) => (out += c.toString()))
      timer = setTimeout(() => {
        this.killChild(child)
        done(null)
      }, PROBE_TIMEOUT)
      child.on('error', () => done(null))
      child.on('exit', (code) => {
        done(code === 0 ? out.trim().split(/\r?\n/)[0] || 'unknown' : null)
      })
    })
  }

  /** 并行探测：优先项目推断的包管理器，不可用则依次回退其它 */
  private async pickManager(
    preferred: ProjectPackageManager
  ): Promise<{ pm: ProjectPackageManager; version: string | null } | null> {
    const order = [preferred, ...MANAGERS.filter((m) => m !== preferred)]
    const probed = await Promise.all(
      order.map(async (pm) => ({ pm, version: await this.probeVersion(pm) }))
    )
    return probed.find((r) => r.version !== null) ?? null
  }

  /** 执行安装命令：流式日志（按行缓冲 + UTF-8 解码）、超时终止进程树，返回退出码（-1 = 启动失败/超时） */
  private exec(cmd: string, args: string[], display: string): Promise<number> {
    this.commands.push(display)
    this.pushLog(`$ ${display}`)
    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        // Windows 上 npm/pnpm 等是 .cmd，必须经 shell；spawnSafe 内部处理转义与 DEP0190 规避
        child = spawnSafe(cmd, args, { cwd: this.root, windowsHide: true, env: childEnv() })
      } catch (e) {
        this.pushLog(`命令启动失败: ${(e as Error).message}`)
        resolve(-1)
        return
      }
      this.child = child
      const decoder = new StringDecoder('utf8')
      let pending = ''
      const append = (chunk: Buffer): void => {
        pending += decoder.write(chunk)
        const lines = pending.split(/\r?\n/)
        pending = lines.pop() ?? ''
        for (const line of lines) this.pushLog(line)
      }
      child.stdout?.on('data', append)
      child.stderr?.on('data', append)
      const timer = setTimeout(() => {
        this.pushLog('（安装超时，已终止进程）')
        this.killChild(child)
      }, INSTALL_TIMEOUT)

      let settled = false
      const finish = (code: number, error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        pending += decoder.end()
        if (pending.trim()) this.pushLog(pending)
        if (error) this.pushLog(`命令启动失败: ${error.message}`)
        if (this.child === child) this.child = null
        resolve(error ? -1 : code)
      }
      child.on('error', (e) => finish(-1, e))
      child.on('exit', (code) => finish(code ?? -1))
    })
  }

  private async run(): Promise<void> {
    try {
      const preferred = this.preferredManager()
      this.pushLog(`项目目录：${path.resolve(this.root)}`)
      const picked = await this.pickManager(preferred)
      if (!picked) {
        this.fail('未找到可用的包管理器（npm / pnpm / yarn / bun），请先安装 Node.js 或对应包管理器后重试')
        return
      }
      const { pm, version } = picked
      if (pm !== preferred) {
        this.pushLog(`未找到 ${preferred}，已改用 ${pm}${version && version !== 'unknown' ? `（${version}）` : ''}`)
      } else {
        this.pushLog(`使用 ${pm}${version && version !== 'unknown' ? `（${version}）` : ''} 安装项目依赖`)
      }

      const spec = installCommandFor(pm)
      const code = await this.exec(spec.cmd, spec.args, spec.display)
      if (code !== 0) {
        this.fail(`项目依赖安装失败（退出码 ${code}），请查看上方日志后重试`)
        return
      }
      if (!hasInstalledVitePress(this.root)) {
        this.fail('安装命令已结束，但仍未找到 node_modules/vitepress，请查看上方日志确认 vitepress 是否安装成功')
        return
      }

      this.result = true
      this.error = null
      const installedVersion = readInstalledVersion(this.root)
      this.pushLog(`项目依赖安装成功（vitepress${installedVersion ? ` v${installedVersion}` : ''}）`)
      this.opts.onInstalled?.()
    } catch (e) {
      this.fail(`安装异常：${(e as Error).message}`)
    } finally {
      this.running = false
      this.finishedAt = new Date().toISOString()
    }
  }
}
