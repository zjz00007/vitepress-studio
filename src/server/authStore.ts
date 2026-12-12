import crypto from 'node:crypto'
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  SESSION_RENEW_WINDOW_MS,
  SESSION_TTL_MS,
  isValidUsername,
  validatePassword,
  type AuthUser,
  type Role
} from '../shared/auth.js'
import type { StudioDatabase } from './db.js'
import { AuditLogger } from './audit.js'

/** 带 HTTP 状态码的业务错误；authRoutes 直接转成 JSON 响应 */
export class AuthError extends Error {
  readonly statusCode: number

  constructor(
    message: string,
    public status = 400
  ) {
    super(message)
    this.name = 'AuthError'
    this.statusCode = status
  }
}

// ---------- 密码哈希（scrypt） ----------

const SCRYPT_N = 32768
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEYLEN = 64
const SCRYPT_MAXMEM = 64 * 1024 * 1024

/** 固定 dummy 盐：用户不存在时也跑一次，避免用户名枚举的时序差 */
const DUMMY_SALT = Buffer.from('vp-studio-dummy!', 'utf8')

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derived) => {
      if (err) reject(err)
      else resolve(derived)
    })
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16)
  const hash = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM
  })
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${hash.toString('base64')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const N = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false
  if (N < 1024 || N > 1 << 20 || r < 1 || r > 32 || p < 1 || p > 16) return false

  const salt = Buffer.from(parts[4], 'base64')
  const expected = Buffer.from(parts[5], 'base64')
  if (salt.length < 8 || expected.length === 0) return false

  try {
    const actual = await scryptAsync(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM
    })
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

async function burnPasswordCheck(password: string): Promise<void> {
  try {
    await scryptAsync(password, DUMMY_SALT, SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: SCRYPT_MAXMEM
    })
  } catch {
    /* 单纯消耗时间，失败忽略 */
  }
}

// ---------- 会话 ----------

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function newSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url')
}

/** last_seen_at 的最小刷新间隔：避免每个 API 请求都写一次 SQLite（构建轮询会非常频繁） */
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000

// ---------- 行映射 ----------

/** 列表 / 会话等不涉及密码校验的场景：查询时不把 password_hash 带进内存 */
interface UserSummaryRow {
  id: string
  username: string
  display_name: string
  role: Role
  disabled: number
  created_at: string
  updated_at: string
  last_login_at: string | null
}

interface UserRow extends UserSummaryRow {
  password_hash: string
}

interface SessionUserRow extends UserSummaryRow {
  expires_at: string
  last_seen_at: string
}

const USER_COLUMNS = 'id, username, display_name, role, disabled, created_at, updated_at, last_login_at'
const USER_COLUMNS_WITH_HASH = `${USER_COLUMNS}, password_hash`

function toAuthUser(row: UserSummaryRow): AuthUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    disabled: Boolean(row.disabled),
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at
  }
}

function isUniqueError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? ''
  return code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
}

// ---------- 存储 ----------

export interface CreateUserInput {
  username: string
  displayName?: string
  password: string
  role: Role
}

export interface UpdateUserInput {
  displayName?: string
  role?: Role
  disabled?: boolean
}

export interface SessionResult {
  user: AuthUser
  token: string
  expiresAt: string
  /** 本次是否做了滑动续期（需要同时刷新 Cookie 的 Max-Age） */
  renewed: boolean
}

export interface LoginResult {
  token: string
  expiresAt: string
}

/**
 * 账号 / 会话 / 限流的数据访问层。
 * 所有写操作走 better-sqlite3 同步事务；密码哈希是异步 scrypt。
 */
export class AuthStore {
  readonly audit: AuditLogger

  constructor(
    private db: StudioDatabase,
    audit?: AuditLogger
  ) {
    this.audit = audit ?? new AuditLogger(db)
  }

  // ----- 用户 -----

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }
    return Number(row.n)
  }

  countActiveAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0")
      .get() as { n: number }
    return Number(row.n)
  }

  listUsers(): AuthUser[] {
    const rows = this.db
      .prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY created_at ASC`)
      .all() as UserSummaryRow[]
    return rows.map(toAuthUser)
  }

  getUser(id: string): AuthUser | null {
    const row = this.getUserRow(id)
    return row ? toAuthUser(row) : null
  }

  getUserByUsername(username: string): AuthUser | null {
    const row = this.getUserRowByUsername(username)
    return row ? toAuthUser(row) : null
  }

  async createUser(input: CreateUserInput): Promise<AuthUser> {
    const username = input.username.trim()
    if (!isValidUsername(username)) {
      throw new AuthError('用户名需为 3~32 位字母、数字、点、下划线或连字符')
    }
    if (input.role !== 'admin' && input.role !== 'editor') {
      throw new AuthError('无效的角色')
    }
    const pwError = validatePassword(input.password, username)
    if (pwError) throw new AuthError(pwError)
    // 只查存在性，不把密码哈希读进内存
    if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      throw new AuthError('用户名已存在', 409)
    }

    const passwordHash = await hashPassword(input.password)
    const now = new Date().toISOString()
    const id = `u_${crypto.randomBytes(9).toString('hex')}`
    const displayName = input.displayName?.trim() || username

    try {
      this.db
        .prepare(
          `INSERT INTO users (id, username, display_name, role, password_hash, disabled, created_at, updated_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)`
        )
        .run(id, username, displayName, input.role, passwordHash, now, now)
    } catch (err) {
      if (isUniqueError(err)) throw new AuthError('用户名已存在', 409)
      throw err
    }

    return this.getUser(id)!
  }

  updateUser(id: string, patch: UpdateUserInput): AuthUser {
    const row = this.getUserRow(id)
    if (!row) throw new AuthError('用户不存在', 404)

    if (patch.role !== undefined && patch.role !== 'admin' && patch.role !== 'editor') {
      throw new AuthError('无效的角色')
    }

    const nextRole = patch.role ?? row.role
    const nextDisabled = patch.disabled ?? Boolean(row.disabled)
    const wasActiveAdmin = row.role === 'admin' && !row.disabled
    const willBeActiveAdmin = nextRole === 'admin' && !nextDisabled

    if (wasActiveAdmin && !willBeActiveAdmin && this.countActiveAdmins() <= 1) {
      throw new AuthError('不能禁用或降级最后一个管理员')
    }

    const displayName = patch.displayName?.trim() || row.display_name
    const now = new Date().toISOString()
    this.db
      .prepare('UPDATE users SET display_name = ?, role = ?, disabled = ?, updated_at = ? WHERE id = ?')
      .run(displayName, nextRole, nextDisabled ? 1 : 0, now, id)

    if (nextDisabled && !row.disabled) this.deleteUserSessions(id)
    return this.getUser(id)!
  }

  deleteUser(id: string): void {
    const row = this.getUserRow(id)
    if (!row) throw new AuthError('用户不存在', 404)
    if (row.role === 'admin' && !row.disabled && this.countActiveAdmins() <= 1) {
      throw new AuthError('不能删除最后一个管理员')
    }
    this.db.prepare('DELETE FROM users WHERE id = ?').run(id)
  }

  /**
   * 重置 / 修改密码。
   * - 管理员重置：默认删除该用户全部会话；
   * - 用户自己改密：传 exceptTokenHash 保留当前会话，踢掉其它设备。
   */
  async setPassword(
    id: string,
    password: string,
    opts: { exceptTokenHash?: string } = {}
  ): Promise<void> {
    const row = this.getUserRow(id)
    if (!row) throw new AuthError('用户不存在', 404)
    const pwError = validatePassword(password, row.username)
    if (pwError) throw new AuthError(pwError)

    const passwordHash = await hashPassword(password)
    const now = new Date().toISOString()
    this.db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .run(passwordHash, now, id)

    if (opts.exceptTokenHash) {
      this.db
        .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?')
        .run(id, opts.exceptTokenHash)
    } else {
      this.deleteUserSessions(id)
    }
  }

  /** 校验用户名密码；用户不存在 / 密码错 / 已禁用都返回 null（对外文案统一） */
  async authenticate(username: string, password: string): Promise<AuthUser | null> {
    const row = this.getUserRowByUsername(username.trim())
    if (!row) {
      await burnPasswordCheck(password)
      return null
    }
    const ok = await verifyPassword(password, row.password_hash)
    if (!ok) return null
    if (row.disabled) return null
    return toAuthUser(row)
  }

  // ----- 会话 -----

  createSession(userId: string, ip?: string | null, userAgent?: string | null): LoginResult {
    const token = newSessionToken()
    const tokenHash = hashSessionToken(token)
    const now = Date.now()
    const createdAt = new Date(now).toISOString()
    const expiresAt = new Date(now + SESSION_TTL_MS).toISOString()

    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(tokenHash, userId, createdAt, expiresAt, createdAt, ip ?? null, userAgent ?? null)

    this.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(createdAt, userId)
    this.pruneSessions()
    return { token, expiresAt }
  }

  /**
   * 用原始 token 换用户。
   * - 过期 / 用户禁用 → 删会话并返回 null；
   * - 剩余不足 24h → 滑动续期。
   */
  getSession(token: string): SessionResult | null {
    if (!token) return null
    const tokenHash = hashSessionToken(token)
    const row = this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.role, u.disabled,
                u.created_at, u.updated_at, u.last_login_at, s.expires_at, s.last_seen_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash) as SessionUserRow | undefined

    if (!row) return null

    const now = Date.now()
    const expiresMs = Date.parse(row.expires_at)
    if (!Number.isFinite(expiresMs) || expiresMs <= now || row.disabled) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash)
      return null
    }

    const nowIso = new Date(now).toISOString()
    if (expiresMs - now < SESSION_RENEW_WINDOW_MS) {
      const next = new Date(now + SESSION_TTL_MS).toISOString()
      this.db
        .prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?')
        .run(next, nowIso, tokenHash)
      return { user: toAuthUser(row), token, expiresAt: next, renewed: true }
    }

    // 普通请求只在 last_seen_at 超过阈值时写库，减少高频轮询（如构建状态）带来的写放大
    const lastSeenMs = Date.parse(row.last_seen_at)
    if (!Number.isFinite(lastSeenMs) || now - lastSeenMs >= SESSION_TOUCH_INTERVAL_MS) {
      this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(nowIso, tokenHash)
    }
    return { user: toAuthUser(row), token, expiresAt: row.expires_at, renewed: false }
  }

  deleteSession(token: string): void {
    if (!token) return
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(token))
  }

  deleteUserSessions(userId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
  }

  pruneSessions(): void {
    const nowIso = new Date().toISOString()
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso)
  }

  // ----- 登录限流 -----

  isLoginRateLimited(key: string, now = Date.now()): boolean {
    this.pruneLoginAttempts(now)
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND attempted_at >= ?')
      .get(key, now - LOGIN_WINDOW_MS) as { n: number }
    return Number(row.n) >= LOGIN_MAX_FAILURES
  }

  recordLoginFailure(key: string, now = Date.now()): void {
    this.pruneLoginAttempts(now)
    this.db.prepare('INSERT INTO login_attempts (key, attempted_at) VALUES (?, ?)').run(key, now)
  }

  clearLoginFailures(key: string): void {
    this.db.prepare('DELETE FROM login_attempts WHERE key = ?').run(key)
  }

  private pruneLoginAttempts(now: number): void {
    this.db
      .prepare('DELETE FROM login_attempts WHERE attempted_at < ?')
      .run(now - LOGIN_WINDOW_MS * 4)
  }

  // ----- 私有 -----

  private getUserRow(id: string): UserSummaryRow | undefined {
    return this.db
      .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`)
      .get(id) as UserSummaryRow | undefined
  }

  private getUserRowByUsername(username: string): UserRow | undefined {
    return this.db
      .prepare(`SELECT ${USER_COLUMNS_WITH_HASH} FROM users WHERE username = ?`)
      .get(username) as UserRow | undefined
  }
}
