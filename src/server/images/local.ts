/**
 * 本地图片 provider：<srcDir>/public/images/<category>/。
 *
 * 与旧 saveUploadedImage 的差异（都是必要的加固，不是行为倒退）：
 * - 扩展名按 **magic bytes** 决定，不再信任上传文件名（改名的 HTML/可执行文件会被拒）；
 * - 解码后大小上限 12MB；
 * - 空内容 / 非图片格式明确报错，不再「兜底存成 .png」。
 */
import fs from 'node:fs'
import path from 'node:path'
import type { MediaTestResult, UploadResponse } from '../../shared/types.js'
import { deleteImage, listImages, lookupImage } from '../images.js'
import type { ImageProvider, ImageReadResult, ImageUploadInput } from './provider.js'

/** 单张图片解码后的上限（客户端会先压到 ~1MB，这里是服务端兜底） */
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024

export const IMAGE_CATEGORIES = new Set(['assets', 'content'])

export interface DetectedImageType {
  ext: '.png' | '.jpg' | '.gif' | '.webp' | '.svg' | '.ico' | '.avif' | '.bmp'
  mime: string
}

function hasBytes(buf: Buffer, bytes: readonly number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false
  }
  return true
}

function asciiAt(buf: Buffer, start: number, end: number): string {
  return buf.toString('ascii', start, end)
}

/**
 * 按文件头识别图片类型（不依赖扩展名）。
 * SVG 是文本，只在前 4KB 内判定，且必须真的出现 <svg —— 避免把任意 XML/HTML 当图标。
 */
export function detectImageType(buf: Buffer): DetectedImageType | null {
  if (buf.length === 0) return null

  if (hasBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: '.png', mime: 'image/png' }
  }
  if (hasBytes(buf, [0xff, 0xd8, 0xff])) return { ext: '.jpg', mime: 'image/jpeg' }
  if (buf.length >= 6) {
    const gif = asciiAt(buf, 0, 6)
    if (gif === 'GIF87a' || gif === 'GIF89a') return { ext: '.gif', mime: 'image/gif' }
  }
  if (buf.length >= 12 && asciiAt(buf, 0, 4) === 'RIFF' && asciiAt(buf, 8, 12) === 'WEBP') {
    return { ext: '.webp', mime: 'image/webp' }
  }
  if (hasBytes(buf, [0x42, 0x4d])) return { ext: '.bmp', mime: 'image/bmp' }
  if (hasBytes(buf, [0x00, 0x00, 0x01, 0x00])) return { ext: '.ico', mime: 'image/x-icon' }
  if (buf.length >= 12 && asciiAt(buf, 4, 8) === 'ftyp') {
    // avif 可能是主 brand，也可能出现在 compatible brands 里（ftypmif1 + avif）
    const brands = asciiAt(buf, 8, Math.min(buf.length, 32))
    if (brands.includes('avif') || brands.includes('avis')) {
      return { ext: '.avif', mime: 'image/avif' }
    }
  }

  const head = buf
    .subarray(0, 4096)
    .toString('utf-8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase()
  // HTML 里可能内联 <svg>：先排除整页文档，避免把网页当矢量图收进来
  if (head.includes('<html') || head.includes('<body')) return null
  const looksLikeSvg =
    head.includes('<svg') &&
    (head.startsWith('<svg') ||
      head.startsWith('<?xml') ||
      head.startsWith('<!doctype svg') ||
      head.startsWith('<!--'))
  if (looksLikeSvg) return { ext: '.svg', mime: 'image/svg+xml' }

  return null
}

/** 生成时间戳文件名：img-20261201-a3b5c7.png，避免中文名/特殊字符/重名冲突 */
export function timestampName(ext: string): string {
  const d = new Date()
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const rand = Math.random().toString(36).slice(2, 8)
  return `img-${ymd}-${rand}${ext}`
}

export function createLocalImageProvider(srcDirAbs: string): ImageProvider {
  return {
    id: 'local',

    async upload(input: ImageUploadInput): Promise<UploadResponse> {
      const data = input.data
      if (!data || data.length === 0) throw new Error('图片内容为空')

      const mb = (data.length / 1024 / 1024).toFixed(1)
      if (data.length > MAX_UPLOAD_BYTES) {
        throw new Error(
          `图片过大（${mb} MB），单张上限 ${MAX_UPLOAD_BYTES / 1024 / 1024} MB，请先压缩后再上传`
        )
      }

      const type = detectImageType(data)
      if (!type) {
        throw new Error('不支持的图片格式（仅支持 png / jpg / gif / webp / svg / ico / avif / bmp）')
      }

      const cat = input.category && IMAGE_CATEGORIES.has(input.category) ? input.category : ''
      const dir = path.join(srcDirAbs, 'public', 'images', cat)
      await fs.promises.mkdir(dir, { recursive: true })

      // 时间戳 + 随机串，理论上仍可能撞名；wx 让写入本身成为原子占位，避免并发上传互相覆盖
      let target = path.join(dir, timestampName(type.ext))
      for (;;) {
        try {
          await fs.promises.writeFile(target, data, { flag: 'wx' })
          break
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
          target = path.join(dir, timestampName(type.ext))
        }
      }

      const name = path.basename(target)
      return {
        url: cat ? `/images/${cat}/${name}` : `/images/${name}`,
        category: cat
      }
    },

    list: () => listImages(srcDirAbs),

    async read(relPath: string): Promise<ImageReadResult | null> {
      const hit = lookupImage(srcDirAbs, relPath)
      return hit ? { kind: 'file', ...hit } : null
    },

    async remove(relPath: string, hooks?: { beforeDelete?: (abs: string) => void }): Promise<void> {
      deleteImage(srcDirAbs, relPath, hooks?.beforeDelete)
    },

    async test(): Promise<MediaTestResult> {
      const dir = path.join(srcDirAbs, 'public', 'images')
      const probe = path.join(dir, `.studio-check-${process.pid}-${Date.now()}`)
      try {
        await fs.promises.mkdir(dir, { recursive: true })
        await fs.promises.writeFile(probe, 'ok', { flag: 'wx' })
        await fs.promises.unlink(probe)
        return { ok: true, provider: 'local', message: '本地存储可用（public/images 可写）' }
      } catch (e) {
        return {
          ok: false,
          provider: 'local',
          message: `本地存储不可写：${(e as Error).message}`
        }
      }
    }
  }
}
