/**
 * 腾讯云 COS 图片 provider（服务端代理上传）。
 *
 * 设计取舍：
 * - 浏览器只把 base64 发给 Studio 服务端，由服务端用 SDK 写 COS：
 *   不需要桶 CORS、不需要 STS 临时密钥，也不把 SecretKey 发到浏览器。
 * - SDK 是**可选依赖**，只在真正用到 COS 时动态 import；没装时给明确安装提示，
 *   不把它塞进主包依赖。
 * - Studio 内预览走 302 到**短时签名地址**（兼容私有桶 / Referer 防盗链）；
 *   写进 Markdown 的图片 URL 仍是公开/CDN 地址，站点发布后的访问方式不变。
 * - 删除直接调用 deleteObject，不再复制 trash/；云端对象删除后不可恢复，
 *   需要保留历史版本的桶请自行开启版本控制。
 */
import path from 'node:path'
import type { ImageItem, MediaTestResult, UploadResponse } from '../../shared/types.js'
import type { MediaSecretValues, MediaSettings } from '../settings.js'
import { importOptionalDependency, OptionalDependencyMissingError } from '../optionalDeps.js'
import { ImageProviderError } from './errors.js'
import { IMAGE_CATEGORIES, MAX_UPLOAD_BYTES, detectImageType, timestampName } from './local.js'
import {
  OBJECT_DEFAULT_PREFIX,
  OBJECT_IMAGE_EXTENSIONS,
  encodeObjectPath,
  keyCategory,
  normalizeObjectKey,
  objectKey,
  objectPrefix
} from './objectKeys.js'
import type {
  ImageProvider,
  ImageReadResult,
  ImageUploadInput
} from './provider.js'

// 对象键规则已抽到 objectKeys.ts（与 OSS 共用）；保留原有导出名供既有调用方/测试使用
export { encodeObjectPath }
export const COS_DEFAULT_PREFIX = OBJECT_DEFAULT_PREFIX
export const cosPrefix = objectPrefix
export const cosObjectKey = objectKey
export const cosKeyCategory = keyCategory
export const normalizeCosKey = normalizeObjectKey

interface CosConfig {
  bucket: string
  region: string
  secretId: string
  secretKey: string
  sessionToken?: string
}

/** 公网/CDN 地址：优先自定义域名，否则走 COS 默认域名 */
export function cosPublicUrl(
  settings: Pick<MediaSettings, 'bucket' | 'region' | 'domain'>,
  key: string
): string {
  const encoded = encodeObjectPath(key)
  const domain = settings.domain?.replace(/\/+$/, '')
  if (domain) return `${domain}/${encoded}`
  return `https://${settings.bucket}.cos.${settings.region}.myqcloud.com/${encoded}`
}

type CosCtor = new (opts: Record<string, unknown>) => any

let cachedCtor: CosCtor | null = null

/** 动态加载可选 SDK；未安装时提示到「媒体资源 → 存储设置」可视化安装 */
async function loadCosSdk(projectRoot?: string): Promise<CosCtor> {
  if (cachedCtor) return cachedCtor
  let mod: any
  try {
    mod = await importOptionalDependency('cos', projectRoot)
  } catch (e) {
    if (e instanceof OptionalDependencyMissingError) {
      throw new ImageProviderError(e.message, 501)
    }
    throw new ImageProviderError(`cos-nodejs-sdk-v5 加载失败：${(e as Error).message}`, 500)
  }
  if (typeof mod !== 'function') {
    throw new ImageProviderError('cos-nodejs-sdk-v5 加载失败：模块导出不是构造函数', 500)
  }
  cachedCtor = mod as CosCtor
  return cachedCtor
}

/** 统一把 SDK 回调转成 Promise；保留 this 绑定 */
function callCos<T>(client: any, method: string, params: Record<string, unknown>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    try {
      client[method](params, (err: unknown, data: T) => {
        if (err) reject(err)
        else resolve(data)
      })
    } catch (e) {
      reject(e)
    }
  })
}

function wrapCosError(action: string, err: unknown): ImageProviderError {
  const e = err as {
    statusCode?: number
    code?: string
    message?: string
    error?: { Code?: string; Message?: string }
  }
  const code = e?.error?.Code ?? e?.code
  const message = e?.error?.Message ?? e?.message ?? String(err)
  const notFound = code === 'NoSuchKey' || code === 'NoSuchBucket' || e?.statusCode === 404
  return new ImageProviderError(`COS ${action}失败：${message}`, notFound ? 404 : 502)
}

function requireConfig(settings: MediaSettings, secrets: MediaSecretValues): CosConfig {
  if (!settings.bucket) throw new ImageProviderError('COS 未配置 bucket（存储桶名称）', 400)
  if (!settings.region) throw new ImageProviderError('COS 未配置 region（存储桶地域，如 ap-guangzhou）', 400)
  if (!secrets.secretId || !secrets.secretKey) {
    throw new ImageProviderError('COS 未配置凭证（SecretId / SecretKey，或在环境变量中提供）', 400)
  }
  return {
    bucket: settings.bucket,
    region: settings.region,
    secretId: secrets.secretId,
    secretKey: secrets.secretKey,
    sessionToken: secrets.sessionToken
  }
}

export function createCosImageProvider(
  settings: MediaSettings,
  secrets: MediaSecretValues,
  projectRoot?: string
): ImageProvider {
  let clientPromise: Promise<any> | null = null

  async function getClient(): Promise<{ client: any; config: CosConfig }> {
    const config = requireConfig(settings, secrets)
    if (!clientPromise) {
      clientPromise = (async () => {
        const Cos = await loadCosSdk(projectRoot)
        return new Cos({
          SecretId: config.secretId,
          SecretKey: config.secretKey,
          ...(config.sessionToken ? { SecurityToken: config.sessionToken } : {})
        })
      })().catch((e) => {
        // 失败不缓存（例如 SDK 还没装）：可视化安装完成后同一 provider 实例也能恢复
        clientPromise = null
        throw e
      })
    }
    return { client: await clientPromise, config }
  }

  return {
    id: 'cos',

    async upload(input: ImageUploadInput): Promise<UploadResponse> {
      const data = input.data
      if (!data || data.length === 0) throw new ImageProviderError('图片内容为空')
      if (data.length > MAX_UPLOAD_BYTES) {
        const mb = (data.length / 1024 / 1024).toFixed(1)
        throw new ImageProviderError(
          `图片过大（${mb} MB），单张上限 ${MAX_UPLOAD_BYTES / 1024 / 1024} MB，请先压缩后再上传`
        )
      }

      const type = detectImageType(data)
      if (!type) {
        throw new ImageProviderError('不支持的图片格式（仅支持 png / jpg / gif / webp / svg / ico / avif / bmp）')
      }

      const cat = input.category && IMAGE_CATEGORIES.has(input.category) ? input.category : ''
      const key = cosObjectKey(settings.prefix, cat, timestampName(type.ext))
      const { client, config } = await getClient()

      try {
        await callCos(client, 'putObject', {
          Bucket: config.bucket,
          Region: config.region,
          Key: key,
          Body: data,
          ContentLength: data.length,
          ContentType: type.mime,
          CacheControl: 'public, max-age=31536000, immutable'
        })
      } catch (e) {
        throw wrapCosError('上传', e)
      }

      return { url: cosPublicUrl(settings, key), category: cat }
    },

    async list(): Promise<ImageItem[]> {
      const { client, config } = await getClient()
      const prefix = `${cosPrefix(settings.prefix)}/`
      const out: ImageItem[] = []
      let marker: string | undefined

      // 分页读取；限制页数，避免误配巨大桶时把内存/请求拖垮
      for (let page = 0; page < 50; page++) {
        let res: any
        try {
          res = await callCos(client, 'getBucket', {
            Bucket: config.bucket,
            Region: config.region,
            Prefix: prefix,
            MaxKeys: 1000,
            ...(marker ? { Marker: marker } : {})
          })
        } catch (e) {
          throw wrapCosError('读取列表', e)
        }

        const contents = Array.isArray(res?.Contents) ? res.Contents : []
        for (const obj of contents) {
          const key = typeof obj?.Key === 'string' ? obj.Key : ''
          if (!key || key.endsWith('/')) continue
          if (key.startsWith('trash/')) continue
          if (!OBJECT_IMAGE_EXTENSIONS.has(path.posix.extname(key).toLowerCase())) continue
          const when = obj.LastModified ? new Date(obj.LastModified) : null
          out.push({
            name: path.posix.basename(key),
            path: key,
            url: cosPublicUrl(settings, key),
            category: cosKeyCategory(key, settings.prefix),
            size: Number(obj.Size) || 0,
            mtime: when && !Number.isNaN(when.getTime()) ? when.toISOString() : new Date(0).toISOString()
          })
        }

        const truncated = res?.IsTruncated === true || res?.IsTruncated === 'true'
        if (!truncated) break
        const lastKey =
          contents.length > 0 && typeof contents[contents.length - 1]?.Key === 'string'
            ? (contents[contents.length - 1].Key as string)
            : undefined
        // 未使用 Delimiter 时 COS 可能只返回 IsTruncated，不返回 NextMarker，用最后一条 Key 续页
        marker =
          typeof res?.NextMarker === 'string' && res.NextMarker ? res.NextMarker : lastKey
        if (!marker) break
      }

      out.sort((a, b) => b.mtime.localeCompare(a.mtime))
      return out
    },

    async read(relPath: string): Promise<ImageReadResult | null> {
      const key = normalizeCosKey(relPath, settings.prefix)
      if (!key || !settings.bucket || !settings.region) return null
      const { client, config } = await getClient()
      // Studio 预览用签名地址：即使桶是私有的，或开了 Referer 防盗链（localhost 不在白名单），
      // 浏览器也能显示缩略图。写进 Markdown 的 ImageItem.url 仍然是公开/CDN 地址。
      let url: string
      try {
        url = await new Promise<string>((resolve, reject) => {
          client.getObjectUrl(
            {
              Bucket: config.bucket,
              Region: config.region,
              Key: key,
              Sign: true,
              Expires: 3600
            },
            (err: unknown, data: { Url?: string }) => {
              if (err) reject(err)
              else if (data?.Url) resolve(data.Url)
              else reject(new Error('签名结果为空'))
            }
          )
        })
      } catch (e) {
        throw wrapCosError('生成预览地址', e)
      }
      return { kind: 'redirect', url }
    },

    async remove(relPath: string): Promise<void> {
      const key = normalizeCosKey(relPath, settings.prefix)
      if (!key) throw new ImageProviderError('图片不存在或路径非法')
      const { client, config } = await getClient()

      try {
        await callCos(client, 'deleteObject', {
          Bucket: config.bucket,
          Region: config.region,
          Key: key
        })
      } catch (e) {
        throw wrapCosError('删除', e)
      }
    },

    async test(): Promise<MediaTestResult> {
      try {
        const { client, config } = await getClient()
        const key = `${cosPrefix(settings.prefix)}/.studio-check-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 8)}.txt`
        await callCos(client, 'putObject', {
          Bucket: config.bucket,
          Region: config.region,
          Key: key,
          Body: Buffer.from('ok'),
          ContentLength: 2,
          ContentType: 'text/plain'
        })
        let cleanup = ''
        try {
          await callCos(client, 'deleteObject', {
            Bucket: config.bucket,
            Region: config.region,
            Key: key
          })
        } catch {
          cleanup = '（探测对象删除失败，请在 COS 控制台手动清理）'
        }
        return {
          ok: true,
          provider: 'cos',
          message: `COS 连接正常：${config.bucket} / ${config.region} 可写${cleanup}`,
          detail: key
        }
      } catch (e) {
        const message =
          e instanceof ImageProviderError
            ? e.message
            : wrapCosError('测试连接', e).message
        return { ok: false, provider: 'cos', message }
      }
    }
  }
}
