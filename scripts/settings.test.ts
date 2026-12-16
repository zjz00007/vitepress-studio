/**
 * 工具级设置存储单测（用户目录 + 环境变量优先级）。
 *
 * 回归锁：
 * ① 非敏感设置与凭证分开存：settings.json 里绝不能出现密钥；
 * ② 环境变量成对出现时优先于文件；
 * ③ 保存时不把环境变量覆盖的 provider 落盘（否则下次启动会「记住」临时覆盖）；
 * ④ 密钥只以脱敏形式返回（mediaSecretState）。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  clearMediaSecrets,
  loadMediaSecrets,
  loadMediaSettings,
  maskSecret,
  mediaProviderConfigs,
  mediaProviderSource,
  mediaSecretState,
  saveMediaSecrets,
  saveMediaSettings,
  secretsFilePath,
  settingsFilePath,
  studioHomeDir
} from '../src/server/settings.js'

const ENV_KEYS = [
  'VP_STUDIO_HOME',
  'VP_STUDIO_MEDIA_PROVIDER',
  'VP_STUDIO_MEDIA_SECRET_ID',
  'VP_STUDIO_MEDIA_SECRET_KEY',
  'VP_STUDIO_MEDIA_SESSION_TOKEN'
] as const
const savedEnv = new Map<string, string | undefined>()
for (const key of ENV_KEYS) savedEnv.set(key, process.env[key])

function restoreEnv(): void {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-settings-'))
  process.env.VP_STUDIO_HOME = home
  delete process.env.VP_STUDIO_MEDIA_PROVIDER
  delete process.env.VP_STUDIO_MEDIA_SECRET_ID
  delete process.env.VP_STUDIO_MEDIA_SECRET_KEY
  delete process.env.VP_STUDIO_MEDIA_SESSION_TOKEN

  try {
    await ok('默认：本地 provider，无凭证', () => {
      assert.equal(path.resolve(studioHomeDir()), path.resolve(home))
      assert.ok(settingsFilePath().startsWith(path.resolve(home)))
      const s = loadMediaSettings()
      assert.equal(s.provider, 'local')
      assert.equal(mediaProviderSource(), 'default')
      assert.deepEqual(mediaSecretState(), {
        configured: false,
        secretId: null,
        sessionToken: false,
        source: 'none'
      })
    })

    await ok('saveMediaSettings：归一化域名/前缀，只写非敏感项', () => {
      const saved = saveMediaSettings({
        provider: 'cos',
        bucket: 'demo-1250000000',
        region: 'ap-shanghai',
        domain: 'https://cdn.example.com/',
        prefix: '/images/site/'
      })
      assert.equal(saved.provider, 'cos')
      assert.equal(saved.domain, 'https://cdn.example.com')
      assert.equal(saved.prefix, 'images/site')

      const loaded = loadMediaSettings()
      assert.equal(loaded.provider, 'cos')
      assert.equal(loaded.bucket, 'demo-1250000000')
      assert.equal(loaded.region, 'ap-shanghai')
      assert.equal(loaded.domain, 'https://cdn.example.com')
      assert.equal(loaded.prefix, 'images/site')
      assert.equal(mediaProviderSource(), 'file')

      const raw = fs.readFileSync(settingsFilePath(), 'utf-8')
      assert.ok(!/secret/i.test(raw), 'settings.json 不应出现 secret 字段')
      const file = JSON.parse(raw) as {
        media: { providers: Record<string, { bucket?: string }> }
      }
      assert.equal(file.media.providers.cos.bucket, 'demo-1250000000')
      assert.equal(file.media.providers.oss, undefined)
    })

    await ok('saveMediaSettings：CDN 域名省略协议时补 https，非法协议被忽略', () => {
      const saved = saveMediaSettings({ domain: 'cdn.example.com/' })
      assert.equal(saved.domain, 'https://cdn.example.com')
      const invalid = saveMediaSettings({ domain: 'ftp://cdn.example.com' })
      assert.equal(invalid.domain, undefined)
      const creds = saveMediaSettings({ domain: 'https://user:pass@cdn.example.com' })
      assert.equal(creds.domain, undefined)
      assert.equal(saveMediaSettings({ prefix: 'trash/site' }).prefix, undefined)
    })

    await ok('saveMediaSecrets：凭证只写 secrets.json，状态脱敏', () => {
      saveMediaSecrets({ secretId: 'AKID1234567890', secretKey: 'SECRET-KEY-VALUE' })
      assert.ok(fs.existsSync(secretsFilePath()))

      assert.deepEqual(mediaSecretState(), {
        configured: true,
        secretId: 'AKID****7890',
        sessionToken: false,
        source: 'file'
      })
      assert.equal(loadMediaSecrets().secretId, 'AKID1234567890')
      assert.equal(loadMediaSecrets().secretKey, 'SECRET-KEY-VALUE')

      assert.ok(
        !fs.readFileSync(settingsFilePath(), 'utf-8').includes('SECRET-KEY-VALUE'),
        '密钥绝不能出现在 settings.json'
      )
    })

    await ok('saveMediaSecrets：SessionToken 只返回是否配置，不返回内容；清空只删该字段', () => {
      saveMediaSecrets({ sessionToken: 'TMP-TOKEN-VALUE' })
      const state = mediaSecretState()
      assert.equal(state.sessionToken, true)
      assert.ok(!JSON.stringify(state).includes('TMP-TOKEN-VALUE'))
      assert.equal(loadMediaSecrets().sessionToken, 'TMP-TOKEN-VALUE')

      saveMediaSecrets({ sessionToken: '' })
      assert.equal(mediaSecretState().sessionToken, false)
      assert.equal(loadMediaSecrets().sessionToken, undefined)
      assert.equal(loadMediaSecrets().secretId, 'AKID1234567890')
      assert.equal(loadMediaSecrets().secretKey, 'SECRET-KEY-VALUE')
    })

    await ok('COS / OSS 凭证按后端分开保存，清除一个不影响另一个', () => {
      saveMediaSecrets(
        { secretId: 'OSSID12345678', secretKey: 'OSS-KEY-VALUE' },
        'oss'
      )
      assert.equal(mediaSecretState('cos').secretId, 'AKID****7890')
      assert.equal(mediaSecretState('oss').secretId, 'OSSI****5678')
      assert.equal(loadMediaSecrets('cos').secretKey, 'SECRET-KEY-VALUE')
      assert.equal(loadMediaSecrets('oss').secretKey, 'OSS-KEY-VALUE')

      const raw = JSON.parse(fs.readFileSync(secretsFilePath(), 'utf-8')) as {
        media: { secretId?: string; providers: Record<string, { secretId?: string }> }
      }
      assert.equal(raw.media.secretId, undefined, '不应再写旧版扁平凭证')
      assert.equal(raw.media.providers.cos.secretId, 'AKID1234567890')
      assert.equal(raw.media.providers.oss.secretId, 'OSSID12345678')

      clearMediaSecrets('oss')
      assert.equal(mediaSecretState('oss').configured, false)
      assert.equal(mediaSecretState('cos').configured, true)
    })

    await ok('环境变量：成对出现时优先于文件', () => {
      process.env.VP_STUDIO_MEDIA_SECRET_ID = 'AKIDENV00000000'
      process.env.VP_STUDIO_MEDIA_SECRET_KEY = 'ENV-KEY'
      const state = mediaSecretState()
      assert.equal(state.source, 'env')
      assert.equal(state.secretId, 'AKID****0000')
      assert.equal(state.sessionToken, false)
      assert.equal(loadMediaSecrets().secretKey, 'ENV-KEY')

      process.env.VP_STUDIO_MEDIA_PROVIDER = 'oss'
      assert.equal(loadMediaSettings().provider, 'oss')
      assert.equal(mediaProviderSource(), 'env')
    })

    await ok('保存时不会把环境变量覆盖的 provider 落盘', () => {
      saveMediaSettings({ provider: 'local', bucket: 'another-bucket' })
      // 环境变量仍然生效
      assert.equal(loadMediaSettings().provider, 'oss')
      // 文件里仍是之前保存的 cos（UI 保存时即使带着被 env 覆盖的 provider，也不应改写文件）
      const file = JSON.parse(fs.readFileSync(settingsFilePath(), 'utf-8')) as {
        media: { provider: string; providers: Record<string, { bucket?: string }> }
      }
      assert.equal(file.media.provider, 'cos')
      assert.equal(file.media.providers.cos.bucket, 'another-bucket')
    })

    await ok('切换 COS / OSS：配置互不覆盖，未配置的后端保持空白', () => {
      delete process.env.VP_STUDIO_MEDIA_PROVIDER
      saveMediaSettings({
        provider: 'oss',
        bucket: 'oss-bucket',
        region: 'oss-cn-hangzhou',
        domain: 'https://oss-cdn.example.com'
      })
      const configs = mediaProviderConfigs()
      assert.equal(configs.cos?.bucket, 'another-bucket')
      assert.equal(configs.cos?.region, 'ap-shanghai')
      assert.equal(configs.oss?.bucket, 'oss-bucket')
      assert.equal(configs.oss?.domain, 'https://oss-cdn.example.com')
      assert.equal(loadMediaSettings().provider, 'oss')
      assert.equal(loadMediaSettings().bucket, 'oss-bucket')

      saveMediaSettings({ provider: 'cos', bucket: 'cos-bucket-2' })
      assert.equal(mediaProviderConfigs().oss?.bucket, 'oss-bucket')
      assert.equal(mediaProviderConfigs().cos?.bucket, 'cos-bucket-2')
      assert.equal(loadMediaSettings().provider, 'cos')
      assert.equal(loadMediaSettings().bucket, 'cos-bucket-2')
    })

    await ok('clearMediaSecrets：清除后回到未配置', () => {
      delete process.env.VP_STUDIO_MEDIA_SECRET_ID
      delete process.env.VP_STUDIO_MEDIA_SECRET_KEY
      clearMediaSecrets()
      assert.deepEqual(mediaSecretState(), {
        configured: false,
        secretId: null,
        sessionToken: false,
        source: 'none'
      })
      assert.equal(loadMediaSecrets().secretId, undefined)
    })

    await ok('旧版扁平配置/凭证切换后端：归属旧后端，不串到新后端', () => {
      const previousHome = process.env.VP_STUDIO_HOME
      const legacyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-settings-legacy-'))
      process.env.VP_STUDIO_HOME = legacyHome
      try {
        fs.writeFileSync(
          settingsFilePath(),
          JSON.stringify({
            media: { provider: 'cos', bucket: 'legacy-cos', region: 'ap-shanghai' }
          })
        )
        fs.writeFileSync(
          secretsFilePath(),
          JSON.stringify({
            media: { secretId: 'AKIDLEGACY1234', secretKey: 'LEGACY-KEY' }
          })
        )

        const before = loadMediaSettings()
        assert.equal(before.provider, 'cos')
        assert.equal(before.bucket, 'legacy-cos')
        assert.equal(mediaSecretState('cos').configured, true)

        saveMediaSettings({ provider: 'oss', bucket: 'oss-bucket', region: 'oss-cn-hangzhou' })
        assert.equal(loadMediaSettings().provider, 'oss')
        assert.equal(mediaSecretState('oss').configured, false)
        assert.equal(mediaSecretState('cos').configured, true)

        saveMediaSecrets({ secretId: 'OSSNEW123456', secretKey: 'OSS-KEY' }, 'oss')
        assert.equal(mediaSecretState('cos').secretId, maskSecret('AKIDLEGACY1234'))
        assert.equal(mediaSecretState('oss').configured, true)

        saveMediaSettings({ provider: 'cos' })
        assert.equal(loadMediaSettings().provider, 'cos')
        assert.equal(loadMediaSettings().bucket, 'legacy-cos')
      } finally {
        process.env.VP_STUDIO_HOME = previousHome
        fs.rmSync(legacyHome, { recursive: true, force: true })
      }
    })

    await ok('maskSecret：短串不泄露长度，长串保留首尾', () => {
      assert.equal(maskSecret(undefined), null)
      assert.equal(maskSecret('short'), '****')
      assert.equal(maskSecret('AKID1234567890'), 'AKID****7890')
    })

    console.log(`settings.test: ${passed} passed`)
  } finally {
    restoreEnv()
    fs.rmSync(home, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
