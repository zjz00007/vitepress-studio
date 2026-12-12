import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { childEnv, spawnSafe } from './shell.js'

export interface PreviewStatus {
  running: boolean
  url: string
  port: number
  logs: string[]
  startedAt: string | null
}

const MAX_LOG_LINES = 300

/**
 * VitePress 开发服务器调度器。
 * 合并捕获 stdout 与 stderr（VitePress 正常输出写入 stderr）。
 */
export class PreviewScheduler {
  private child: ChildProcess | null = null
  private logs: string[] = []
  private startedAt: string | null = null
  private publicUrl: string | undefined

  constructor(
    private root: string,
    private srcDir: string,
    // 避开 Windows 保留端口段（netsh interface ipv4 show excludedportrange tcp），
    // 本机 5273–5372 / 5538–5637 被排除，故默认用 5388
    private port = 5388,
    /** dev 子进程绑定地址；Docker 反代时用 0.0.0.0 */
    private host = '127.0.0.1',
    /** 服务端模式下给浏览器打开的公开预览地址（如 https://preview.example.com） */
    publicUrl?: string
  ) {
    this.publicUrl = publicUrl?.replace(/\/+$/, '') || undefined
  }

  isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed
  }

  status(): PreviewStatus {
    const localHost = this.host === '0.0.0.0' || this.host === '::' ? '127.0.0.1' : this.host
    return {
      running: this.isRunning(),
      url: this.publicUrl ?? `http://${localHost}:${this.port}`,
      port: this.port,
      logs: this.logs.slice(-MAX_LOG_LINES),
      startedAt: this.startedAt
    }
  }

  start(): PreviewStatus {
    if (this.isRunning()) return this.status()
    this.logs = []
    this.startedAt = new Date().toISOString()

    const { command, args } = this.pickCommand()
    let child: ChildProcess
    try {
      // spawnSafe：Windows 的 npx.cmd 会自动经 shell（此前固定 shell:false 会直接抛 EINVAL）
      child = spawnSafe(command, args, {
        cwd: this.root,
        env: childEnv(),
        windowsHide: true
      })
    } catch (e) {
      this.logs.push(`预览进程启动失败: ${(e as Error).message}`)
      this.startedAt = null
      return this.status()
    }
    this.child = child

    const append = (chunk: Buffer): void => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) this.logs.push(line)
      }
      if (this.logs.length > MAX_LOG_LINES * 2) this.logs = this.logs.slice(-MAX_LOG_LINES)
    }
    // VitePress 正常输出写入 stderr，两者必须合并捕获
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (e) => {
      this.logs.push(`预览进程启动失败: ${e.message}`)
      if (this.child === child) {
        this.child = null
        this.startedAt = null
      }
    })
    child.on('exit', () => {
      if (this.child === child) {
        this.child = null
        this.startedAt = null
      }
    })
    return this.status()
  }

  /** Windows 下需终止整个进程树，避免 npx.cmd 留下孤儿 node 进程 */
  async stop(): Promise<void> {
    const child = this.child
    if (!child) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        // 兜底强杀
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
    this.startedAt = null
  }

  private pickCommand(): { command: string; args: string[] } {
    // 优先直接调用本地安装的 vitepress，避免 npx 解析开销与 Windows npx.cmd 差异
    try {
      const req = createRequire(path.join(this.root, 'package.json'))
      const pkgJson = req.resolve('vitepress/package.json') as string
      const binJs = path.join(path.dirname(pkgJson), 'bin', 'vitepress.js')
      if (fs.existsSync(binJs)) {
        return {
          command: process.execPath,
          args: [binJs, 'dev', this.srcDir, '--port', String(this.port), '--host', this.host]
        }
      }
      throw new Error('local vitepress bin not found')
    } catch {
      // 回退 npx（Windows 需 npx.cmd，由 spawnSafe 决定是否经 shell 执行）
      const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
      return {
        command: npx,
        args: ['vitepress', 'dev', this.srcDir, '--port', String(this.port), '--host', this.host]
      }
    }
  }
}
