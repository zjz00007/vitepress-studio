/**
 * 初始化向导执行器：在空目录用官方命令搭建 VitePress 项目。
 *
 * 命令序列全部使用官方文档命令并在日志原文展示（信任感）：
 *   1. <pm> init -y            （无 package.json 时）
 *   2. <pm> add -D vitepress   （官方安装命令）
 *   3. vitepress init <dir>    （官方脚手架，stdin 自动应答交互提示）
 *
 * 官方 init 是为人类交互设计的（prompts 库），脚本化应答存在不确定性：
 * 执行后必须验证产物（<dir>/.vitepress/config.*），失败则降级为
 * 按官方模板（node_modules/vitepress/template，init 渲染的就是它）复刻搭建。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { childEnv, spawnSafe } from './shell.js'
import type {
  PackageManagerInfo,
  SetupEnvResponse,
  SetupOptions,
  SetupPhase,
  SetupStatusResponse
} from '../shared/types.js'

const PKG_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const
const INIT_TIMEOUT = 60_000
const INSTALL_TIMEOUT = 600_000
const PKG_INIT_TIMEOUT = 60_000
const MAX_LOG_LINES = 800

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g

function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '')
}

export class SetupRunner {
  private logs: string[] = []
  private commands: string[] = []
  private phase: SetupPhase = 'idle'
  private running = false
  private result: boolean | null = null
  private fallbackUsed = false
  private startedAt: string | null = null
  private finishedAt: string | null = null
  private child: ChildProcess | null = null

  constructor(private root: string) {}

  status(): SetupStatusResponse {
    return {
      phase: this.phase,
      running: this.running,
      logs: this.logs.slice(-MAX_LOG_LINES),
      commands: [...this.commands],
      result: this.result,
      fallbackUsed: this.fallbackUsed,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt
    }
  }

  /** 环境自检：Node 版本、包管理器可用性、当前目录状态 */
  async checkEnv(): Promise<SetupEnvResponse> {
    const nodeVersion = process.versions.node
    const nodeOk = Number.parseInt(nodeVersion.split('.')[0], 10) >= 20
    // 并行探测：串行时每个包管理器最坏等 8s，四个就是半分钟，用户只看到「正在检测…」
    const managers: PackageManagerInfo[] = await Promise.all(
      PKG_MANAGERS.map(async (name) => ({ name, version: await this.probeVersion(name) }))
    )
    const hasPackageJson = fs.existsSync(path.join(this.root, 'package.json'))
    const hasVitePress = fs.existsSync(path.join(this.root, 'node_modules', 'vitepress', 'package.json'))
    return { nodeOk, nodeVersion, managers, hasPackageJson, hasVitePress }
  }

  private probeVersion(cmd: string): Promise<string | null> {
    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        // Windows 上 npm/pnpm 等是 .cmd，必须经 shell；用单字符串形式避免 DEP0190
        child = spawnSafe(cmd, ['--version'], { cwd: this.root, windowsHide: true })
      } catch {
        resolve(null)
        return
      }
      let out = ''
      child.stdout?.on('data', (c: Buffer) => (out += c.toString()))
      child.stderr?.on('data', (c: Buffer) => (out += c.toString()))
      const timer = setTimeout(() => {
        child.kill()
        resolve(null)
      }, 8000)
      child.on('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        resolve(code === 0 ? out.trim().split(/\r?\n/)[0] ?? null : null)
      })
    })
  }

  /** 启动搭建流程（不等待完成，前端轮询 status） */
  start(opts: SetupOptions): SetupStatusResponse {
    if (this.running) return this.status()
    this.logs = []
    this.commands = []
    this.result = null
    this.fallbackUsed = false
    this.startedAt = new Date().toISOString()
    this.finishedAt = null
    this.phase = 'init-pkg'
    this.running = true
    void this.run(opts)
    return this.status()
  }

  private pushLog(line: string): void {
    for (const l of line.split(/\r?\n/)) {
      const clean = stripAnsi(l)
      if (clean.trim()) this.logs.push(clean)
    }
    if (this.logs.length > MAX_LOG_LINES * 2) this.logs = this.logs.slice(-MAX_LOG_LINES)
  }

  /** 执行一条命令：日志记录原文，合并 stdout/stderr，返回退出码（-1 = 启动失败/超时） */
  private exec(cmd: string, args: string[], display: string, timeout: number, stdinData?: string): Promise<number> {
    this.commands.push(display)
    this.pushLog(`$ ${display}`)
    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        // spawnSafe：Windows 的 npm/npx 等 .cmd 必须经 shell，此时用单字符串拼接
        // （规避 DEP0190「args + shell:true」弃用警告）；node 直调则保持 args 数组 +
        // shell:false，避免带空格的可执行路径被 cmd 截断。
        child = spawnSafe(cmd, args, {
          cwd: this.root,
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
      if (stdinData !== undefined && child.stdin) {
        child.stdin.write(stdinData)
        child.stdin.end()
      }
      const timer = setTimeout(() => {
        this.pushLog('（超时，终止进程）')
        this.killChild(child)
      }, timeout)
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

  private killChild(child: ChildProcess): void {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else {
      child.kill('SIGKILL')
    }
  }

  private async run(opts: SetupOptions): Promise<void> {
    try {
      fs.mkdirSync(this.root, { recursive: true })
      const pm = opts.packageManager
      const siteDir = (opts.siteDir || '.').replace(/^\.?\/+/, '').replace(/\/+$/, '') || '.'
      // 本次是否由向导新建了 package.json（决定能否清理 npm init -y 的噪音字段）
      let createdPkg = false

      // 1. package.json
      this.phase = 'init-pkg'
      if (!fs.existsSync(path.join(this.root, 'package.json'))) {
        createdPkg = true
        const code = await this.exec(pm, ['init', '-y'], `${pm} init -y`, PKG_INIT_TIMEOUT)
        if (!fs.existsSync(path.join(this.root, 'package.json'))) {
          // 兜底：直接写最小 package.json（内容等价于 init -y 的核心字段）
          this.pushLog(`${pm} init 未生成 package.json，已写入最小 package.json`)
          fs.writeFileSync(
            path.join(this.root, 'package.json'),
            JSON.stringify({ name: path.basename(this.root) || 'vitepress-site', version: '1.0.0', private: true }, null, 2) + '\n',
            'utf-8'
          )
        }
        if (code === -1) this.pushLog('（package.json 初始化命令异常，已继续）')
      } else {
        this.pushLog('已存在 package.json，跳过初始化')
      }

      // 2. 安装 vitepress（官方安装命令）
      this.phase = 'installing'
      if (fs.existsSync(path.join(this.root, 'node_modules', 'vitepress', 'package.json'))) {
        this.pushLog('已检测到本地 vitepress，跳过安装')
      } else {
        const code = await this.exec(pm, ['add', '-D', 'vitepress'], `${pm} add -D vitepress`, INSTALL_TIMEOUT)
        if (code !== 0 || !fs.existsSync(path.join(this.root, 'node_modules', 'vitepress', 'package.json'))) {
          this.fail(`vitepress 安装失败（退出码 ${code}），请检查网络后重试`)
          return
        }
      }

      // 3. 官方脚手架：vitepress init <siteDir>，stdin 按表单应答
      this.phase = 'scaffolding'
      const initArgs = ['init']
      if (siteDir !== '.') initArgs.push(siteDir)
      const binJs = this.resolveVitepressBin()
      const display = binJs
        ? `npx vitepress init${siteDir !== '.' ? ' ' + siteDir : ''}`
        : 'npx vitepress init'
      const answers = this.buildInitAnswers(opts)
      if (binJs) {
        await this.exec(process.execPath, [binJs, ...initArgs], display, INIT_TIMEOUT, answers)
      } else {
        await this.exec('npx', ['vitepress', ...initArgs], display, INIT_TIMEOUT, answers)
      }

      // 4. 产物验证：官方 init 是交互式 prompts，脚本化应答不保证可靠
      if (!this.hasScaffolded(siteDir)) {
        this.fallbackUsed = true
        this.pushLog('官方 init 未能自动应答交互提示，已降级：按官方模板（vitepress 包内 template 目录）完成搭建')
        try {
          this.scaffoldFromTemplate(opts, siteDir)
        } catch (e) {
          this.fail(`模板搭建失败: ${(e as Error).message}`)
          return
        }
        if (!this.hasScaffolded(siteDir)) {
          this.fail('搭建完成但校验未通过，请查看日志')
          return
        }
      }

      // 5. 收尾 package.json：清理 npm init -y 噪音、补齐 docs:* 脚本
      this.finalizePackageJson(siteDir, createdPkg)

      this.phase = 'done'
      this.result = true
      this.pushLog('VitePress 项目搭建完成！')
    } catch (e) {
      this.fail(`初始化异常: ${(e as Error).message}`)
    } finally {
      this.running = false
      this.finishedAt = new Date().toISOString()
    }
  }

  private fail(message: string): void {
    this.phase = 'failed'
    this.result = false
    this.pushLog(message)
  }

  private resolveVitepressBin(): string | null {
    try {
      const req = createRequire(path.join(this.root, 'package.json'))
      const pkgJson = req.resolve('vitepress/package.json') as string
      const binJs = path.join(path.dirname(pkgJson), 'bin', 'vitepress.js')
      return fs.existsSync(binJs) ? binJs : null
    } catch {
      return null
    }
  }

  /**
   * 官方 init（vitepress 1.6.x）提示序列：
   * root（已用位置参数跳过）→ title 文本 → description 文本 → theme 选择（3 项）→ useTs 确认 → injectScripts 确认
   */
  private buildInitAnswers(opts: SetupOptions): string {
    const themeIndex = opts.theme === 'default' ? 0 : opts.theme === 'default-custom' ? 1 : 2
    const down = '\x1b[B'
    return (
      `${opts.title}\n` +
      `${opts.description}\n` +
      `${down.repeat(themeIndex)}\n` +
      `${opts.useTs ? 'y' : 'n'}\n` +
      `${opts.injectScripts ? 'y' : 'n'}\n`
    )
  }

  /**
   * 收尾 package.json（清噪音 + 补官方脚本）。
   *
   * - 向导新建（`npm init -y`）的文件：删掉 `main` / `keywords` / 占位 `test` 脚本，
   *   `license` 从 ISC 改为 MIT，并标 `private: true` 防误发布。
   * - 任何情况：补齐 `docs:dev` / `docs:build` / `docs:preview`（已存在的不覆盖）。
   * 用户自带的 package.json 只补脚本、不改其它字段。
   */
  private finalizePackageJson(siteDir: string, createdByWizard: boolean): void {
    const pkgPath = path.join(this.root, 'package.json')
    let pkg: Record<string, unknown>
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as Record<string, unknown>
    } catch {
      this.pushLog('package.json 无法解析，跳过脚本整理')
      return
    }

    const dirSuffix = siteDir && siteDir !== '.' ? ` ${siteDir}` : ''
    const scripts = { ...((pkg.scripts as Record<string, string>) ?? {}) }
    let changed = false
    for (const [name, cmd] of [
      ['docs:dev', `vitepress dev${dirSuffix}`],
      ['docs:build', `vitepress build${dirSuffix}`],
      ['docs:preview', `vitepress preview${dirSuffix}`]
    ] as const) {
      if (!scripts[name]) {
        scripts[name] = cmd
        changed = true
      }
    }

    if (createdByWizard) {
      for (const key of ['main', 'keywords']) {
        if (key in pkg) {
          delete pkg[key]
          changed = true
        }
      }
      if (typeof scripts.test === 'string' && scripts.test.includes('no test specified')) {
        delete scripts.test
        changed = true
      }
      if (pkg.license !== 'MIT') {
        pkg.license = 'MIT'
        changed = true
      }
      if (pkg.private !== true) {
        pkg.private = true
        changed = true
      }
    }

    if (!changed) return
    pkg.scripts = scripts
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8')
    this.pushLog(
      createdByWizard
        ? '已整理 package.json：清理 npm init -y 噪音字段，补齐 docs:dev/build/preview 脚本'
        : '已补齐 package.json 的 docs:dev/build/preview 脚本'
    )
  }

  private hasScaffolded(siteDir: string): boolean {
    const vpDir = path.join(this.root, siteDir, '.vitepress')
    return ['js', 'ts', 'mjs', 'mts'].some((ext) => fs.existsSync(path.join(vpDir, `config.${ext}`))) ||
      ['js', 'ts', 'mjs', 'mts'].some((ext) => fs.existsSync(path.join(vpDir, 'config', `index.${ext}`)))
  }

  /**
   * 复刻官方 scaffold()（vitepress dist/node chunk）：
   * 渲染 node_modules/vitepress/template 下的模板文件 + 按 useTs/useMjs 改扩展名 + 写 npm scripts。
   */
  private scaffoldFromTemplate(opts: SetupOptions, siteDir: string): void {
    const pkgPath = path.join(this.root, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { type?: string; scripts?: Record<string, string> }
    const req = createRequire(pkgPath)
    const vpPkg = req.resolve('vitepress/package.json')
    // 官方模板在 vitepress 包根：node_modules/vitepress/template
    const templateDir = path.join(path.dirname(vpPkg), 'template')
    if (!fs.existsSync(templateDir)) throw new Error(`官方模板目录不存在: ${templateDir}`)

    const useMjs = pkg.type !== 'module'
    const defaultTheme = opts.theme === 'default' || opts.theme === 'default-custom'
    const files = ['index.md', 'api-examples.md', 'markdown-examples.md', '.vitepress/config.js']
    if (opts.theme === 'default-custom') files.push('.vitepress/theme/index.js', '.vitepress/theme/style.css')
    if (opts.theme === 'custom') files.push('.vitepress/theme/index.js', '.vitepress/theme/style.css', '.vitepress/theme/Layout.vue')

    const siteRoot = path.join(this.root, siteDir)
    for (const file of files) {
      const src = fs.readFileSync(path.join(templateDir, file), 'utf-8')
      const compiled = renderTemplate(src, {
        title: JSON.stringify(opts.title || 'My Awesome Project'),
        description: JSON.stringify(opts.description || 'A VitePress Site'),
        defaultTheme
      })
      let target = path.join(siteRoot, file)
      if (useMjs && file === '.vitepress/config.js') target = target.replace(/\.js$/, '.mjs')
      if (opts.useTs) target = target.replace(/\.(m?)js$/, '.$1ts')
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, compiled, 'utf-8')
    }

    if (opts.injectScripts) {
      const dirSuffix = siteDir && siteDir !== '.' ? ` ${siteDir}` : ''
      pkg.scripts = {
        ...(pkg.scripts ?? {}),
        'docs:dev': `vitepress dev${dirSuffix}`,
        'docs:build': `vitepress build${dirSuffix}`,
        'docs:preview': `vitepress preview${dirSuffix}`
      }
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8')
      this.pushLog('已按官方规则写入 docs:dev / docs:build / docs:preview npm scripts')
    }
  }
}

/**
 * 极简 lodash-template 渲染器：仅覆盖官方模板实际用到的语法
 * （<% if (defaultTheme) { %>…<% } else { %>…<% } %> 与 <%= title/description %>）。
 */
export function renderTemplate(src: string, data: { title: string; description: string; defaultTheme: boolean }): string {
  let out = src.replace(
    /<% if \(defaultTheme\) \{ %>([\s\S]*?)<% \} else \{ %>([\s\S]*?)<% \} %>/g,
    (_m, a: string, b: string) => (data.defaultTheme ? a : b)
  )
  out = out.replace(
    /<% if \(defaultTheme\) \{ %>([\s\S]*?)<% \} %>/g,
    (_m, a: string) => (data.defaultTheme ? a : '')
  )
  out = out.replace(/<%=\s*title\s*%>/g, data.title)
  out = out.replace(/<%=\s*description\s*%>/g, data.description)
  return out
}
