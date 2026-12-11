import fs from 'node:fs'
import path from 'node:path'
import type { Stats } from 'node:fs'
import type { ImageCategory, ImageItem } from '../shared/types.js'

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp'
}

/**
 * 递归扫描 <srcDir>/public/images，返回画廊列表（按修改时间倒序）。
 * images 直下的一级子目录视为分类。
 * 使用异步 IO：图库很大时不会阻塞 Fastify 事件循环（画廊是高频打开页面）。
 */
export async function listImages(srcDirAbs: string): Promise<ImageItem[]> {
  const dir = path.join(srcDirAbs, 'public', 'images')
  const out: ImageItem[] = []
  const walk = async (d: string, depth: number, category: ImageCategory): Promise<void> => {
    if (depth > 8) return
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    await Promise.all(
      entries.map(async (e) => {
        const full = path.join(d, e.name)
        if (e.isDirectory()) {
          // 仅 images 根下的一级子目录是分类（assets/content），更深层目录沿用当前分类
          const nextCat = depth === 0 ? (e.name as ImageCategory) : category
          await walk(full, depth + 1, nextCat)
          return
        }
        if (!e.isFile() || !IMAGE_MIME[path.extname(e.name).toLowerCase()]) return
        let st: Stats
        try {
          st = await fs.promises.stat(full)
        } catch {
          return
        }
        const rel = path.relative(srcDirAbs, full).replace(/\\/g, '/')
        out.push({
          name: e.name,
          path: rel,
          url: '/' + rel.replace(/^public\//, ''),
          category,
          size: st.size,
          mtime: st.mtime.toISOString()
        })
      })
    )
  }
  await walk(dir, 0, '')
  out.sort((a, b) => b.mtime.localeCompare(a.mtime))
  return out
}

/**
 * 解析画廊图片的物理路径（仅用于本工具内预览缩略图）。
 * 强制限制在 public/ 目录内，防目录穿越；非图片扩展名返回 null。
 * 一并返回 stat：调用方据此设置 ETag / Last-Modified，避免重复 syscall。
 */
export function lookupImage(
  srcDirAbs: string,
  relPath: string
): { abs: string; mime: string; stat: Stats } | null {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!clean.startsWith('public/') || clean.includes('..')) return null
  const abs = path.resolve(srcDirAbs, clean)
  const publicRoot = path.resolve(srcDirAbs, 'public')
  if (abs !== publicRoot && !abs.startsWith(publicRoot + path.sep)) return null
  const mime = IMAGE_MIME[path.extname(abs).toLowerCase()]
  if (!mime) return null
  const stat = fs.statSync(abs, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) return null
  return { abs, mime, stat }
}

/**
 * 删除图片。仅允许删除 public/ 下的图片文件（复用 lookupImage 的边界校验）。
 * beforeDelete 在真正删除前调用，供调用方备份。
 */
export function deleteImage(
  srcDirAbs: string,
  relPath: string,
  beforeDelete?: (abs: string) => void
): void {
  const hit = lookupImage(srcDirAbs, relPath)
  if (!hit) throw new Error('图片不存在或路径非法')
  beforeDelete?.(hit.abs)
  fs.unlinkSync(hit.abs)
}
