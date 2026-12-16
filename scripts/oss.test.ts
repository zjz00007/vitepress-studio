/**
 * 阿里云 OSS provider 纯函数单测（不联网、不要求安装可选 SDK ali-oss）。
 *
 * 回归锁：
 * - region 归一（cn-hangzhou → oss-cn-hangzhou、兼容粘贴完整 Endpoint）；
 * - 对象键/URL/分类派生规则与 COS 一致，prefix 不会出现双斜杠；
 * - 缺 bucket / region / 凭证时测试连接返回可读错误，而不是抛异常。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import {
  createOssImageProvider,
  isValidOssRegion,
  normalizeOssKey,
  normalizeOssRegion,
  ossKeyCategory,
  ossObjectKey,
  ossPrefix,
  ossPublicUrl
} from '../src/server/images/oss.js'
import { encodeObjectPath } from '../src/server/images/objectKeys.js'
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
  provider: 'oss',
  bucket: 'demo-bucket',
  region: 'oss-cn-hangzhou',
  domain: 'https://cdn.example.com/',
  prefix: '/images/site/'
}

async function main(): Promise<void> {
  await ok('normalizeOssRegion：补 oss- 前缀、兼容 Endpoint 与大小写；isValidOssRegion 校验', () => {
    assert.equal(normalizeOssRegion('cn-hangzhou'), 'oss-cn-hangzhou')
    assert.equal(normalizeOssRegion('oss-cn-beijing'), 'oss-cn-beijing')
    assert.equal(normalizeOssRegion('OSS-CN-SHENZHEN'), 'oss-cn-shenzhen')
    assert.equal(normalizeOssRegion('https://oss-cn-hangzhou.aliyuncs.com/'), 'oss-cn-hangzhou')
    assert.equal(normalizeOssRegion('oss-cn-hangzhou.aliyuncs.com'), 'oss-cn-hangzhou')
    assert.equal(normalizeOssRegion(''), '')
    assert.equal(isValidOssRegion('oss-cn-hangzhou'), true)
    assert.equal(isValidOssRegion('oss-us-west-1'), true)
    assert.equal(isValidOssRegion('hangzhou'), false)
    assert.equal(isValidOssRegion('oss-'), false)
  })

  await ok('ossPrefix / ossObjectKey：默认 images，分类与文件名正确拼接', () => {
    assert.equal(ossPrefix(undefined), 'images')
    assert.equal(ossPrefix('/custom/site/'), 'custom/site')
    assert.equal(ossPrefix('trash/site'), 'images')
    assert.equal(ossObjectKey(undefined, 'content', 'img-1.png'), 'images/content/img-1.png')
    assert.equal(ossObjectKey('/custom/site/', '', 'logo.svg'), 'custom/site/logo.svg')
  })

  await ok('normalizeOssKey：云 key / public/images 兼容 / 越界拒绝', () => {
    assert.equal(normalizeOssKey('images/site/content/a.png', 'images/site'), 'images/site/content/a.png')
    assert.equal(normalizeOssKey('public/images/content/a.png', 'images'), 'images/content/a.png')
    assert.equal(normalizeOssKey('/public/images/logo.svg', 'custom'), 'custom/logo.svg')
    assert.equal(normalizeOssKey('images/site/../secret.png', 'images/site'), null)
    assert.equal(normalizeOssKey('other/a.png', 'images/site'), null)
    assert.equal(normalizeOssKey('trash/2026/12/15/images/a.png', 'images'), null)
    assert.equal(normalizeOssKey('', 'images'), null)
  })

  await ok('ossKeyCategory：prefix 下第一段决定分类', () => {
    assert.equal(ossKeyCategory('images/site/content/a.png', 'images/site'), 'content')
    assert.equal(ossKeyCategory('images/site/assets/logo.svg', 'images/site'), 'assets')
    assert.equal(ossKeyCategory('images/site/raw/a.png', 'images/site'), '')
  })

  await ok('ossPublicUrl / encodeObjectPath：CDN 优先，默认 OSS 域名回退，中文键编码', () => {
    assert.equal(
      ossPublicUrl(baseSettings, 'images/site/content/a b.png'),
      'https://cdn.example.com/images/site/content/a%20b.png'
    )
    assert.equal(
      ossPublicUrl({ ...baseSettings, domain: undefined }, 'images/a.png'),
      'https://demo-bucket.oss-cn-hangzhou.aliyuncs.com/images/a.png'
    )
    // 用户只填 cn-hangzhou 时默认域名也要补成 oss-cn-hangzhou
    assert.equal(
      ossPublicUrl({ ...baseSettings, domain: undefined, region: 'cn-shanghai' }, 'images/a.png'),
      'https://demo-bucket.oss-cn-shanghai.aliyuncs.com/images/a.png'
    )
    assert.equal(encodeObjectPath('images/中文/a.png'), 'images/%E4%B8%AD%E6%96%87/a.png')
  })

  await ok('createOssImageProvider：缺 bucket / region / 凭证时 test 返回可读错误', async () => {
    const noBucket = createOssImageProvider({ provider: 'oss' }, {})
    const r1 = await noBucket.test()
    assert.equal(r1.ok, false)
    assert.equal(r1.provider, 'oss')
    assert.match(r1.message, /bucket/)

    const noRegion = createOssImageProvider({ provider: 'oss', bucket: 'demo-bucket' }, {})
    const r2 = await noRegion.test()
    assert.equal(r2.ok, false)
    assert.match(r2.message, /region/)

    const badRegion = createOssImageProvider(
      { provider: 'oss', bucket: 'demo-bucket', region: 'oss-' },
      { secretId: 'a', secretKey: 'b' }
    )
    const r3 = await badRegion.test()
    assert.equal(r3.ok, false)
    assert.match(r3.message, /region 格式/)

    const noSecret = createOssImageProvider(
      { provider: 'oss', bucket: 'demo-bucket', region: 'oss-cn-hangzhou' },
      {}
    )
    const r4 = await noSecret.test()
    assert.equal(r4.ok, false)
    assert.match(r4.message, /凭证/)
  })

  console.log(`oss.test: ${passed} passed`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
