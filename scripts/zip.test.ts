/**
 * 产物打包（zip.ts）：构建进度 / 部署配置两处「下载 zip」共用，
 * 打包结果既落盘（FTP 上传用）又作为附件回传浏览器。
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { attachmentDisposition, zipDirectory } from '../src/server/zip.js'

let failed = 0
async function ok(label: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn()
    console.log(`  ok   ${label}`)
  } catch (e) {
    failed++
    console.log(`  FAIL ${label}\n       ${(e as Error).message}`)
  }
}

console.log('1) 目录打包')
const src = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-zip-src-'))
fs.mkdirSync(path.join(src, 'sub'), { recursive: true })
fs.writeFileSync(path.join(src, 'index.html'), '<h1>hi</h1>')
fs.writeFileSync(path.join(src, 'sub', 'a.js'), 'console.log(1)')
const zipPath = path.join(src, '..', 'out.zip')
const res = await zipDirectory(src, zipPath)
await ok('文件数（含子目录）', () => assert.equal(res.files, 2))
await ok('zip 已落盘且有内容', () => {
  assert.ok(fs.existsSync(zipPath))
  assert.ok(res.zipBytes > 0)
  assert.equal(fs.statSync(zipPath).size, res.zipBytes)
})
await ok('本地头签名 PK\\x03\\x04、目录结束 PK\\x05\\x06', () => {
  const buf = fs.readFileSync(zipPath)
  assert.equal(buf.readUInt32LE(0), 0x04034b50)
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50)
})
await ok('打包是幂等的（重复打包覆盖同名文件）', async () => {
  const again = await zipDirectory(src, zipPath)
  assert.equal(again.files, 2)
})
await ok('源不是目录 → 报错明确', async () => {
  await assert.rejects(() => zipDirectory(path.join(src, 'index.html'), zipPath), /不是目录/)
})
await ok('源目录不存在 → 报错明确', async () => {
  await assert.rejects(() => zipDirectory(path.join(src, 'nope'), zipPath), /ENOENT|no such file/i)
})

console.log('2) 附件文件名（Content-Disposition）')
await ok('纯 ASCII 名：两种形式都在', () => {
  assert.equal(
    attachmentDisposition('demo-dist.zip'),
    `attachment; filename="demo-dist.zip"; filename*=UTF-8''demo-dist.zip`
  )
})
await ok('中文目录名：ASCII 兜底不含裸中文，UTF-8 形式可还原', () => {
  const cd = attachmentDisposition('我的站点-dist.zip')
  assert.ok(/^attachment; filename="[^"]*"; filename\*=UTF-8''/.test(cd))
  const ascii = /filename="([^"]+)"/.exec(cd)![1]
  // eslint-disable-next-line no-control-regex
  assert.ok(!/[^\u0020-\u007e]/.test(ascii), `ASCII 兜底仍含非 ASCII: ${ascii}`)
  const star = /filename\*=UTF-8''([^;]+)/.exec(cd)![1]
  assert.equal(decodeURIComponent(star), '我的站点-dist.zip')
})
await ok('引号与反斜杠不破坏头结构', () => {
  const cd = attachmentDisposition('a"b\\c.zip')
  assert.equal((cd.match(/"/g) ?? []).length, 2)
})

fs.rmSync(src, { recursive: true, force: true })
fs.rmSync(zipPath, { force: true })

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
