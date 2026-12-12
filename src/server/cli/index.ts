import path from 'node:path'
import pc from 'picocolors'
import { detectProject } from '../project.js'
import { startServer } from '../index.js'
import { acquireInstanceLock, resolveDataDir, type InstanceLock } from '../instanceLock.js'

interface CliArgs {
  port: number
  open: boolean
  cwd: string
  host: string
  serverMode: boolean
  publicUrl?: string
  allowedHosts: string[]
  allowedOrigins: string[]
  dataDir?: string
  trustProxy: boolean
  disableSetup: boolean
  logLevel?: string
  previewHost?: string
  previewPublicUrl?: string
  adminUser?: string
  adminPassword?: string
}

function envBool(name: string): boolean {
  const v = (process.env[name] ?? '').trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'yes' || v === 'on'
}

function envList(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function pushList(target: string[], raw: string): void {
  for (const item of raw.split(',')) {
    const v = item.trim()
    if (v) target.push(v)
  }
}

function parseArgs(argv: string[]): CliArgs {
  const serverMode = envBool('VP_STUDIO_SERVER')
  const args: CliArgs = {
    port: Number.parseInt(process.env.VP_STUDIO_PORT ?? '', 10) || 4839,
    open: !serverMode,
    cwd: process.cwd(),
    host: process.env.VP_STUDIO_HOST || '127.0.0.1',
    serverMode,
    publicUrl: process.env.VP_STUDIO_PUBLIC_URL || undefined,
    allowedHosts: envList('VP_STUDIO_ALLOWED_HOSTS'),
    allowedOrigins: envList('VP_STUDIO_ALLOWED_ORIGINS'),
    dataDir: process.env.VP_STUDIO_DATA_DIR || undefined,
    trustProxy: serverMode || envBool('VP_STUDIO_TRUST_PROXY'),
    disableSetup: serverMode || envBool('VP_STUDIO_DISABLE_SETUP'),
    logLevel: process.env.VP_STUDIO_LOG_LEVEL || (serverMode ? 'info' : undefined),
    previewHost: process.env.VP_STUDIO_PREVIEW_HOST || undefined,
    previewPublicUrl: process.env.VP_STUDIO_PREVIEW_PUBLIC_URL || undefined,
    adminUser: process.env.VP_STUDIO_ADMIN_USER || undefined,
    adminPassword: process.env.VP_STUDIO_ADMIN_PASSWORD || undefined
  }

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port' || a === '-p') args.port = Number.parseInt(argv[++i] ?? '', 10) || args.port
    else if (a === '--host') args.host = argv[++i] ?? args.host
    else if (a === '--no-open') args.open = false
    else if (a === '--open') args.open = true
    else if (a === '--cwd') args.cwd = path.resolve(argv[++i] ?? '.')
    else if (a === '--server') {
      args.serverMode = true
      args.open = false
      args.trustProxy = true
      args.disableSetup = true
      args.logLevel = args.logLevel ?? 'info'
    } else if (a === '--public-url') args.publicUrl = argv[++i]?.replace(/\/+$/, '') || undefined
    else if (a === '--allowed-host') pushList(args.allowedHosts, argv[++i] ?? '')
    else if (a === '--allowed-origin') pushList(args.allowedOrigins, argv[++i] ?? '')
    else if (a === '--data-dir') args.dataDir = path.resolve(argv[++i] ?? '.')
    else if (a === '--trust-proxy') args.trustProxy = true
    else if (a === '--no-setup') args.disableSetup = true
    else if (a === '--log-level') args.logLevel = argv[++i] ?? args.logLevel
    else if (a === '--preview-host') args.previewHost = argv[++i] ?? args.previewHost
    else if (a === '--preview-public-url') args.previewPublicUrl = argv[++i]?.replace(/\/+$/, '') || undefined
    else if (a === '--admin-user') args.adminUser = argv[++i] ?? args.adminUser
    else if (a === '--admin-password') args.adminPassword = argv[++i] ?? args.adminPassword
    else if (a === '--help' || a === '-h') {
      printHelp()
      process.exit(0)
    }
  }
  return args
}

function printHelp(): void {
  console.log(`
  ${pc.bold('vitepress-studio')} — VitePress 可视化配置管理工具

  用法：vp-studio [options]

  本地模式（默认，只监听 127.0.0.1、无认证）：
    -p, --port <n>              服务端口（默认 4839）
    --no-open                   不自动打开浏览器
    --cwd <dir>                 项目根目录（默认当前目录）

  服务端模式：
    --server                    启用账号认证 / 禁用初始化向导 / 默认 no-open
    --host <addr>               绑定地址（Docker 用 0.0.0.0，默认 127.0.0.1）
    --public-url <url>          浏览器访问地址，如 https://studio.example.com
    --allowed-host <host>       额外允许的 Host（可重复 / 逗号分隔）
    --allowed-origin <origin>   额外允许的 Origin（可重复 / 逗号分隔）
    --data-dir <dir>            账号 / 会话 / 审计库目录（默认 .vitepress/.studio）
    --trust-proxy               信任反代的 X-Forwarded-*（服务端模式默认开）
    --no-setup                  禁用 /api/setup/* 与初始化向导
    --log-level <level>         trace/debug/info/warn/error
    --preview-host <addr>       VitePress 预览绑定地址（Docker 用 0.0.0.0）
    --preview-public-url <url>  预览公开地址，如 https://preview.example.com
    --admin-user <name>         首次启动的管理员用户名（默认 admin）
    --admin-password <pwd>      首次启动的管理员密码（建议用环境变量）

  环境变量：
    VP_STUDIO_SERVER / HOST / PORT / PUBLIC_URL / ALLOWED_HOSTS / ALLOWED_ORIGINS
    VP_STUDIO_DATA_DIR / TRUST_PROXY / DISABLE_SETUP / LOG_LEVEL
    VP_STUDIO_PREVIEW_HOST / PREVIEW_PUBLIC_URL
    VP_STUDIO_ADMIN_USER / ADMIN_PASSWORD

    -h, --help                  显示帮助
`)
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))

  // Node 版本前置校验（engines 只警告不拦截，这里给明确指引）
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10)
  if (nodeMajor < 20) {
    console.error(pc.red(`  ✘ 需要 Node.js >= 20，当前为 ${process.versions.node}`))
    console.error(pc.dim('    请升级 Node.js：https://nodejs.org/'))
    process.exit(1)
  }

  // 本地模式没有认证，禁止误绑到公网地址
  if (
    !args.serverMode &&
    args.host !== '127.0.0.1' &&
    args.host !== 'localhost' &&
    args.host !== '::1'
  ) {
    console.error(pc.red('  ✘ 本地模式没有账号认证，只能绑定 127.0.0.1 / localhost'))
    console.error(pc.dim('    需要公网访问请加 --server，并配置 --public-url'))
    process.exit(1)
  }

  if (args.serverMode && !args.publicUrl) {
    console.log(pc.yellow('  ⚠ 服务端模式未设置 --public-url：Cookie 不会带 Secure，Host/Origin 只放行 localhost。'))
    console.log(pc.dim('    请通过 HTTPS 反代访问，并设置 VP_STUDIO_PUBLIC_URL=https://your-domain'))
  }
  if (args.serverMode && (args.host === '127.0.0.1' || args.host === 'localhost')) {
    console.log(pc.yellow('  ⚠ 服务端模式仍绑定 127.0.0.1：只有本机 / 同宿主反代能访问。'))
    console.log(pc.dim('    容器或公网部署请加 --host 0.0.0.0'))
  }

  console.log(pc.dim('正在识别 VitePress 项目…'))

  const { info } = detectProject(args.cwd)
  if (!info.isVitePressProject) {
    if (args.serverMode) {
      console.error(pc.red('  ✘ 服务端模式要求 --cwd 指向已存在的 VitePress 项目（初始化向导已禁用）'))
      process.exit(1)
    }
    console.log(pc.yellow('  ⚠ 当前目录未找到 VitePress 项目（.vitepress 目录）'))
    console.log(pc.dim('    将在后台启动初始化向导，帮你用官方命令创建一个新项目。'))
  } else {
    console.log(`  ${pc.green('✔')} 已识别项目: ${pc.bold(path.basename(info.root))} ${pc.dim(`(VitePress ${info.vitepressVersion ?? '?'} · ${info.pageCount} 个页面)`)}`)
  }

  let lock: InstanceLock | null = null
  try {
    const dataDir = resolveDataDir(args.cwd, args.dataDir)
    // 本地模式保持改造前行为：不抢单实例锁；服务端模式才需要保护 SQLite / 文件写
    if (args.serverMode) lock = acquireInstanceLock(dataDir)

    const { app, url } = await startServer({
      root: args.cwd,
      host: args.host,
      port: args.port,
      serverMode: args.serverMode,
      publicUrl: args.publicUrl,
      allowedHosts: args.allowedHosts,
      allowedOrigins: args.allowedOrigins,
      dataDir,
      trustProxy: args.trustProxy,
      disableSetup: args.disableSetup,
      logLevel: args.logLevel,
      previewHost: args.previewHost,
      previewPublicUrl: args.previewPublicUrl,
      adminUser: args.adminUser,
      adminPassword: args.adminPassword
    })

    const localOnly = args.host === '127.0.0.1' || args.host === 'localhost' || args.host === '::1'
    console.log('')
    console.log(
      `  ${pc.green('✔')} ${args.serverMode ? '服务端' : '本地'}服务已启动 ${pc.dim(
        localOnly ? '(仅监听 127.0.0.1)' : `(监听 ${args.host})`
      )}`
    )
    console.log(`  ${pc.cyan('➜')} 后台地址: ${pc.bold(url)}`)
    if (args.serverMode) {
      console.log(pc.dim('    账号认证已启用；首次启动请设置 VP_STUDIO_ADMIN_PASSWORD'))
    }
    console.log(`  ${pc.dim('按 Ctrl+C 停止')}`)
    console.log('')

    if (args.open) {
      const { default: open } = await import('open')
      await open(url)
    }

    // 优雅退出
    const shutdown = async (): Promise<void> => {
      await app.close()
      lock?.release()
      process.exit(0)
    }
    process.on('SIGINT', () => void shutdown())
    process.on('SIGTERM', () => void shutdown())
  } catch (err) {
    lock?.release()
    const e = err as NodeJS.ErrnoException
    if (e.code === 'EADDRINUSE') {
      console.error(pc.red(`  ✘ 端口 ${args.port} 已被占用，请用 --port 指定其他端口`))
    } else {
      console.error(pc.red(`  ✘ 启动失败: ${e.message}`))
    }
    process.exit(1)
  }
}

main().catch((e) => {
  console.error(pc.red(`  ✘ 启动失败: ${e.message}`))
  process.exit(1)
})
