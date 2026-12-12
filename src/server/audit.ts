import type Database from 'better-sqlite3'
import type { AuditEntry } from '../shared/auth.js'
import type { StudioDatabase } from './db.js'

export interface NewAuditEntry {
  userId?: string | null
  username?: string | null
  ip?: string | null
  action: string
  method?: string | null
  path?: string | null
  status?: number | null
  detail?: string | null
}

interface AuditRow {
  id: number
  created_at: string
  user_id: string | null
  username: string | null
  ip: string | null
  action: string
  method: string | null
  path: string | null
  status: number | null
  detail: string | null
}

/**
 * 审计日志：只记元数据，绝不记请求体 / 密码 / Cookie。
 * 写入是同步的（better-sqlite3），单条 INSERT 开销可忽略。
 */
export class AuditLogger {
  /** 预编译 INSERT：审计写入发生在每次登录 / 账号变更，复用语句避免重复 prepare */
  private insertStmt: Database.Statement | null = null

  constructor(private db: StudioDatabase) {}

  private statement(): Database.Statement {
    if (!this.insertStmt) {
      this.insertStmt = this.db.prepare(
        `INSERT INTO audit_log (created_at, user_id, username, ip, action, method, path, status, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
    }
    return this.insertStmt
  }

  write(entry: NewAuditEntry): void {
    this.statement().run(
      new Date().toISOString(),
      entry.userId ?? null,
      entry.username ?? null,
      entry.ip ?? null,
      entry.action,
      entry.method ?? null,
      entry.path ?? null,
      entry.status ?? null,
      entry.detail ? entry.detail.slice(0, 2000) : null
    )
  }

  list(limit = 200): AuditEntry[] {
    const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit)))
    const rows = this.db
      .prepare(
        `SELECT id, created_at, user_id, username, ip, action, method, path, status, detail
         FROM audit_log ORDER BY id DESC LIMIT ?`
      )
      .all(safeLimit) as AuditRow[]
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      userId: r.user_id,
      username: r.username,
      ip: r.ip,
      action: r.action,
      method: r.method,
      path: r.path,
      status: r.status,
      detail: r.detail
    }))
  }

  /** 删除 N 天前的审计；由定时清理调用 */
  prune(days = 90): number {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
    return this.db.prepare('DELETE FROM audit_log WHERE created_at < ?').run(cutoff).changes
  }
}
