/**
 * 项目诊断回归测试：
 * - 带 BOM 的 Markdown 在「诊断 → 修复」两侧必须按同一套 stripBom 处理，
 *   否则 H1 匹配不到、BOM 还会被重新写进正文；
 * - 一键修复必须只备份一次（批量），不能每篇文件各建一份备份。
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

fs.rmSync(src, { recursive: true, force: true })

if (passed < 4) {
  console.log(`\n${4 - passed} 项失败`)
  process.exit(1)
}
console.log(`[diagnostics] ${passed} 项通过`)
