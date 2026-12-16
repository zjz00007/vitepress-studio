/**
 * COS provider 纯函数单测（不联网、不要求安装可选 SDK）。
 *
 * 回归锁：
 * - 对象键/URL/分类派生规则稳定，prefix 不会出现双斜杠；
 * - 画廊传来的 public/images/... 能映射到当前 prefix；
 * - 缺 bucket / region / 凭证时测试连接返回可读错误，而不是抛异常。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import { createCosImageProvider } from '../src/server/images/cos.js'
import {
  cosKeyCategory,
  cosObjectKey,
  cosPrefix,
  cosPublicUrl,
  encodeObjectPath,
  normalizeCosKey
} from '../src/server/images/cos.js'
import type { MediaSettings } from '../src/server/settings.js'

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

const baseSettings: MediaSettings = {
  provider: 'cos',
  bucket: 'demo-1250000000',
  region: 'ap-guangzhou',
  domain: 'https://cdn.example.com/',
  prefix: '/images/site/'
}

async function main(): Promise<void> {
  await ok('cosPrefix / cosObjectKey：默认 images，分类与文件名正确拼接', () => {
    assert.equal(cosPrefix(undefined), 'images')
    assert.equal(cosPrefix('/custom/site/'), 'custom/site')
    assert.equal(cosPrefix('trash/site'), 'images')
    assert.equal(cosObjectKey(undefined, 'content', 'img-1.png'), 'images/content/img-1.png')
    assert.equal(cosObjectKey('/custom/site/', '', 'logo.svg'), 'custom/site/logo.svg')
  })

  await ok('normalizeCosKey：云 key / public/images 兼容 / 越界拒绝', () => {
    assert.equal(normalizeCosKey('images/site/content/a.png', 'images/site'), 'images/site/content/a.png')
    assert.equal(normalizeCosKey('public/images/content/a.png', 'images'), 'images/content/a.png')
    assert.equal(normalizeCosKey('/public/images/logo.svg', 'custom'), 'custom/logo.svg')
    assert.equal(normalizeCosKey('images/site/../secret.png', 'images/site'), null)
    assert.equal(normalizeCosKey('other/a.png', 'images/site'), null)
    assert.equal(normalizeCosKey('trash/2026/12/15/images/a.png', 'images'), null)
    assert.equal(normalizeCosKey('', 'images'), null)
  })

  await ok('cosKeyCategory：prefix 下第一段决定分类', () => {
    assert.equal(cosKeyCategory('images/site/content/a.png', 'images/site'), 'content')
    assert.equal(cosKeyCategory('images/site/assets/logo.svg', 'images/site'), 'assets')
    assert.equal(cosKeyCategory('images/site/raw/a.png', 'images/site'), '')
  })

  await ok('cosPublicUrl / encodeObjectPath：CDN 优先，默认域名回退，中文键编码', () => {
    assert.equal(
      cosPublicUrl(baseSettings, 'images/site/content/a b.png'),
      'https://cdn.example.com/images/site/content/a%20b.png'
    )
    assert.equal(
      cosPublicUrl({ ...baseSettings, domain: undefined }, 'images/a.png'),
      'https://demo-1250000000.cos.ap-guangzhou.myqcloud.com/images/a.png'
    )
    assert.equal(encodeObjectPath('images/中文/a.png'), 'images/%E4%B8%AD%E6%96%87/a.png')
  })

  await ok('createCosImageProvider：缺 bucket / region / 凭证时 test 返回可读错误', async () => {
    const noBucket = createCosImageProvider({ provider: 'cos' }, {})
    const r1 = await noBucket.test()
    assert.equal(r1.ok, false)
    assert.match(r1.message, /bucket/)

    const noRegion = createCosImageProvider(
      { provider: 'cos', bucket: 'demo-1250000000' },
      {}
    )
    const r2 = await noRegion.test()
    assert.equal(r2.ok, false)
    assert.match(r2.message, /region/)

    const noSecret = createCosImageProvider(
      { provider: 'cos', bucket: 'demo-1250000000', region: 'ap-guangzhou' },
      {}
    )
    const r3 = await noSecret.test()
    assert.equal(r3.ok, false)
    assert.match(r3.message, /凭证/)
  })

  console.log(`cos.test: ${passed} passed`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
