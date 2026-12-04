import path from 'node:path'
import pc from 'picocolors'
import { detectProject } from '../project.js'
import { startServer } from '../index.js'

interface CliArgs {
  port: number
  open: boolean
  cwd: string
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { port: 4839, open: true, cwd: process.cwd() }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port' || a === '-p') args.port = Number.parseInt(argv[++i] ?? '', 10) || args.port
    else if (a === '--no-open') args.open = false
    else if (a === '--cwd') args.cwd = path.resolve(argv[++i] ?? '.')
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

  选项：
    -p, --port <n>   服务端口（默认 4839）
    --no-open        不自动打开浏览器
    --cwd <dir>      项目根目录（默认当前目录）
    -h, --help       显示帮助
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

  console.log(pc.dim('正在识别 VitePress 项目…'))

  const { info } = detectProject(args.cwd)
  if (!info.isVitePressProject) {
    console.log(pc.yellow('  ⚠ 当前目录未找到 VitePress 项目（.vitepress 目录）'))
    console.log(pc.dim('    将在后台启动初始化向导，帮你用官方命令创建一个新项目。'))
  } else {
    console.log(`  ${pc.green('✔')} 已识别项目: ${pc.bold(path.basename(info.root))} ${pc.dim(`(VitePress ${info.vitepressVersion ?? '?'} · ${info.pageCount} 个页面)`)}`)
  }

  try {
    const { app, url } = await startServer({ root: args.cwd, host: '127.0.0.1', port: args.port })

    console.log('')
    console.log(`  ${pc.green('✔')} 本地服务已启动 ${pc.dim('(仅监听 127.0.0.1)')}`)
    console.log(`  ${pc.cyan('➜')} 后台地址: ${pc.bold(url)}`)
    console.log(`  ${pc.dim('按 Ctrl+C 停止')}`)
    console.log('')

    if (args.open) {
      const { default: open } = await import('open')
      await open(url)
    }

    // 优雅退出
    const shutdown = async (): Promise<void> => {
      await app.close()
      process.exit(0)
    }
    process.on('SIGINT', () => void shutdown())
    process.on('SIGTERM', () => void shutdown())
  } catch (err) {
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
