/**
 * Studio 工具级设置（**不是站点配置**）。
 *
 * 分层原则（接 COS/OSS 时尤其重要）：
 * - 非敏感设置（provider / bucket / region / 域名 / 前缀）→ 本文件；
 * - 凭证（secretId / secretKey / sessionToken）→ secrets.json，永远不进 studio.config.json。
 *
 * 存储位置跟「人」走，不跟项目走：
 *   %USERPROFILE%\.vitepress-studio\settings.json
 *   %USERPROFILE%\.vitepress-studio\secrets.json
 * 可用 VP_STUDIO_HOME 覆盖（测试 / 便携部署）。这样：
 * - 凭证不会随项目提交进 git；
 * - 不会进 .studio/backup 的 20 份备份；
 * - 不会出现在 diff 预览、SSE、日志里。
 *
 * 环境变量优先级最高（CI / 服务器部署）：
 *   VP_STUDIO_MEDIA_PROVIDER / _SECRET_ID / _SECRET_KEY / _SESSION_TOKEN
 *
 * COS / OSS 的配置与凭证**按后端分开存**：切换存储后端时，表单只读取当前后端
 * 自己的配置，不会把 COS 的 bucket / region / 密钥带到 OSS。旧版单后端文件仍可读：
 * 顶层 bucket / region / domain / prefix / secretId 等会视为「当前生效后端」的配置，
 * 下一次保存时自动迁移到 providers 结构。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  MediaCloudProviderId,
  MediaProviderId,
  MediaSecretState
} from '../shared/types.js'

export interface MediaProviderConfig {
  bucket?: string
  region?: string
  domain?: string
  /** 对象键前缀，已归一（无首尾斜杠），如 images/docs */
  prefix?: string
}

export interface MediaSettings extends MediaProviderConfig {
  provider: MediaProviderId
}

export interface MediaSecretValues {
  secretId?: string
  secretKey?: string
  sessionToken?: string
}

type ProviderConfigMap = Partial<Record<MediaProviderId, MediaProviderConfig>>
type ProviderSecretMap = Partial<Record<MediaProviderId, MediaSecretValues>>

/** 用户级数据目录（与具体项目无关） */
export function studioHomeDir(): string {
  const custom = process.env.VP_STUDIO_HOME?.trim()
  return custom ? path.resolve(custom) : path.join(os.homedir(), '.vitepress-studio')
}

export function settingsFilePath(): string {
  return path.join(studioHomeDir(), 'settings.json')
}

export function secretsFilePath(): string {
  return path.join(studioHomeDir(), 'secrets.json')
}

function readJsonObject(file: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** 原子写 + 0600。Windows 上 chmod 是 no-op，但 %USERPROFILE% 本身已按用户隔离。 */
function writeJsonPrivate(file: string, value: unknown): void {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 })
  try {
    fs.renameSync(tmp, file)
  } catch {
    // 极少数文件系统不允许 rename 覆盖：退化为先删后改名
    fs.rmSync(file, { force: true })
    fs.renameSync(tmp, file)
  }
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    /* Windows 无 POSIX 权限位，忽略 */
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
}

function normalizeProvider(v: unknown): MediaProviderId | undefined {
  return v === 'local' || v === 'cos' || v === 'oss' ? v : undefined
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function normalizePrefix(v: unknown): string | undefined {
  const s = str(v)
  if (!s) return undefined
  // 去掉首尾斜杠，并丢弃 . / .. 段，避免对象键出现奇怪的回退路径
  const parts = s
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
  // trash/ 是历史对象保留命名空间，不允许用作对象键前缀
  if (parts[0]?.toLowerCase() === 'trash') return undefined
  return parts.join('/') || undefined
}

/** CDN 域名归一：允许不写协议（默认 https），去掉末尾斜杠，只接受 http(s) */
function normalizeDomain(v: unknown): string | undefined {
  const s = str(v)
  if (!s) return undefined
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.username || url.password) return undefined
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return undefined
  }
}

/** 读取 settings.json 里的 media 段（不含环境变量） */
function fileMedia(): Record<string, unknown> {
  const media = readJsonObject(settingsFilePath())?.media
  return isObject(media) ? media : {}
}

/** 读取 secrets.json 里的 media 段 */
function fileSecrets(): Record<string, unknown> {
  const media = readJsonObject(secretsFilePath())?.media
  return isObject(media) ? media : {}
}

/** 当前生效后端：环境变量 > 文件里的 provider > local */
function effectiveProvider(media: Record<string, unknown> = fileMedia()): MediaProviderId {
  return (
    normalizeProvider(process.env.VP_STUDIO_MEDIA_PROVIDER?.trim()) ??
    normalizeProvider(media.provider) ??
    'local'
  )
}

function normalizeProviderConfig(raw: unknown): MediaProviderConfig {
  const o = isObject(raw) ? raw : {}
  return {
    bucket: str(o.bucket),
    region: str(o.region),
    domain: normalizeDomain(o.domain),
    prefix: normalizePrefix(o.prefix)
  }
}

function configHasValues(c: MediaProviderConfig): boolean {
  return Boolean(c.bucket || c.region || c.domain || c.prefix)
}

function configToObject(c: MediaProviderConfig): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of ['bucket', 'region', 'domain', 'prefix'] as const) {
    const value = c[key]
    if (value) out[key] = value
  }
  return out
}

/**
 * 读取所有后端的配置。
 * 兼容旧版：没有 providers 时，顶层 bucket / region / ... 属于当前文件 provider。
 */
function providerConfigsFrom(media: Record<string, unknown>): ProviderConfigMap {
  const out: ProviderConfigMap = {}
  const rawProviders = media.providers
  if (isObject(rawProviders)) {
    for (const p of ['local', 'cos', 'oss'] as const) {
      if (hasOwn(rawProviders, p)) {
        out[p] = normalizeProviderConfig(rawProviders[p])
      }
    }
  }

  const fileProvider = normalizeProvider(media.provider)
  if (fileProvider && !out[fileProvider]) {
    const legacy = normalizeProviderConfig(media)
    if (configHasValues(legacy)) out[fileProvider] = legacy
  }
  return out
}

/** 所有云后端已保存的配置（供存储设置弹窗按后端回填） */
export function mediaProviderConfigs(): Partial<Record<MediaCloudProviderId, MediaProviderConfig>> {
  const all = providerConfigsFrom(fileMedia())
  return { cos: all.cos, oss: all.oss }
}

/** 解析当前生效的媒体设置（环境变量 > 用户级文件 > 默认本地） */
export function loadMediaSettings(): MediaSettings {
  const media = fileMedia()
  const provider = effectiveProvider(media)
  const config = providerConfigsFrom(media)[provider] ?? {}
  return { provider, ...config }
}

/** provider 的生效来源（设置页据此提示「环境变量覆盖，改了也不会生效」） */
export function mediaProviderSource(): 'env' | 'file' | 'default' {
  if (normalizeProvider(process.env.VP_STUDIO_MEDIA_PROVIDER?.trim())) return 'env'
  if (normalizeProvider(fileMedia().provider)) return 'file'
  return 'default'
}

/**
 * 保存非敏感设置（只改目标后端自己的配置）。
 * - 目标后端 = patch.provider（环境变量覆盖时仍写文件里的 provider）
 * - 字段缺省 = 保留该后端原值；空串 = 清除该字段
 */
export function saveMediaSettings(patch: Partial<MediaSettings>): MediaSettings {
  const media = fileMedia()
  const envProvider = normalizeProvider(process.env.VP_STUDIO_MEDIA_PROVIDER?.trim())
  const fileProvider = normalizeProvider(media.provider) ?? 'local'
  // env 覆盖 provider 时，UI 仍可能把「当前生效值」带回来；不能让它改写文件里的 provider
  const targetProvider = envProvider
    ? fileProvider
    : normalizeProvider(patch.provider) ?? fileProvider

  const configs = providerConfigsFrom(media)
  const existing = configs[targetProvider] ?? {}
  const next: MediaProviderConfig = {
    bucket: patch.bucket !== undefined ? str(patch.bucket) : existing.bucket,
    region: patch.region !== undefined ? str(patch.region) : existing.region,
    domain:
      patch.domain !== undefined
        ? normalizeDomain(patch.domain)
        : existing.domain,
    prefix: patch.prefix !== undefined ? normalizePrefix(patch.prefix) : existing.prefix
  }

  if (configHasValues(next)) configs[targetProvider] = next
  else delete configs[targetProvider]

  const outProviders: Record<string, Record<string, string>> = {}
  for (const p of ['local', 'cos', 'oss'] as const) {
    const c = configs[p]
    if (c && configHasValues(c)) outProviders[p] = configToObject(c)
  }

  const nextMedia: Record<string, unknown> = { ...media, provider: targetProvider }
  // 旧版顶层字段迁移到 providers 后不再保留，避免两套数据漂移
  for (const key of ['bucket', 'region', 'domain', 'prefix'] as const) delete nextMedia[key]
  if (Object.keys(outProviders).length > 0) nextMedia.providers = outProviders
  else delete nextMedia.providers

  // 旧版扁平凭证没有 provider 归属：在切后端前先归到旧后端，
  // 否则切到 OSS 后保存凭据时会把 COS 的旧凭证当成 OSS 的覆盖掉。
  if (targetProvider !== fileProvider) migrateLegacySecrets(fileProvider)

  const root = readJsonObject(settingsFilePath()) ?? {}
  writeJsonPrivate(settingsFilePath(), { ...root, media: nextMedia })
  return { provider: targetProvider, ...next }
}

/** 把旧版扁平凭证迁移到指定后端（仅当文件里还没有 providers 结构时） */
function migrateLegacySecrets(provider: MediaProviderId): void {
  if (provider === 'local') return
  const media = fileSecrets()
  const rawProviders = isObject(media.providers)
    ? { ...(media.providers as ProviderSecretMap) }
    : {}
  if (hasOwn(rawProviders, provider)) return

  const legacy = normalizeSecretValues(media)
  if (!secretHasValues(legacy)) return
  rawProviders[provider] = legacy

  const outProviders: Record<string, Record<string, string>> = {}
  for (const [p, value] of Object.entries(rawProviders)) {
    if (value && secretHasValues(value)) outProviders[p] = secretToObject(value)
  }
  const nextMedia: Record<string, unknown> = { ...media }
  for (const key of ['secretId', 'secretKey', 'sessionToken'] as const) delete nextMedia[key]
  if (Object.keys(outProviders).length > 0) nextMedia.providers = outProviders
  else delete nextMedia.providers

  const root = readJsonObject(secretsFilePath()) ?? {}
  writeJsonPrivate(secretsFilePath(), { ...root, media: nextMedia })
}

function normalizeSecretValues(raw: unknown): MediaSecretValues {
  const o = isObject(raw) ? raw : {}
  return {
    secretId: str(o.secretId),
    secretKey: str(o.secretKey),
    sessionToken: str(o.sessionToken)
  }
}

function secretHasValues(s: MediaSecretValues): boolean {
  return Boolean(s.secretId || s.secretKey || s.sessionToken)
}

function secretToObject(s: MediaSecretValues): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of ['secretId', 'secretKey', 'sessionToken'] as const) {
    const value = s[key]
    if (value) out[key] = value
  }
  return out
}

function envMediaSecrets(): MediaSecretValues {
  return {
    secretId: str(process.env.VP_STUDIO_MEDIA_SECRET_ID),
    secretKey: str(process.env.VP_STUDIO_MEDIA_SECRET_KEY),
    sessionToken: str(process.env.VP_STUDIO_MEDIA_SESSION_TOKEN)
  }
}

/**
 * 读取某个后端的文件凭证。
 * 没有 providers 的旧文件：顶层凭证属于「当前生效后端」。
 */
function fileProviderSecrets(
  provider: MediaCloudProviderId,
  media: Record<string, unknown> = fileSecrets()
): MediaSecretValues {
  const rawProviders = media.providers
  if (isObject(rawProviders) && hasOwn(rawProviders, provider)) {
    return normalizeSecretValues(rawProviders[provider])
  }
  if (provider === effectiveProvider()) return normalizeSecretValues(media)
  return {}
}

/** 读取凭证（环境变量成对出现时优先，否则用当前后端的用户级文件） */
export function loadMediaSecrets(provider?: MediaCloudProviderId): MediaSecretValues {
  const target = provider ?? effectiveProvider()
  if (target === 'local') return {}
  const env = envMediaSecrets()
  if (env.secretId && env.secretKey && target === effectiveProvider()) return env
  return fileProviderSecrets(target)
}

/** 凭证状态（**只返回脱敏信息**，供设置页 / 诊断使用） */
export function mediaSecretState(provider?: MediaCloudProviderId): MediaSecretState {
  const target = provider ?? effectiveProvider()
  if (target === 'local') {
    return { configured: false, secretId: null, sessionToken: false, source: 'none' }
  }
  const env = envMediaSecrets()
  if (env.secretId && env.secretKey && target === effectiveProvider()) {
    return {
      configured: true,
      secretId: maskSecret(env.secretId),
      sessionToken: Boolean(env.sessionToken),
      source: 'env'
    }
  }

  const s = fileProviderSecrets(target)
  return s.secretId && s.secretKey
    ? {
        configured: true,
        secretId: maskSecret(s.secretId),
        sessionToken: Boolean(s.sessionToken),
        source: 'file'
      }
    : { configured: false, secretId: null, sessionToken: false, source: 'none' }
}

/**
 * 保存某个后端的凭证（传空串表示清除该字段）。
 * 旧版顶层凭证会先迁移到 providers，避免保存 OSS 时丢掉 COS 的凭证。
 */
export function saveMediaSecrets(
  patch: MediaSecretValues,
  provider?: MediaCloudProviderId
): void {
  const media = fileSecrets()
  const effective = effectiveProvider()
  const target = provider ?? effective

  const rawProviders: ProviderSecretMap = isObject(media.providers)
    ? { ...(media.providers as ProviderSecretMap) }
    : {}
  if (!hasOwn(rawProviders, effective)) {
    const legacy = normalizeSecretValues(media)
    if (secretHasValues(legacy)) rawProviders[effective] = legacy
  }

  const current = normalizeSecretValues(rawProviders[target])
  for (const key of ['secretId', 'secretKey', 'sessionToken'] as const) {
    if (patch[key] === undefined) continue
    const value = str(patch[key])
    if (value) current[key] = value
    else delete current[key]
  }

  if (secretHasValues(current)) rawProviders[target] = current
  else delete rawProviders[target]

  const outProviders: Record<string, Record<string, string>> = {}
  for (const [p, value] of Object.entries(rawProviders)) {
    if (value && secretHasValues(value)) outProviders[p] = secretToObject(value)
  }

  const nextMedia: Record<string, unknown> = { ...media }
  // 旧版扁平凭证不再保留
  for (const key of ['secretId', 'secretKey', 'sessionToken'] as const) delete nextMedia[key]
  if (Object.keys(outProviders).length > 0) nextMedia.providers = outProviders
  else delete nextMedia.providers

  const root = readJsonObject(secretsFilePath()) ?? {}
  writeJsonPrivate(secretsFilePath(), { ...root, media: nextMedia })
}

/** 清除凭证；指定 provider 时只清该后端，缺省时清全部 */
export function clearMediaSecrets(provider?: MediaCloudProviderId): void {
  if (!provider) {
    fs.rmSync(secretsFilePath(), { force: true })
    return
  }

  const media = fileSecrets()
  const effective = effectiveProvider()
  const rawProviders: ProviderSecretMap = isObject(media.providers)
    ? { ...(media.providers as ProviderSecretMap) }
    : {}
  if (!hasOwn(rawProviders, effective)) {
    const legacy = normalizeSecretValues(media)
    if (secretHasValues(legacy)) rawProviders[effective] = legacy
  }
  delete rawProviders[provider]

  const outProviders: Record<string, Record<string, string>> = {}
  for (const [p, value] of Object.entries(rawProviders)) {
    if (value && secretHasValues(value)) outProviders[p] = secretToObject(value)
  }

  const nextMedia: Record<string, unknown> = { ...media }
  for (const key of ['secretId', 'secretKey', 'sessionToken'] as const) delete nextMedia[key]
  if (Object.keys(outProviders).length > 0) nextMedia.providers = outProviders
  else delete nextMedia.providers

  const root = readJsonObject(secretsFilePath()) ?? {}
  writeJsonPrivate(secretsFilePath(), { ...root, media: nextMedia })
}

/** 密钥脱敏：AKID1234567890 → AKID****7890 */
export function maskSecret(id?: string): string | null {
  if (!id) return null
  return id.length <= 8 ? '****' : `${id.slice(0, 4)}****${id.slice(-4)}`
}
