import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { promisify } from 'node:util'

const deflateRaw = promisify(zlib.deflateRaw)

/**
 * Content-Disposition 附件文件名：ASCII 兜底 + RFC 5987 的 `filename*=UTF-8''…`。
 * 项目目录名可能是中文，裸塞进 filename 会让部分浏览器/代理拿到乱码或直接丢弃头。
 */
export function attachmentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\u0020-\u007e]/g, '_').replace(/["\\]/g, '_')
  const star = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  )
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`
}

export interface ZipResult {
  /** 打包的文件数 */
  files: number
  /** 原始文件总大小 */
  bytes: number
  /** zip 文件大小 */
  zipBytes: number
}

interface ZipEntry {
  abs: string
  /** zip 内使用 POSIX 相对路径 */
  name: string
}

/**
 * 纯 Node 实现的目录打包，避免依赖 PowerShell，Windows/macOS/Linux 行为一致。
 * 仅打包普通文件；空目录和符号链接会被跳过。
 *
 * 全异步 + 边压边写：
 * - 旧实现 `readFileSync` + `deflateRawSync` 会把整个打包过程（站点大时几十秒）
 *   卡在事件循环上，SSE / 构建轮询全部停摆；
 * - 旧实现把每个文件的压缩结果攒进内存再 `Buffer.concat`，峰值内存约等于 zip 的 2 倍。
 *   现在 local header/数据直接写入文件，只保留体积很小的 central directory。
 */
export async function zipDirectory(sourceDir: string, zipPath: string): Promise<ZipResult> {
  const root = path.resolve(sourceDir)
  const stat = await fs.promises.stat(root)
  if (!stat.isDirectory()) throw new Error(`不是目录: ${sourceDir}`)

  const entries = await collectFiles(root)
  if (entries.length > 0xffff) throw new Error('文件数量超过 zip 上限（65535）')

  const centralParts: Buffer[] = []
  let offset = 0
  let totalBytes = 0

  await fs.promises.mkdir(path.dirname(zipPath), { recursive: true })
  const handle = await fs.promises.open(zipPath, 'w')
  try {
    for (const entry of entries) {
      // 读文件与取 mtime 并行；每个文件只 stat 一次
      const [data, fileStat] = await Promise.all([
        fs.promises.readFile(entry.abs),
        fs.promises.stat(entry.abs)
      ])
      const compressed = await deflateRaw(data)
      const useDeflate = compressed.length < data.length
      const payload = useDeflate ? compressed : data
      const method = useDeflate ? 8 : 0
      const crc = crc32(data)
      const name = Buffer.from(entry.name, 'utf8')
      const { time, date } = dosDateTime(fileStat.mtime)

      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt16LE(0x0800, 6) // UTF-8 文件名
      local.writeUInt16LE(method, 8)
      local.writeUInt16LE(time, 10)
      local.writeUInt16LE(date, 12)
      local.writeUInt32LE(crc, 14)
      local.writeUInt32LE(payload.length, 18)
      local.writeUInt32LE(data.length, 22)
      local.writeUInt16LE(name.length, 26)
      local.writeUInt16LE(0, 28)
      await handle.write(local)
      await handle.write(name)
      await handle.write(payload)

      const central = Buffer.alloc(46)
      central.writeUInt32LE(0x02014b50, 0)
      central.writeUInt16LE(20, 4)
      central.writeUInt16LE(20, 6)
      central.writeUInt16LE(0x0800, 8)
      central.writeUInt16LE(method, 10)
      central.writeUInt16LE(time, 12)
      central.writeUInt16LE(date, 14)
      central.writeUInt32LE(crc, 16)
      central.writeUInt32LE(payload.length, 20)
      central.writeUInt32LE(data.length, 24)
      central.writeUInt16LE(name.length, 28)
      central.writeUInt16LE(0, 30)
      central.writeUInt16LE(0, 32)
      central.writeUInt16LE(0, 34)
      central.writeUInt16LE(0, 36)
      central.writeUInt32LE(0, 38)
      central.writeUInt32LE(offset, 42)
      centralParts.push(central, name)

      offset += local.length + name.length + payload.length
      totalBytes += data.length
    }

    const centralDir = Buffer.concat(centralParts)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(0, 4)
    end.writeUInt16LE(0, 6)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(centralDir.length, 12)
    end.writeUInt32LE(offset, 16)
    end.writeUInt16LE(0, 20)
    await handle.write(centralDir)
    await handle.write(end)

    return {
      files: entries.length,
      bytes: totalBytes,
      zipBytes: offset + centralDir.length + end.length
    }
  } finally {
    await handle.close()
  }
}

async function collectFiles(root: string): Promise<ZipEntry[]> {
  const out: ZipEntry[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 20) return
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(abs, depth + 1)
      } else if (entry.isFile()) {
        const rel = path.relative(root, abs).replace(/\\/g, '/')
        if (!rel.startsWith('..')) out.push({ abs, name: rel })
      }
    }
  }
  await walk(root, 0)
  return out
}

function dosDateTime(value: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, value.getFullYear()))
  return {
    time: (value.getHours() << 11) | (value.getMinutes() << 5) | Math.floor(value.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((value.getMonth() + 1) << 5) | value.getDate()
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
