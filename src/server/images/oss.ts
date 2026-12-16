/**
 * 阿里云 OSS 图片 provider（服务端代理上传），与 COS 实现保持同一套行为语义：
 *
 * - 浏览器只把 base64 发给 Studio 服务端，由服务端用官方 SDK `ali-oss` 写桶：
 *   不需要桶 CORS、不需要 STS 临时密钥，也不把 AccessKey Secret 发到浏览器。
 * - SDK 是**可选依赖**，只在真正用到 OSS 时动态 import；未安装时由设置页可视化一键安装
 *   （落点是 Studio 用户目录 deps/，不修改站点项目 package.json），不塞进主包依赖。
 * - Studio 内预览走 302 到**短时签名地址**（兼容私有桶 / Referer 防盗链）；
 *   写进 Markdown 的图片 URL 仍是公开/CDN 地址，站点发布后的访问方式不变。
 * - 删除直接调用 delete，不再复制 trash/；云端对象删除后不可恢复，
 *   需要保留历史版本的桶请自行开启版本控制。
 * - 对象键规则（prefix / 分类 / trash / public/images 映射）与 COS 共用 images/objectKeys.ts。
 */
import path from 'node:path'
import type { ImageItem, MediaTestResult, UploadResponse } from '../../shared/types.js'
import type { MediaSecretValues, MediaSettings } from '../settings.js'
import { importOptionalDependency, OptionalDependencyMissingError } from '../optionalDeps.js'
import { ImageProviderError } from './errors.js'
import { IMAGE_CATEGORIES, MAX_UPLOAD_BYTES, detectImageType, timestampName } from './local.js'
import {
  OBJECT_IMAGE_EXTENSIONS,
  encodeObjectPath,
  keyCategory,
  normalizeObjectKey,
  objectKey,
  objectPrefix
} from './objectKeys.js'
import type { ImageProvider, ImageReadResult, ImageUploadInput } from './provider.js'

// 与 COS 同名的键规则工具（语义完全一致）
export const ossPrefix = objectPrefix
export const ossObjectKey = objectKey
export const ossKeyCategory = keyCategory
export const normalizeOssKey = normalizeObjectKey

interface OssConfig {
  bucket: string
  /** 已归一为 oss-<region>（ali-oss SDK 认这种形态） */
  region: string
  accessKeyId: string
  accessKeySecret: string
  stsToken?: string
}

/**
 * 归一 OSS region：用户可能填 `cn-hangzhou`、`oss-cn-hangzhou` 或带主机名的
 * `oss-cn-hangzhou.aliyuncs.com`；ali-oss 需要 `oss-cn-hangzhou` 这种形态。
 */
export function normalizeOssRegion(region?: string | null): string {
  let r = String(region ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
  if (!r) return ''
  // 允许直接粘贴控制台的 Endpoint（oss-cn-hangzhou.aliyuncs.com）
  if (r.includes('.')) r = r.split('.')[0]
  if (!r.startsWith('oss-')) r = `oss-${r}`
  return r
}

export function isValidOssRegion(region: string): boolean {
  return /^oss-[a-z0-9][a-z0-9-]*$/.test(region)
}

/** 公网/CDN 地址：优先自定义域名，否则走 OSS 默认外网域名 */
export function ossPublicUrl(
  settings: Pick<MediaSettings, 'bucket' | 'region' | 'domain'>,
  key: string
): string {
  const encoded = encodeObjectPath(key)
  const domain = settings.domain?.replace(/\/+$/, '')
  if (domain) return `${domain}/${encoded}`
  return `https://${settings.bucket}.${normalizeOssRegion(settings.region)}.aliyuncs.com/${encoded}`
}

type OssCtor = new (opts: Record<string, unknown>) => any

let cachedCtor: OssCtor | null = null

/** 动态加载可选 SDK；未安装时提示到「媒体资源 → 存储设置」可视化安装 */
async function loadOssSdk(projectRoot?: string): Promise<OssCtor> {
  if (cachedCtor) return cachedCtor
  let mod: any
  try {
    mod = await importOptionalDependency('oss', projectRoot)
  } catch (e) {
    if (e instanceof OptionalDependencyMissingError) {
      throw new ImageProviderError(e.message, 501)
    }
    throw new ImageProviderError(`ali-oss 加载失败：${(e as Error).message}`, 500)
  }
  if (typeof mod !== 'function') {
    throw new ImageProviderError('ali-oss 加载失败：模块导出不是构造函数', 500)
  }
  cachedCtor = mod as OssCtor
  return cachedCtor
}

function wrapOssError(action: string, err: unknown): ImageProviderError {
  const e = err as {
    status?: number
    code?: string
    name?: string
    message?: string
    error?: { Code?: string; Message?: string }
  }
  const code = e?.error?.Code ?? e?.code ?? e?.name
  const message = e?.error?.Message ?? e?.message ?? String(err)
  const notFound =
    code === 'NoSuchKey' ||
    code === 'NoSuchBucket' ||
    code === 'NoSuchKeyError' ||
    code === 'NoSuchBucketError' ||
    e?.status === 404
  return new ImageProviderError(`OSS ${action}失败：${message}`, notFound ? 404 : 502)
}

function requireConfig(settings: MediaSettings, secrets: MediaSecretValues): OssConfig {
  if (!settings.bucket) throw new ImageProviderError('OSS 未配置 bucket（存储桶名称）', 400)
  if (!settings.region) {
    throw new ImageProviderError('OSS 未配置 region（存储桶地域，如 oss-cn-hangzhou）', 400)
  }
  const region = normalizeOssRegion(settings.region)
  if (!isValidOssRegion(region)) {
    throw new ImageProviderError(
      `OSS region 格式不正确（${settings.region}），应类似 oss-cn-hangzhou`,
      400
    )
  }
  if (!secrets.secretId || !secrets.secretKey) {
    throw new ImageProviderError(
      'OSS 未配置凭证（AccessKey ID / AccessKey Secret，或在环境变量中提供）',
      400
    )
  }
  return {
    bucket: settings.bucket,
    region,
    accessKeyId: secrets.secretId,
    accessKeySecret: secrets.secretKey,
    stsToken: secrets.sessionToken
  }
}

export function createOssImageProvider(
  settings: MediaSettings,
  secrets: MediaSecretValues,
  projectRoot?: string
): ImageProvider {
  let clientPromise: Promise<any> | null = null

  async function getClient(): Promise<{ client: any; config: OssConfig }> {
    const config = requireConfig(settings, secrets)
    if (!clientPromise) {
      clientPromise = (async () => {
        const Oss = await loadOssSdk(projectRoot)
        return new Oss({
          region: config.region,
          accessKeyId: config.accessKeyId,
          accessKeySecret: config.accessKeySecret,
          bucket: config.bucket,
          secure: true,
          ...(config.stsToken ? { stsToken: config.stsToken } : {})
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
    id: 'oss',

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
      const key = ossObjectKey(settings.prefix, cat, timestampName(type.ext))
      const { client } = await getClient()

      try {
        await client.put(key, data, {
          headers: {
            'Content-Type': type.mime,
            'Cache-Control': 'public, max-age=31536000, immutable'
          }
        })
      } catch (e) {
        throw wrapOssError('上传', e)
      }

      return { url: ossPublicUrl(settings, key), category: cat }
    },

    async list(): Promise<ImageItem[]> {
      const { client } = await getClient()
      const prefix = `${objectPrefix(settings.prefix)}/`
      const out: ImageItem[] = []
      let marker: string | undefined

      // 分页读取；限制页数，避免误配巨大桶时把内存/请求拖垮
      for (let page = 0; page < 50; page++) {
        let res: any
        try {
          res = await client.list({
            prefix,
            'max-keys': 1000,
            ...(marker ? { marker } : {})
          })
        } catch (e) {
          throw wrapOssError('读取列表', e)
        }

        const objects = Array.isArray(res?.objects) ? res.objects : []
        for (const obj of objects) {
          const key = typeof obj?.name === 'string' ? obj.name : ''
          if (!key || key.endsWith('/')) continue
          if (key.startsWith('trash/')) continue
          if (!OBJECT_IMAGE_EXTENSIONS.has(path.posix.extname(key).toLowerCase())) continue
          const when = obj.lastModified ? new Date(obj.lastModified) : null
          out.push({
            name: path.posix.basename(key),
            path: key,
            url: ossPublicUrl(settings, key),
            category: ossKeyCategory(key, settings.prefix),
            size: Number(obj.size) || 0,
            mtime: when && !Number.isNaN(when.getTime()) ? when.toISOString() : new Date(0).toISOString()
          })
        }

        const truncated = res?.isTruncated === true || res?.isTruncated === 'true'
        if (!truncated) break
        const lastKey =
          objects.length > 0 && typeof objects[objects.length - 1]?.name === 'string'
            ? (objects[objects.length - 1].name as string)
            : undefined
        marker =
          typeof res?.nextMarker === 'string' && res.nextMarker ? res.nextMarker : lastKey
        if (!marker) break
      }

      out.sort((a, b) => b.mtime.localeCompare(a.mtime))
      return out
    },

    async read(relPath: string): Promise<ImageReadResult | null> {
      const key = normalizeOssKey(relPath, settings.prefix)
      if (!key || !settings.bucket || !settings.region) return null
      const { client } = await getClient()
      // Studio 预览用短时签名地址，兼容私有桶和 Referer 防盗链；
      // 写进 Markdown 的 ImageItem.url 仍是公开/CDN 地址。
      let url: string
      try {
        url = client.signatureUrl(key, { expires: 3600 })
      } catch (e) {
        throw wrapOssError('生成预览地址', e)
      }
      return { kind: 'redirect', url }
    },

    async remove(relPath: string): Promise<void> {
      const key = normalizeOssKey(relPath, settings.prefix)
      if (!key) throw new ImageProviderError('图片不存在或路径非法')
      const { client } = await getClient()
      try {
        await client.delete(key)
      } catch (e) {
        throw wrapOssError('删除', e)
      }
    },

    async test(): Promise<MediaTestResult> {
      try {
        const { client, config } = await getClient()
        const key = `${objectPrefix(settings.prefix)}/.studio-check-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 8)}.txt`
        await client.put(key, Buffer.from('ok'), {
          headers: { 'Content-Type': 'text/plain' }
        })
        let cleanup = ''
        try {
          await client.delete(key)
        } catch {
          cleanup = '（探测对象删除失败，请在 OSS 控制台手动清理）'
        }
        return {
          ok: true,
          provider: 'oss',
          message: `OSS 连接正常：${config.bucket} / ${config.region} 可写${cleanup}`,
          detail: key
        }
      } catch (e) {
        const message =
          e instanceof ImageProviderError
            ? e.message
            : wrapOssError('测试连接', e).message
        return { ok: false, provider: 'oss', message }
      }
    }
  }
}
