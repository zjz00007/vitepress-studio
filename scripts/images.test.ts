/**
 * 本地图片 provider 单测：magic bytes 识别 / 上传校验 / 读写删 / provider 接口。
 *
 * 回归锁：
 * ① 扩展名按文件头决定，改名的 HTML 不能当图片写进 public/；
 * ② 超过 12MB 的图片直接拒绝（配置与备份不被拖垮的第一道防线）；
 * ③ 删除前 beforeDelete 必须被调用（备份入口不能丢）；
 * ④ read 仍然限制在 public/ 内（防目录穿越）。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MAX_UPLOAD_BYTES, createLocalImageProvider, detectImageType } from '../src/server/images/local.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])
const GIF = Buffer.from('GIF89a0000')
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)])
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>')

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

async function main(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-img-'))
  const provider = createLocalImageProvider(root)

  try {
    await ok('detectImageType：按文件头识别，不依赖扩展名', () => {
      assert.deepEqual(detectImageType(PNG), { ext: '.png', mime: 'image/png' })
      assert.deepEqual(detectImageType(JPEG), { ext: '.jpg', mime: 'image/jpeg' })
      assert.deepEqual(detectImageType(GIF), { ext: '.gif', mime: 'image/gif' })
      assert.deepEqual(detectImageType(WEBP), { ext: '.webp', mime: 'image/webp' })
      assert.deepEqual(
        detectImageType(
          Buffer.concat([
            Buffer.from([0, 0, 0, 0x20]),
            Buffer.from('ftypmif1'),
            Buffer.from('avif'),
            Buffer.alloc(4)
          ])
        ),
        { ext: '.avif', mime: 'image/avif' }
      )
      assert.deepEqual(detectImageType(SVG), { ext: '.svg', mime: 'image/svg+xml' })
      assert.equal(detectImageType(Buffer.from('<html><body>hi</body></html>')), null)
      // 内联 <svg> 的整页 HTML 不算 SVG
      assert.equal(
        detectImageType(Buffer.from('<!-- x --><html><body><svg></svg></body></html>')),
        null
      )
      assert.equal(detectImageType(Buffer.alloc(0)), null)
    })

    await ok('upload：写入 public/images/<category>，扩展名来自内容', async () => {
      const saved = await provider.upload({ filename: 'whatever.txt', data: PNG, category: 'content' })
      assert.match(saved.url, /^\/images\/content\/img-\d{8}-[a-z0-9]{6}\.png$/)
      assert.equal(saved.category, 'content')
      const abs = path.join(root, 'public', saved.url.replace(/^\//, ''))
      assert.ok(fs.existsSync(abs), '文件应真实落盘')
    })

    await ok('upload：未分类时存 images 根目录', async () => {
      const saved = await provider.upload({ filename: 'logo', data: SVG })
      assert.match(saved.url, /^\/images\/img-\d{8}-[a-z0-9]{6}\.svg$/)
      assert.equal(saved.category, '')
    })

    await ok('upload：改名的 HTML / 空内容 / 超限图片被拒绝', async () => {
      await assert.rejects(
        () => provider.upload({ filename: 'evil.png', data: Buffer.from('<html>not an image</html>') }),
        /不支持的图片格式/
      )
      await assert.rejects(() => provider.upload({ filename: 'empty.png', data: Buffer.alloc(0) }), /内容为空/)
      await assert.rejects(
        () => provider.upload({ filename: 'huge.png', data: Buffer.alloc(MAX_UPLOAD_BYTES + 1) }),
        /图片过大/
      )
    })

    await ok('list：返回画廊条目（含分类与引用路径）', async () => {
      const items = await provider.list()
      assert.ok(items.length >= 2)
      const content = items.find((i) => i.category === 'content')
      assert.ok(content, '应有 content 分类的图片')
      assert.match(content!.url, /^\/images\/content\//)
      assert.match(content!.path, /^public\/images\/content\//)
    })

    await ok('read：本地返回文件；越界路径返回 null', async () => {
      const items = await provider.list()
      const first = items[0]
      const hit = await provider.read(first.path)
      assert.equal(hit?.kind, 'file')
      if (hit?.kind === 'file') assert.ok(hit.abs.endsWith(path.basename(first.path)))
      assert.equal(await provider.read('public/../secret.png'), null)
      assert.equal(await provider.read('/etc/passwd'), null)
    })

    await ok('remove：删除前调用 beforeDelete（备份入口），删后 read 为 null', async () => {
      const saved = await provider.upload({ filename: 'x.png', data: PNG, category: 'assets' })
      const rel = `public${saved.url}`
      let backedUp: string | null = null
      await provider.remove(rel, { beforeDelete: (abs) => (backedUp = abs) })
      assert.ok(backedUp, 'beforeDelete 必须被调用')
      assert.ok(fs.existsSync(backedUp!) === false, '备份回调时文件还在，回调后应被删除')
      assert.equal(await provider.read(rel), null)
    })

    console.log(`images.test: ${passed} passed`)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
