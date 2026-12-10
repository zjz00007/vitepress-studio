import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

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
 */
export function zipDirectory(sourceDir: string, zipPath: string): ZipResult {
  const root = path.resolve(sourceDir)
  const stat = fs.statSync(root)
  if (!stat.isDirectory()) throw new Error(`不是目录: ${sourceDir}`)

  const entries = collectFiles(root)
  if (entries.length > 0xffff) throw new Error('文件数量超过 zip 上限（65535）')

  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  let totalBytes = 0

  for (const entry of entries) {
    const data = fs.readFileSync(entry.abs)
    const compressed = zlib.deflateRawSync(data)
    const useDeflate = compressed.length < data.length
    const payload = useDeflate ? compressed : data
    const method = useDeflate ? 8 : 0
    const crc = crc32(data)
    const name = Buffer.from(entry.name, 'utf8')
    const mtime = fs.statSync(entry.abs).mtime
    const { time, date } = dosDateTime(mtime)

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
    localParts.push(local, name, payload)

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

  fs.mkdirSync(path.dirname(zipPath), { recursive: true })
  const zip = Buffer.concat([...localParts, centralDir, end])
  fs.writeFileSync(zipPath, zip)
  return { files: entries.length, bytes: totalBytes, zipBytes: zip.length }
}

function collectFiles(root: string): ZipEntry[] {
  const out: ZipEntry[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > 20) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(abs, depth + 1)
      } else if (entry.isFile()) {
        const rel = path.relative(root, abs).replace(/\\/g, '/')
        if (!rel.startsWith('..')) out.push({ abs, name: rel })
      }
    }
  }
  walk(root, 0)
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
