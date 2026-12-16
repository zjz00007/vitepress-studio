/**
 * 对象存储（腾讯云 COS / 阿里云 OSS）共用的键与路径规则（纯函数，无 SDK 依赖）。
 *
 * 两个云厂商的差异只在「怎么调 SDK」和「默认域名怎么拼」；
 * 前缀归一、分类派生、画廊路径校验完全一致，放在这里避免两套实现漂移。
 * `trash/` 只作为历史对象保留命名空间：画廊不展示、不能作为前缀，避免误操作。
 */
import type { ImageCategory } from '../../shared/types.js'

export const OBJECT_DEFAULT_PREFIX = 'images'

export const OBJECT_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.avif',
  '.bmp'
])

/** 对象键前缀：空值回退 images，去掉首尾斜杠与危险段 */
export function objectPrefix(prefix?: string | null): string {
  const parts = String(prefix ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
  // trash/ 是历史对象保留命名空间，前缀里不允许占它
  if (parts[0]?.toLowerCase() === 'trash') return OBJECT_DEFAULT_PREFIX
  return parts.join('/') || OBJECT_DEFAULT_PREFIX
}

/** 上传对象键：<prefix>/<category>/<timestamp-name> */
export function objectKey(
  prefix: string | null | undefined,
  category: Exclude<ImageCategory, ''> | '',
  name: string
): string {
  return [objectPrefix(prefix), category, name].filter(Boolean).join('/')
}

/** URL 中的对象键逐段编码；保留 `/` 作为路径分隔符 */
export function encodeObjectPath(key: string): string {
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

/** 从对象键推导画廊分类（prefix 下第一段是 assets/content 时生效） */
export function keyCategory(key: string, prefix?: string | null): ImageCategory {
  const root = objectPrefix(prefix)
  const rel = key.startsWith(`${root}/`) ? key.slice(root.length + 1) : key
  const first = rel.split('/')[0]
  return first === 'assets' || first === 'content' ? first : ''
}

/**
 * 校验并归一化画廊传来的路径：
 * - 允许云对象 key（images/content/x.png）
 * - 兼容本地风格 public/images/...（按当前 prefix 映射）
 * - 拒绝 `..`、空路径、prefix 之外的 key 与 trash/
 */
export function normalizeObjectKey(relPath: string, prefix?: string | null): string | null {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!clean || clean.includes('..')) return null
  const root = objectPrefix(prefix)
  const key = clean.startsWith('public/images/')
    ? `${root}/${clean.slice('public/images/'.length)}`
    : clean
  if (key === root || !key.startsWith(`${root}/`)) return null
  if (key.startsWith('trash/')) return null
  return key
}
