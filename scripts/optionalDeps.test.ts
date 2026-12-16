/**
 * 可选依赖（COS / OSS SDK）解析与可视化安装器单测（不联网、不真的跑 npm install）。
 *
 * 回归锁：
 * ① 依赖目录落在 Studio 用户目录 deps/ 下（VP_STUDIO_HOME 可覆盖），不碰站点项目；
 * ② 站点项目 node_modules 里有依赖时能被识别（兼容旧的手工 npm i 装法）；
 * ③ 已安装时调用 install 不再启动子进程，直接返回成功并给出「无需重复安装」日志；
 * ④ 缺失错误文案指向可视化一键安装；
 * ⑤ /api/deps 路由权限只给管理员（shared/auth.ts）。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  OPTIONAL_DEPENDENCIES,
  OPTIONAL_DEPENDENCY_IDS,
  OptionalDependencyMissingError,
  OptionalDepsInstaller,
  isOptionalDependencyId,
  resolveOptionalDependency,
  studioDepsDir
} from '../src/server/optionalDeps.js'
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

function writeFakePackage(root: string, packageName: string, version = '9.9.9'): void {
  const dir = path.join(root, 'node_modules', packageName)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: packageName, version, main: 'index.js' }, null, 2),
    'utf-8'
  )
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = function FakeSdk() {}\n', 'utf-8')
}

async function main(): Promise<void> {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-deps-'))
  const savedHome = process.env.VP_STUDIO_HOME
  try {
    const home = path.join(temp, 'home')
    const project = path.join(temp, 'project')
    fs.mkdirSync(home, { recursive: true })
    fs.mkdirSync(project, { recursive: true })
    process.env.VP_STUDIO_HOME = home

    await ok('依赖元数据：cos / oss 包名与 id 白名单', () => {
      assert.deepEqual(OPTIONAL_DEPENDENCY_IDS, ['cos', 'oss'])
      assert.equal(OPTIONAL_DEPENDENCIES.cos.packageName, 'cos-nodejs-sdk-v5')
      assert.equal(OPTIONAL_DEPENDENCIES.oss.packageName, 'ali-oss')
      assert.equal(isOptionalDependencyId('oss'), true)
      assert.equal(isOptionalDependencyId('local'), false)
      assert.equal(isOptionalDependencyId('../evil'), false)
    })

    await ok('studioDepsDir：落在 Studio 用户目录 deps/ 下', () => {
      assert.equal(path.resolve(studioDepsDir()), path.resolve(home, 'deps'))
      process.env.VP_STUDIO_HOME = path.join(temp, 'other-home')
      assert.equal(path.resolve(studioDepsDir()), path.resolve(temp, 'other-home', 'deps'))
      process.env.VP_STUDIO_HOME = home
    })

    await ok('缺失错误文案指向可视化安装并带包名', () => {
      const err = new OptionalDependencyMissingError(OPTIONAL_DEPENDENCIES.oss)
      assert.match(err.message, /ali-oss/)
      assert.match(err.message, /一键安装/)
    })

    await ok('resolveOptionalDependency：识别站点项目 node_modules 里的依赖与版本', () => {
      // 当前仓库自身没有安装 ali-oss；若未来作为依赖装进 Studio，本断言仍应通过「能找到」
      writeFakePackage(project, 'ali-oss')
      const hit = resolveOptionalDependency('oss', project)
      assert.ok(hit, '应能解析到项目里的 ali-oss')
      assert.equal(hit.version, '9.9.9')
      assert.ok(hit.location === 'project' || hit.location === 'studio')
    })

    await ok('resolveOptionalDependency：项目里没有时按 studio/home 顺序找不到返回 null', () => {
      const wiw = resolveOptionalDependency('cos', project)
      // 测试环境（vitepress-studio 仓库）没有安装 cos-nodejs-sdk-v5；如果开发者本机已装进仓库 node_modules 则跳过
      if (!wiw) {
        assert.equal(wiw, null)
      } else {
        assert.equal(wiw.location, 'studio')
      }
    })

    await ok('已安装时 install 不启动子进程：直接成功并提示无需重复安装', () => {
      const installer = new OptionalDepsInstaller({ projectRoot: project })
      const before = installer.status()
      assert.equal(before.install.running, false)
      const ossInfo = before.deps.find((d) => d.id === 'oss')
      assert.ok(ossInfo)
      assert.equal(ossInfo.installed, true)
      assert.equal(ossInfo.packageName, 'ali-oss')

      const res = installer.install('oss')
      assert.equal(res.install.running, false)
      assert.equal(res.install.result, true)
      assert.equal(res.install.id, 'oss')
      assert.ok(res.install.logs.some((l) => l.includes('无需重复安装')))
    })

    await ok('/api/deps 仅管理员可访问（服务端模式）', () => {
      assert.equal(canAccess('admin', 'POST', '/api/deps/install'), true)
      assert.equal(canAccess('editor', 'POST', '/api/deps/install'), false)
      assert.equal(canAccess('editor', 'GET', '/api/deps/status'), false)
    })

    console.log(`optionalDeps.test: ${passed} passed`)
  } finally {
    if (savedHome === undefined) delete process.env.VP_STUDIO_HOME
    else process.env.VP_STUDIO_HOME = savedHome
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
