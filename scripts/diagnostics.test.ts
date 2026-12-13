/**
 * 项目诊断回归测试：
 * - 带 BOM 的 Markdown 在「诊断 → 修复」两侧必须按同一套 stripBom 处理，
 *   否则 H1 匹配不到、BOM 还会被重新写进正文；
 * - 一键修复必须只备份一次（批量），不能每篇文件各建一份备份。
 * - 首页（layout: home）永远不能补 title：首页不展示页面标题，补出来的文件名
 *   "index" 会顶掉 <title> 回退的站点名称；历史上误写的 title: index 可被清理。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import matter from 'gray-matter'
import { diagnoseProject, fixDiagnostics } from '../src/server/diagnostics.js'
import type { StudioConfig } from '../src/shared/types.js'

let passed = 0
async function ok(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn()
    passed++
    console.log(`  ok ${name}`)
  } catch (e) {
    console.error(`  FAIL ${name}`)
    throw e
  }
}

console.log('[diagnostics] 扫描 / 修复')

const src = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-diag-'))
const bomFile = path.join(src, 'guide', 'bom.md')
fs.mkdirSync(path.dirname(bomFile), { recursive: true })
// 带 BOM、只有 description、正文有 H1（应作为补全的 title）
fs.writeFileSync(
  bomFile,
  '\uFEFF---\ndescription: 带 BOM 的页面\n---\n\n# 我的标题\n\n正文\n',
  'utf-8'
)
fs.writeFileSync(path.join(src, 'ok.md'), '---\ntitle: 已存在\ndescription: ok\n---\n\n正文\n', 'utf-8')

const config = {} as StudioConfig
const report = await diagnoseProject(src, config)

await ok('诊断能识别 BOM 文件的缺失 title（不因 BOM 误判正文）', () => {
  const item = report.items.find((i) => i.kind === 'missing-title' && i.file === 'guide/bom.md')
  assert.ok(item, '应报告 guide/bom.md 缺少 title')
  assert.equal(item?.fixable, true)
  assert.equal(report.pageCount, 2)
})

const backupCalls: string[][] = []
const result = fixDiagnostics(src, report.items, (absList) => backupCalls.push(absList))

await ok('修复成功，且只触发一次批量备份', () => {
  assert.equal(result.fixed, 1)
  assert.equal(backupCalls.length, 1)
  assert.equal(backupCalls[0].length, 1)
  assert.ok(backupCalls[0][0].replace(/\\/g, '/').endsWith('guide/bom.md'))
})

await ok('修复写入：title 取 H1，BOM 不再进入正文', () => {
  const raw = fs.readFileSync(bomFile, 'utf-8')
  assert.equal(raw.startsWith('\uFEFF'), false, '修复后不应保留 BOM')
  const parsed = matter(raw)
  assert.equal(parsed.data.title, '我的标题')
  assert.equal(parsed.data.description, '带 BOM 的页面')
  assert.ok(parsed.content.includes('正文'))
})

await ok('再次修复：已有 title 的文件被跳过，不重复写盘', () => {
  const again = fixDiagnostics(src, report.items)
  assert.equal(again.fixed, 0)
  assert.ok(again.skipped >= 1)
})

// ---- 首页（layout: home）标题回归 ----
// 首页不展示页面标题，浏览器 <title> 靠「页面标题为空」回退到站点名称。
// 给首页补 title 只会补出文件名（"index"），把站点名称顶掉。
const homeFile = path.join(src, 'index.md')
fs.writeFileSync(homeFile, '---\nlayout: home\ntitleTemplate: false\nhero:\n  name: SSSI\n---\n', 'utf-8')
const homeReport = await diagnoseProject(src, config)

await ok('首页缺 title 不判为可修复（否则会补出文件名 index）', () => {
  const item = homeReport.items.find((i) => i.kind === 'missing-title' && i.file === 'index.md')
  assert.ok(item, '应给出首页标题说明')
  assert.equal(item?.fixable, false)
  assert.equal(item?.severity, 'info')
})

await ok('首页一键修复不会写入 title', () => {
  const backupCalls2: string[][] = []
  fixDiagnostics(src, homeReport.items, (absList) => backupCalls2.push(absList))
  assert.equal(fs.readFileSync(homeFile, 'utf-8').includes('title:'), false)
  assert.equal(backupCalls2.length, 0)
})

// 模拟历史版本「一键修复」写进首页的 title: index
fs.writeFileSync(homeFile, '---\nlayout: home\ntitleTemplate: false\ntitle: index\nhero:\n  name: SSSI\n---\n', 'utf-8')
const staleReport = await diagnoseProject(src, config)

await ok('识别首页误写的文件名 title（home-title）', () => {
  const item = staleReport.items.find((i) => i.kind === 'home-title' && i.file === 'index.md')
  assert.ok(item, '应报告首页 title 等于文件名')
  assert.equal(item?.fixable, true)
})

await ok('修复会清除首页的 title: index，让浏览器标题回退站点名称', () => {
  const backupCalls3: string[][] = []
  const res = fixDiagnostics(src, staleReport.items, (absList) => backupCalls3.push(absList))
  assert.equal(res.fixed, 1)
  assert.equal(backupCalls3.length, 1)
  const parsed = matter(fs.readFileSync(homeFile, 'utf-8'))
  assert.equal(parsed.data.title, undefined)
  assert.equal(parsed.data.layout, 'home')
  assert.equal(parsed.data.titleTemplate, false)
})

// 非首页的 index.md（栏目首页）没有 H1 时也不能补成 "index"
fs.writeFileSync(path.join(src, 'guide', 'index.md'), '---\nlayout: doc\n---\n\n正文\n', 'utf-8')
const idxReport = await diagnoseProject(src, config)

await ok('栏目首页（index.md 无 H1）不自动补 index 标题', () => {
  const item = idxReport.items.find((i) => i.kind === 'missing-title' && i.file === 'guide/index.md')
  assert.ok(item, '应报告 guide/index.md 缺少 title')
  assert.equal(item?.fixable, false)
})

fs.rmSync(src, { recursive: true, force: true })

if (passed < 8) {
  console.log(`\n${8 - passed} 项失败`)
  process.exit(1)
}
console.log(`[diagnostics] ${passed} 项通过`)
