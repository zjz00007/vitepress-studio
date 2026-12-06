/**
 * setupTakeover.ts 回归测试：向导搭完站点后自动播种 studio.config.json + 剥离遮蔽键。
 * 覆盖：首次播种、建立托管入口、幂等跳过、备份回滚后重新播种。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { detectProject } from '../src/server/project.js'
import { BackupManager } from '../src/server/backup.js'
import { seedStudioConfigAfterSetup } from '../src/server/setupTakeover.js'
import { readStudioConfig } from '../src/server/studioConfig.js'
import { findWrapper } from '../src/server/managed.js'

let passed = 0
function ok(name: string, fn: () => void): void {
  try {
    fn()
    passed++
    console.log(`  ok ${name}`)
  } catch (e) {
    console.error(`  FAIL ${name}`)
    throw e
  }
}

async function main(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-seed-'))
  const vpDir = path.join(root, '.vitepress')
  fs.mkdirSync(vpDir, { recursive: true })
  const configPath = path.join(vpDir, 'config.mjs')
  const original = [
    'export default {',
    "  title: 'Seed Title',",
    "  description: 'Seed Desc',",
    "  lang: 'zh-CN',",
    '  cleanUrls: true,',
    "  themeConfig: { nav: [{ text: 'Home', link: '/' }] }",
    '}',
    ''
  ].join('\n')
  fs.writeFileSync(configPath, original, 'utf-8')

  const detect = detectProject(root)
  assert.equal(detect.info.isVitePressProject, true)
  const backup = new BackupManager(detect.info.vitepressDir, root)

  console.log('[setupTakeover] 向导自动播种')
  const first = await seedStudioConfigAfterSetup(root, detect, backup)
  ok('可接管键被播种并生成备份', () => {
    assert.equal(first.changed, true)
    assert.equal(first.backupId !== null, true)
    for (const k of ['title', 'description', 'lang', 'cleanUrls', 'themeConfig']) {
      assert.equal(first.keys.includes(k), true, `缺少 ${k}`)
    }
  })
  ok('studio.config.json 拿到脚手架的生效值', () => {
    const config = readStudioConfig(vpDir).config
    assert.equal(config.title, 'Seed Title')
    assert.equal(config.description, 'Seed Desc')
    assert.equal(config.lang, 'zh-CN')
    assert.equal(config.cleanUrls, true)
    assert.equal(config.themeConfig?.nav?.[0]?.text, 'Home')
  })
  ok('原生配置剥离已接管键且建立托管包装', () => {
    const after = fs.readFileSync(configPath, 'utf-8')
    assert.equal(/\btitle\s*:/.test(after), false)
    assert.equal(findWrapper(vpDir) !== null, true)
  })
  ok('项目状态为 managed 且无遮蔽键', () => {
    const info = detectProject(root).info
    assert.equal(info.attachMode, 'managed')
    assert.deepEqual(info.shadowedKeys, [])
  })

  const second = await seedStudioConfigAfterSetup(root, detectProject(root), backup)
  ok('已有 studio.config.json 时幂等跳过', () => {
    assert.equal(second.changed, false)
    assert.match(second.reason ?? '', /已存在/)
  })

  ok('备份回滚可恢复原生配置并删除包装', () => {
    const restored = backup.restore(first.backupId!)
    assert.equal(restored.ok, true)
    assert.equal(fs.readFileSync(configPath, 'utf-8'), original)
    assert.equal(findWrapper(vpDir), null)
    assert.equal(fs.existsSync(path.join(vpDir, 'studio.config.json')), false)
    assert.equal(detectProject(root).info.attachMode, 'none')
  })

  const third = await seedStudioConfigAfterSetup(root, detectProject(root), backup)
  ok('回滚后再次 recheck 可重新播种', () => {
    assert.equal(third.changed, true)
    assert.equal(detectProject(root).info.attachMode, 'managed')
  })

  fs.rmSync(root, { recursive: true, force: true })
  console.log(`[setupTakeover] ${passed} 项通过`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
