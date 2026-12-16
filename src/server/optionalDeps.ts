/**
 * 可选依赖（腾讯云 COS SDK / 阿里云 OSS SDK）的解析、加载与可视化安装。
 *
 * 背景：云存储 SDK 体积大、只有启用对应后端时才需要，所以不放进 Studio 主依赖；
 * 之前缺 SDK 时只能让用户自己去项目里执行 `npm i ...`。这里提供和初始化向导
 * 同一套「服务端子进程执行 + 前端轮询日志」的可视化安装能力。
 *
 * 安装位置：`%USERPROFILE%\.vitepress-studio\deps`（可用 VP_STUDIO_HOME 覆盖），
 * 跟工具级设置一样「跟人走、不跟项目走」：不修改站点项目的 package.json、
 * 不污染 git；npx / 全局安装 / 本地安装三种启动方式都能解析到。
 *
 * 解析顺序（先命中先用）：
 *   1. studio —— Studio 自身 node_modules（本地依赖安装、源码开发时 npm i 在这里）；
 *   2. project —— 站点项目 node_modules（兼容旧文档里「在项目里 npm i」的手工装法）；
 *   3. home    —— Studio 用户目录 deps/node_modules（可视化安装的落点）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type {
  DependencyStatusResponse,
  OptionalDependencyId,
  OptionalDependencyInfo
} from '../shared/types.js'
import { childEnv, spawnSafe } from './shell.js'
import { studioHomeDir } from './settings.js'

export interface OptionalDependencyMeta {
  id: OptionalDependencyId
  packageName: string
  label: string
}

export const OPTIONAL_DEPENDENCIES: Record<OptionalDependencyId, OptionalDependencyMeta> = {
  cos: { id: 'cos', packageName: 'cos-nodejs-sdk-v5', label: '腾讯云 COS SDK' },
  oss: { id: 'oss', packageName: 'ali-oss', label: '阿里云 OSS SDK' }
}

export const OPTIONAL_DEPENDENCY_IDS = Object.keys(OPTIONAL_DEPENDENCIES) as OptionalDependencyId[]

export type DependencyLocation = 'studio' | 'project' | 'home'

export interface ResolvedDependency {
  entryPath: string
  packageJsonPath: string | null
  version: string | null
  location: DependencyLocation
}

/** 可选依赖缺失：provider 层捕获后转成 501 并保留安装指引文案 */
export class OptionalDependencyMissingError extends Error {
  constructor(public readonly meta: OptionalDependencyMeta) {
    super(
      `未安装可选依赖 ${meta.packageName}。请在「媒体资源 → 存储设置」中点击「一键安装」完成可视化安装，或切回本地存储。`
    )
    this.name = 'OptionalDependencyMissingError'
  }
}

export function isOptionalDependencyId(v: unknown): v is OptionalDependencyId {
  return v === 'cos' || v === 'oss'
}

export function optionalDependencyIdForProvider(provider: string): OptionalDependencyId | null {
  return provider === 'cos' || provider === 'oss' ? provider : null
}

/** Studio 用户目录下的依赖安装落点（不写站点项目） */
export function studioDepsDir(): string {
  return path.join(studioHomeDir(), 'deps')
}

function resolveFrom(
  baseFile: string,
  packageName: string
): { entryPath: string; packageJsonPath: string | null; version: string | null } | null {
  let req: NodeRequire
  try {
    req = createRequire(baseFile)
  } catch {
    return null
  }
  let entryPath: string
  try {
    entryPath = req.resolve(packageName)
  } catch {
    return null
  }
  let packageJsonPath: string | null = null
  let version: string | null = null
  try {
    packageJsonPath = req.resolve(`${packageName}/package.json`)
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8')) as { version?: unknown }
    if (typeof pkg.version === 'string') version = pkg.version
  } catch {
    /* 有些包的 exports 不暴露 package.json：版本留空，不影响加载 */
  }
  return { entryPath, packageJsonPath, version }
}

/** 查找可选依赖当前能否被加载，以及来自哪个位置 */
export function resolveOptionalDependency(
  id: OptionalDependencyId,
  projectRoot?: string
): ResolvedDependency | null {
  const { packageName } = OPTIONAL_DEPENDENCIES[id]
  const candidates: Array<{ baseFile: string; location: DependencyLocation }> = [
    { baseFile: fileURLToPath(import.meta.url), location: 'studio' }
  ]
  if (projectRoot) {
    candidates.push({
      baseFile: path.join(path.resolve(projectRoot), 'package.json'),
      location: 'project'
    })
  }
  candidates.push({
    baseFile: path.join(studioDepsDir(), 'package.json'),
    location: 'home'
  })

  for (const candidate of candidates) {
    const hit = resolveFrom(candidate.baseFile, packageName)
    if (hit) return { ...hit, location: candidate.location }
  }
  return null
}

/**
 * 动态 import 可选依赖，返回 commonjs 互操作后的「导出主体」
 * （cos-nodejs-sdk-v5 与 ali-oss 都是 CJS：module.exports 即构造函数/类）。
 */
export async function importOptionalDependency(
  id: OptionalDependencyId,
  projectRoot?: string
): Promise<any> {
  const meta = OPTIONAL_DEPENDENCIES[id]
  const hit = resolveOptionalDependency(id, projectRoot)
  if (!hit) throw new OptionalDependencyMissingError(meta)
  const mod = await import(pathToFileURL(hit.entryPath).href)
  return (mod as { default?: unknown })?.default ?? mod
}

// ---------- 可视化安装（子进程 + 日志缓冲） ----------

const MAX_LOG_LINES = 800
const INSTALL_TIMEOUT = 300_000
const PROBE_TIMEOUT = 8_000
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g

function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '')
}

type InstallPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

function installArgsFor(pm: InstallPackageManager, packageName: string): string[] {
  if (pm === 'npm') return ['install', packageName, '--no-audit', '--no-fund', '--save']
  // pnpm / yarn / bun 统一 add
  return ['add', packageName]
}

export interface OptionalDepsInstallerOptions {
  /** 站点项目根（用于兼容解析项目 node_modules 里的旧装法） */
  projectRoot?: string
  /** 安装成功后回调（路由层用它重建图片 provider，让下一次测试/上传立即用上新 SDK） */
  onInstalled?: (id: OptionalDependencyId) => void
}

export class OptionalDepsInstaller {
  private logs: string[] = []
  private commands: string[] = []
  private running = false
  private activeId: OptionalDependencyId | null = null
  private result: boolean | null = null
  private error: string | null = null
  private startedAt: string | null = null
  private finishedAt: string | null = null
  private child: ChildProcess | null = null
  private lastResults = new Map<OptionalDependencyId, { result: 'ok' | 'failed'; error?: string }>()

  constructor(private readonly opts: OptionalDepsInstallerOptions = {}) {}

  private list(): OptionalDependencyInfo[] {
    return OPTIONAL_DEPENDENCY_IDS.map((id) => {
      const meta = OPTIONAL_DEPENDENCIES[id]
      const hit = resolveOptionalDependency(id, this.opts.projectRoot)
      const last = this.lastResults.get(id)
      return {
        id,
        packageName: meta.packageName,
        label: meta.label,
        installed: Boolean(hit),
        location: hit?.location ?? null,
        version: hit?.version ?? null,
        installing: this.running && this.activeId === id,
        lastResult: last?.result ?? null,
        lastError: last?.error ?? null
      }
    })
  }

  status(): DependencyStatusResponse {
    return {
      deps: this.list(),
      install: {
        running: this.running,
        id: this.activeId,
        logs: this.logs.slice(-MAX_LOG_LINES),
        commands: [...this.commands],
        result: this.result,
        error: this.error,
        startedAt: this.startedAt,
        finishedAt: this.finishedAt
      }
    }
  }

  /** 启动安装（不等待完成，前端轮询 /api/deps/status）；已在运行则返回当前状态 */
  install(id: OptionalDependencyId): DependencyStatusResponse {
    const meta = OPTIONAL_DEPENDENCIES[id]
    if (!meta) throw new Error(`未知的可选依赖: ${String(id)}`)
    if (this.running) return this.status()

    this.logs = []
    this.commands = []
    this.activeId = id
    this.error = null
    this.startedAt = new Date().toISOString()
    this.finishedAt = null

    const existing = resolveOptionalDependency(id, this.opts.projectRoot)
    if (existing) {
      this.result = true
      this.running = false
      this.finishedAt = this.startedAt
      this.pushLog(`已检测到 ${meta.packageName}，无需重复安装`)
      return this.status()
    }

    this.result = null
    this.running = true
    void this.run(id)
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
    if (this.activeId) {
      this.lastResults.set(this.activeId, { result: 'failed', error: message })
    }
    this.pushLog(message)
  }

  private killChild(child: ChildProcess): void {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else {
      child.kill('SIGKILL')
    }
  }

  /** 依次探测包管理器（npm 随 Node 自带，放第一位）；都不可用返回 null */
  private async pickPackageManager(depsDir: string): Promise<InstallPackageManager | null> {
    const managers: InstallPackageManager[] = ['npm', 'pnpm', 'yarn', 'bun']
    const results = await Promise.all(
      managers.map(async (name) => ({ name, ok: await this.probeManager(name, depsDir) }))
    )
    return results.find((r) => r.ok)?.name ?? null
  }

  private probeManager(cmd: string, cwd: string): Promise<boolean> {
    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        child = spawnSafe(cmd, ['--version'], { cwd, windowsHide: true, env: childEnv() })
      } catch {
        resolve(false)
        return
      }
      const timer = setTimeout(() => {
        this.killChild(child)
        resolve(false)
      }, PROBE_TIMEOUT)
      child.on('error', () => {
        clearTimeout(timer)
        resolve(false)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        resolve(code === 0)
      })
    })
  }

  private execInstall(
    pm: InstallPackageManager,
    args: string[],
    display: string,
    cwd: string
  ): Promise<number> {
    this.commands.push(display)
    this.pushLog(`$ ${display}`)
    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        child = spawnSafe(pm, args, {
          cwd,
          windowsHide: true,
          env: childEnv()
        })
      } catch (e) {
        this.pushLog(`命令启动失败: ${(e as Error).message}`)
        resolve(-1)
        return
      }
      this.child = child
      const append = (chunk: Buffer): void => this.pushLog(chunk.toString())
      child.stdout?.on('data', append)
      child.stderr?.on('data', append)
      const timer = setTimeout(() => {
        this.pushLog('（安装超时，已终止进程）')
        this.killChild(child)
      }, INSTALL_TIMEOUT)
      child.on('error', (e) => {
        clearTimeout(timer)
        this.pushLog(`命令启动失败: ${e.message}`)
        if (this.child === child) this.child = null
        resolve(-1)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (this.child === child) this.child = null
        resolve(code ?? -1)
      })
    })
  }

  private async run(id: OptionalDependencyId): Promise<void> {
    const meta = OPTIONAL_DEPENDENCIES[id]
    try {
      const depsDir = studioDepsDir()
      fs.mkdirSync(depsDir, { recursive: true })
      const pkgPath = path.join(depsDir, 'package.json')
      if (!fs.existsSync(pkgPath)) {
        fs.writeFileSync(
          pkgPath,
          JSON.stringify({ name: 'vitepress-studio-deps', private: true }, null, 2) + '\n',
          'utf-8'
        )
      }
      this.pushLog(`安装目录：${depsDir}（Studio 用户目录，不修改站点项目）`)

      const pm = await this.pickPackageManager(depsDir)
      if (!pm) {
        this.fail('未找到可用的包管理器（npm / pnpm / yarn / bun），请先安装 Node.js 或包管理器后重试')
        return
      }
      const args = installArgsFor(pm, meta.packageName)
      const code = await this.execInstall(pm, args, `${pm} ${args.join(' ')}`, depsDir)
      if (code !== 0) {
        this.fail(`${meta.label} 安装失败（退出码 ${code}），请查看上方日志后重试`)
        return
      }

      const hit = resolveOptionalDependency(id, this.opts.projectRoot)
      if (!hit) {
        this.fail(`安装命令已结束，但仍无法加载 ${meta.packageName}，请查看上方日志`)
        return
      }
      this.result = true
      this.error = null
      this.lastResults.set(id, { result: 'ok' })
      this.pushLog(
        `${meta.label} 安装成功（${meta.packageName}${hit.version ? ` v${hit.version}` : ''}）`
      )
      this.opts.onInstalled?.(id)
    } catch (e) {
      this.fail(`安装异常: ${(e as Error).message}`)
    } finally {
      this.running = false
      this.finishedAt = new Date().toISOString()
    }
  }
}
