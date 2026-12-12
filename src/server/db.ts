import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

/**
 * Studio 自身的管理数据（账号 / 会话 / 审计 / 设置）。
 *
 * 边界（不要越界）：
 * - 这里只存 Studio 运行数据；
 * - `studio.config.json`、Markdown 正文、侧边栏 / 导航仍以文件系统为唯一真相源。
 *
 * 单实例 + WAL 足够 A 档使用；不要多个进程共享同一个 studio.db。
 */

export type StudioDatabase = Database.Database

const SCHEMA_VERSION = 1

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','editor')),
  password_hash TEXT NOT NULL,
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip           TEXT,
  user_agent   TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS login_attempts (
  key          TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_key ON login_attempts(key);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  user_id    TEXT,
  username   TEXT,
  ip         TEXT,
  action     TEXT NOT NULL,
  method     TEXT,
  path       TEXT,
  status     INTEGER,
  detail     TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`

/**
 * 打开（必要时创建）数据库并执行版本化迁移。
 * 传 `:memory:` 时用于单测，不会碰磁盘。
 */
export function openDatabase(file: string): StudioDatabase {
  const memory = file === ':memory:'
  if (!memory) {
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    try {
      fs.chmodSync(dir, 0o700)
    } catch {
      /* Windows 不支持 chmod */
    }
  }

  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  db.pragma('synchronous = NORMAL')

  migrate(db)

  if (!memory) {
    // Windows 不支持 chmod，失败不阻断启动
    try {
      fs.chmodSync(file, 0o600)
    } catch {
      /* ignore */
    }
  }
  return db
}

function migrate(db: StudioDatabase): void {
  const current = Number(db.pragma('user_version', { simple: true }) ?? 0)
  if (current >= SCHEMA_VERSION) return

  const run = db.transaction(() => {
    if (current < 1) db.exec(SCHEMA_V1)
    db.pragma(`user_version = ${SCHEMA_VERSION}`)
  })
  run()
}
