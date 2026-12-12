/**
 * 子进程启动工具（Windows 兼容 + DEP0190 规避）。
 *
 * 两个约束同时成立时必须走这里：
 * 1. Windows 上 `.cmd` / 裸包管理器名（npm、npx、pnpm、yarn、bun）必须经 shell 执行，
 *    否则 Node 直接抛 EINVAL（见 ARCHITECTURE 坑 7 / 坑 18）。
 * 2. `spawn(cmd, args, { shell: true })` 会触发 Node 弃用警告 DEP0190
 *    （args 只做拼接、不做转义），且存在参数注入风险。
 *
 * 解法：需要 shell 时改成 `spawn(单条命令字符串, { shell: true })`（不传 args 数组），
 * 参数由 quoteForShell 统一转义/白名单校验；不需要 shell 时保持 args 数组直调。
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'

/** 该命令在当前平台是否必须经 shell 执行 */
export function needsShell(command: string): boolean {
  if (process.platform !== 'win32') return false
  // 带路径的可执行文件：只有 .cmd/.bat 需要 shell（node.exe、*.js 直调即可）
  if (/[\\/]/.test(command)) return /\.(cmd|bat)$/i.test(command)
  // 裸命令名：npm / npx / pnpm / yarn / bun 等在 Windows 上解析为 .cmd
  return !/\.(exe|js|mjs|cjs)$/i.test(command)
}

const UNSAFE_RE = /["&|<>^%!'`$;\r\n\0]/

/**
 * 单个命令参数的 shell 转义。
 * 含不安全字符直接抛错（宁可失败也不注入）；含空白用双引号包裹。
 * 仅用于 needsShell 为 true 的场景（此时只可能是 Windows cmd）。
 */
export function quoteForShell(arg: string): string {
  if (arg === '') return '""'
  if (UNSAFE_RE.test(arg)) throw new Error(`命令参数包含不支持的字符: ${arg}`)
  return /\s/.test(arg) ? `"${arg}"` : arg
}

/** 把命令与参数拼成一条 shell 命令字符串（替代 args 数组，规避 DEP0190） */
export function toShellCommand(command: string, args: string[]): string {
  return [command, ...args].map(quoteForShell).join(' ')
}

/**
 * 给站点子进程（vitepress dev / build、初始化命令）用的环境变量。
 * 站点配置是用户代码，构建时会执行；不要把 Studio 的管理员密码泄给它。
 */
export function childEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra }
  delete env.VP_STUDIO_ADMIN_PASSWORD
  return env
}

/**
 * 安全 spawn：
 * - 需要 shell → 单字符串形式（无 args 数组，不触发 DEP0190）
 * - 否则 → args 数组 + shell:false（路径含空格也不会被截断）
 */
export function spawnSafe(command: string, args: string[], options: SpawnOptions): ChildProcess {
  const { shell, ...rest } = options
  if (shell ?? needsShell(command)) {
    return spawn(toShellCommand(command, args), { ...rest, shell: true })
  }
  return spawn(command, args, { ...rest, shell: false })
}
