import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { BackupRecord } from '../shared/types.js'
import { isPathInside } from './pathUtils.js'

const MAX_BACKUPS = 20
const MAX_BACKUP_DEPTH = 20

interface BackupEntry {
  /** 原文件绝对路径 */
  source: string
  /** 备份目录内的文件名 */
  stored: string
}

interface BackupMeta extends BackupRecord {
  /** 新格式记录；旧备份没有该字段，回退到 basename 兼容 */
  entries?: BackupEntry[]
  /** 本次写入才会创建、备份时并不存在的文件：恢复时一并删除，保证回滚原子 */
  absent?: string[]
}

export class BackupManager {
  constructor(
    private vitepressDir: string,
    private projectRoot = path.dirname(vitepressDir)
  ) {}

  private get backupDir(): string {
    return path.join(this.vitepressDir, '.studio', 'backup')
  }

  /**
   * 备份一组文件或目录（目录会递归展开其中的文件）。
   * protectId 用于回滚时保护正在读取的备份不被 prune 删除。
   * absent 记录「本次操作才会创建、备份时并不存在」的文件，恢复时一并删除。
   */
  create(files: string[], protectId?: string, absent: string[] = []): string | null {
    const existing = this.expand(files)
    const absentTargets = absent
      .map((raw) => this.restorablePath(raw))
      .filter((target): target is string => target !== null && !existing.includes(target))
    // 纯新建（本次才创建、备份时一个文件都不存在）也要留记录，
    // 否则回滚时 absent 里的文件会残留成孤儿
    if (existing.length === 0 && absentTargets.length === 0) return null
    fs.mkdirSync(this.backupDir, { recursive: true })
    const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
    const idDir = path.join(this.backupDir, id)
    fs.mkdirSync(idDir, { recursive: true })

    const entries: BackupEntry[] = []
    existing.forEach((source, index) => {
      const stored = `${index}-${path.basename(source).replace(/[^\w.-]+/g, '_')}`
      fs.copyFileSync(source, path.join(idDir, stored))
      entries.push({ source, stored })
    })
    fs.writeFileSync(
      path.join(idDir, '_meta.json'),
      JSON.stringify(
        { id, timestamp: new Date().toISOString(), files: existing, entries, absent: absentTargets },
        null,
        2
      )
    )
    this.prune(protectId)
    return id
  }

  list(): BackupRecord[] {
    try {
      const dirs = fs
        .readdirSync(this.backupDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
        .reverse()
      const records: BackupRecord[] = []
      for (const id of dirs) {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(this.backupDir, id, '_meta.json'), 'utf-8')) as BackupMeta
          if (typeof meta?.timestamp !== 'string') continue
          // 只回传列表需要的字段：_meta 里的 entries（含绝对路径）与 absent 属于内部回滚细节
          records.push({
            id,
            timestamp: meta.timestamp,
            files: Array.isArray(meta.files) ? meta.files : []
          })
        } catch { /* 跳过损坏记录 */ }
      }
      return records
    } catch {
      return []
    }
  }

  /** 回滚：将备份内容写回原文件（回滚前先备份当前状态） */
  restore(id: string): { ok: boolean; files: string[] } {
    if (!/^\d+-[0-9a-f]{6}$/i.test(id)) return { ok: false, files: [] }
    const dir = path.join(this.backupDir, id)
    if (!isPathInside(this.backupDir, dir) || !fs.existsSync(dir)) return { ok: false, files: [] }

    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, '_meta.json'), 'utf-8')) as BackupMeta
      const sources = Array.isArray(meta.files) ? meta.files : []
      const storedBySource = new Map<string, string>()
      if (Array.isArray(meta.entries)) {
        for (const entry of meta.entries) {
          if (typeof entry?.source === 'string' && typeof entry?.stored === 'string') {
            storedBySource.set(path.resolve(entry.source), entry.stored)
          }
        }
      }

      const planned: Array<{ source: string; backupFile: string }> = []
      for (const raw of sources) {
        const source = this.restorablePath(raw)
        if (!source) continue
        const stored = storedBySource.get(source) ?? path.basename(source)
        if (!isSafeStoredName(stored)) continue
        const backupFile = path.join(dir, stored)
        if (!isPathInside(dir, backupFile) || !fs.existsSync(backupFile)) continue
        planned.push({ source, backupFile })
      }
      const absentTargets: string[] = []
      if (Array.isArray(meta.absent)) {
        for (const raw of meta.absent) {
          const target = this.restorablePath(raw)
          if (target && !absentTargets.includes(target)) absentTargets.push(target)
        }
      }
      if (planned.length === 0 && absentTargets.length === 0) return { ok: false, files: [] }

      // 先为当前状态创建一份备份（含即将被删除的文件），再执行；保护正在恢复的记录不被 prune
      this.create([...planned.map((p) => p.source), ...absentTargets], id)

      const restored: string[] = []
      for (const { source, backupFile } of planned) {
        fs.mkdirSync(path.dirname(source), { recursive: true })
        fs.copyFileSync(backupFile, source)
        restored.push(source)
      }
      // 备份时不存在、由本次操作创建的文件：删掉才算回到备份那一刻的状态
      const removed: string[] = []
      for (const target of absentTargets) {
        try {
          if (fs.existsSync(target)) {
            fs.rmSync(target, { recursive: true, force: true })
            removed.push(target)
          }
        } catch { /* 删除失败不影响已恢复的文件 */ }
      }
      return { ok: restored.length > 0 || removed.length > 0, files: [...restored, ...removed] }
    } catch {
      return { ok: false, files: [] }
    }
  }

  /** 备份/恢复允许触碰的路径：必须在项目根内，且不在备份目录、.studio、.git、node_modules 里 */
  private restorablePath(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const abs = path.resolve(raw)
    if (!isPathInside(this.projectRoot, abs) || isPathInside(this.backupDir, abs)) return null
    const rel = path.relative(this.projectRoot, abs).replace(/\\/g, '/')
    if (rel.split('/').some((seg) => ['.studio', '.git', 'node_modules'].includes(seg.toLowerCase()))) return null
    return abs
  }

  /** 展开目录并只保留项目根内的真实文件，去重后返回绝对路径 */
  private expand(targets: string[]): string[] {
    const out = new Set<string>()
    const add = (target: string, depth: number): void => {
      if (depth > MAX_BACKUP_DEPTH) return
      const abs = path.resolve(target)
      if (!isPathInside(this.projectRoot, abs)) return
      let stat: fs.Stats
      try {
        stat = fs.statSync(abs)
      } catch {
        return
      }
      if (stat.isFile()) {
        out.add(abs)
        return
      }
      if (!stat.isDirectory()) return

      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(abs, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.studio') continue
        if (entry.isSymbolicLink()) continue
        add(path.join(abs, entry.name), depth + 1)
      }
    }
    for (const target of targets) add(target, 0)
    return [...out]
  }

  private prune(protectId?: string): void {
    try {
      const dirs = fs
        .readdirSync(this.backupDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
      while (dirs.length > MAX_BACKUPS) {
        const index = dirs.findIndex((name) => name !== protectId)
        if (index === -1) break
        const [oldest] = dirs.splice(index, 1)
        fs.rmSync(path.join(this.backupDir, oldest), { recursive: true, force: true })
      }
    } catch { /* ignore */ }
  }
}

function isSafeStoredName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('\0') && path.basename(name) === name
}
