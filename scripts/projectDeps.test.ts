/**
 * 项目依赖（站点 node_modules/vitepress）检测、可视化安装器与缺失提示单测（不联网、不真的跑 npm install）。
 *
 * 回归锁：
 * ① detectProject 暴露 dependenciesReady（只认项目根 node_modules/vitepress/package.json）；
 * ② 未声明 vitepress / 无 package.json 时 install 立即给出可读错误，不启动子进程；
 * ③ 已安装时 install 不启动子进程，直接成功并提示无需重复安装；
 * ④ 包管理器优先按 lockfile / packageManager 字段推断（npm 附带 --no-audit --no-fund）；
 * ⑤ 预览 / 构建缺本地 vitepress 时不再静默回退 npx，返回统一可读错误；
 * ⑥ /api/project/deps 路由权限只给管理员（shared/auth.ts）。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PROJECT_DEPS_MISSING_MESSAGE,
  ProjectDepsRunner,
  hasInstalledVitePress,
  installCommandFor
} from '../src/server/projectDeps.js'
import { detectProject } from '../src/server/project.js'
import { PreviewScheduler } from '../src/server/preview.js'
import { BuildScheduler } from '../src/server/build.js'
import { canAccess } from '../src/shared/auth.js'

let passed = 0
async function ok(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn()
    passed++
    console.log(`  ok ${name}`)
  } catch (e) {
    console.error(`  FAIL ${name}`)
    throw e
  }
}

function makeProject(parent: string, name: string, pkg?: Record<string, unknown>, withVitepressDir = true): string {
  const root = path.join(parent, name)
  fs.mkdirSync(root, { recursive: true })
  if (withVitepressDir) fs.mkdirSync(path.join(root, 'docs', '.vitepress'), { recursive: true })
  if (pkg) fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2), 'utf-8')
  return root
}

function writeFakeVitePress(root: string, version = '1.6.4'): void {
  const dir = path.join(root, 'node_modules', 'vitepress')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'vitepress', version }, null, 2),
    'utf-8'
  )
}

async function main(): Promise<void> {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-projdeps-'))
  try {
    await ok('检测：安装前后 dependenciesReady 与安装状态同步变化', () => {
      const root = makeProject(temp, 'detect', {
        name: 'demo',
        devDependencies: { vitepress: '^1.6.4' }
      })
      const before = detectProject(root)
      assert.equal(before.info.isVitePressProject, true)
      assert.equal(before.info.dependenciesReady, false)
      assert.equal(before.info.vitepressVersion, '1.6.4')
      assert.equal(hasInstalledVitePress(root), false)

      const runner = new ProjectDepsRunner(root)
      const st = runner.status()
      assert.equal(st.installed, false)
      assert.equal(st.declared, true)
      assert.equal(st.packageManager, 'npm')
      assert.match(st.command, /^npm install --no-audit --no-fund$/)

      writeFakeVitePress(root, '1.6.4')
      const after = detectProject(root)
      assert.equal(after.info.dependenciesReady, true)
      assert.equal(hasInstalledVitePress(root), true)
      assert.equal(runner.status().installed, true)
    })

    await ok('已安装时 install 不启动子进程：直接成功并提示无需重复安装', () => {
      const root = path.join(temp, 'detect')
      const runner = new ProjectDepsRunner(root)
      const res = runner.install()
      assert.equal(res.running, false)
      assert.equal(res.result, true)
      assert.equal(res.error, null)
      assert.equal(res.installed, true)
      assert.equal(res.commands.length, 0)
      assert.ok(res.logs.some((l) => l.includes('无需重复安装')))
    })

    await ok('未声明 vitepress 时立即失败：不启动子进程，错误可读', () => {
      const root = makeProject(temp, 'no-declared', { name: 'legacy' })
      const runner = new ProjectDepsRunner(root)
      assert.equal(runner.status().declared, false)
      const res = runner.install()
      assert.equal(res.running, false)
      assert.equal(res.result, false)
      assert.equal(res.commands.length, 0)
      assert.ok(res.error && res.error.includes('未声明 vitepress'))
      assert.ok(res.logs.some((l) => l.includes('未声明 vitepress')))
      assert.ok(res.startedAt && res.finishedAt)
    })

    await ok('缺少 package.json 时立即失败：不启动子进程', () => {
      const root = makeProject(temp, 'no-pkg', undefined, false)
      const runner = new ProjectDepsRunner(root)
      const res = runner.install()
      assert.equal(res.running, false)
      assert.equal(res.result, false)
      assert.equal(res.commands.length, 0)
      assert.ok(res.error && res.error.includes('package.json'))
    })

    await ok('包管理器推断：lockfile / packageManager 字段优先，命令按管理器生成', () => {
      const pnpmRoot = makeProject(temp, 'pm-field', {
        name: 'demo',
        packageManager: 'pnpm@9.12.0',
        devDependencies: { vitepress: '^1.6.4' }
      })
      const info = detectProject(pnpmRoot).info
      assert.equal(info.packageManager, 'pnpm')
      const st = new ProjectDepsRunner(pnpmRoot).status()
      assert.equal(st.packageManager, 'pnpm')
      assert.equal(st.command, 'pnpm install')
      assert.equal(st.declared, true)

      const lockRoot = makeProject(temp, 'pm-lock', {
        name: 'demo',
        devDependencies: { vitepress: '^1.6.4' }
      })
      fs.writeFileSync(path.join(lockRoot, 'yarn.lock'), '# yarn lockfile v1\n', 'utf-8')
      assert.equal(detectProject(lockRoot).info.packageManager, 'yarn')
      assert.equal(new ProjectDepsRunner(lockRoot).status().command, 'yarn install')

      assert.equal(installCommandFor('bun').display, 'bun install')
      assert.equal(installCommandFor('npm').display, 'npm install --no-audit --no-fund')
    })

    await ok('预览缺本地 vitepress：不回退 npx，返回统一可读错误', () => {
      const root = makeProject(temp, 'preview-missing', {
        name: 'demo',
        devDependencies: { vitepress: '^1.6.4' }
      })
      const scheduler = new PreviewScheduler(root, 'docs')
      const st = scheduler.start()
      assert.equal(st.running, false)
      assert.equal(st.startedAt, null)
      assert.ok(st.logs.includes(PROJECT_DEPS_MISSING_MESSAGE))
      assert.match(PROJECT_DEPS_MISSING_MESSAGE, /可视化安装依赖/)
    })

    await ok('构建缺本地 vitepress：不回退 npx，直接标记失败并记录可读错误', () => {
      const root = makeProject(temp, 'build-missing', {
        name: 'demo',
        devDependencies: { vitepress: '^1.6.4' }
      })
      const scheduler = new BuildScheduler(root, 'docs')
      const st = scheduler.start()
      assert.equal(st.running, false)
      assert.equal(st.lastResult, false)
      assert.equal(st.exitCode, null)
      assert.ok(st.logs.includes(PROJECT_DEPS_MISSING_MESSAGE))
    })

    await ok('/api/project/deps 仅管理员可访问（服务端模式）', () => {
      assert.equal(canAccess('admin', 'POST', '/api/project/deps/install'), true)
      assert.equal(canAccess('admin', 'GET', '/api/project/deps/status'), true)
      assert.equal(canAccess('editor', 'POST', '/api/project/deps/install'), false)
      assert.equal(canAccess('editor', 'GET', '/api/project/deps/status'), false)
      // 不误伤已有的 GET /api/project
      assert.equal(canAccess('editor', 'GET', '/api/project'), true)
    })

    console.log(`projectDeps.test: ${passed} passed`)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
