import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  SESSION_COOKIE,
  canAccess,
  type AuthUser,
  type ChangePasswordRequest,
  type CreateUserRequest,
  type LoginRequest,
  type ResetUserPasswordRequest,
  type UpdateUserRequest
} from '../shared/auth.js'
import { AuthError, AuthStore, hashSessionToken } from './authStore.js'

const PUBLIC_API = new Set([
  '/api/health',
  '/api/auth/login',
  '/api/auth/me',
  '/api/auth/verify',
  '/api/auth/logout'
])

export function isPublicApi(pathname: string): boolean {
  return PUBLIC_API.has(pathname)
}

// ---------- Cookie（零依赖手写解析） ----------

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const key = part.slice(0, idx).trim()
    if (!key) continue
    const raw = part.slice(idx + 1).trim()
    try {
      out[key] = decodeURIComponent(raw)
    } catch {
      out[key] = raw
    }
  }
  return out
}

export function sessionTokenFromRequest(req: FastifyRequest): string | null {
  return parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? null
}

function sessionCookie(token: string, expiresAt: string, secure: boolean): string {
  const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000))
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${
    secure ? '; Secure' : ''
  }`
}

function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`
}

// ---------- 认证守卫 ----------

/**
 * 解析会话并强制登录 / 角色。
 *
 * 必须在业务 preHandler 之前注册；静态资源与非 /api 请求直接跳过。
 * `/api/auth/me`、`/api/auth/verify` 是「公开入口但路由内自行返回 401」。
 */
export function registerAuthGuard(
  app: FastifyInstance,
  store: AuthStore,
  opts: { secureCookie: boolean }
): void {
  app.decorateRequest('authUser', null)
  app.decorateRequest('sessionTokenHash', null)

  app.addHook('preHandler', async (req, reply) => {
    const pathname = (req.url ?? '/').split('?')[0]
    if (!pathname.startsWith('/api/')) return

    const token = sessionTokenFromRequest(req)
    const session = token ? store.getSession(token) : null
    if (session) {
      req.authUser = session.user
      req.sessionTokenHash = hashSessionToken(session.token)
      // 滑动续期时同步刷新浏览器 Cookie 的 Max-Age，否则服务端延长了、Cookie 仍按旧时间过期
      if (session.renewed) {
        reply.header('Set-Cookie', sessionCookie(session.token, session.expiresAt, opts.secureCookie))
      }
    }

    if (isPublicApi(pathname)) return
    if (!session) {
      return reply.code(401).send({ error: '请先登录' })
    }
    if (!canAccess(session.user.role, req.method, pathname)) {
      return reply.code(403).send({ error: '没有权限执行此操作' })
    }
  })
}

// ---------- 首次管理员 ----------

export async function ensureInitialAdmin(
  store: AuthStore,
  opts: { username?: string; password?: string }
): Promise<boolean> {
  if (store.countUsers() > 0) return false
  if (!opts.password) {
    throw new Error(
      '服务端模式首次启动需要管理员账号：请设置环境变量 VP_STUDIO_ADMIN_PASSWORD（可选 VP_STUDIO_ADMIN_USER，默认 admin），或使用 --admin-password 启动一次'
    )
  }
  const username = opts.username?.trim() || 'admin'
  await store.createUser({
    username,
    displayName: '管理员',
    password: opts.password,
    role: 'admin'
  })
  return true
}

// ---------- 路由 ----------

export interface AuthRouteOptions {
  store: AuthStore
  secureCookie: boolean
}

function ipOf(req: FastifyRequest): string {
  return req.ip || 'unknown'
}

function uaOf(req: FastifyRequest): string | null {
  const ua = req.headers['user-agent']
  return typeof ua === 'string' ? ua.slice(0, 500) : null
}

function requireUser(req: FastifyRequest): AuthUser {
  if (!req.authUser) throw new AuthError('请先登录', 401)
  return req.authUser
}

interface AuditMeta {
  userId?: string | null
  username?: string | null
  method?: string
  path?: string
  detail?: string
}

/**
 * 统一写审计：默认取当前登录用户与请求方法 / 路径，调用方只传动作、状态与必要的额外信息。
 * 登录失败 / 限流这类「还没有登录用户」的场景显式传 username。
 */
function writeAudit(
  store: AuthStore,
  req: FastifyRequest,
  action: string,
  status: number,
  meta: AuditMeta = {}
): void {
  store.audit.write({
    action,
    userId: meta.userId ?? req.authUser?.id ?? null,
    username: meta.username ?? req.authUser?.username ?? null,
    ip: ipOf(req),
    method: meta.method ?? req.method,
    path: meta.path ?? (req.url ?? '/').split('?')[0],
    status,
    detail: meta.detail
  })
}

export function registerAuthRoutes(app: FastifyInstance, opts: AuthRouteOptions): void {
  const { store, secureCookie } = opts

  // ---- 登录 / 登出 / 当前用户 ----

  app.post('/api/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<LoginRequest>
    const username = typeof body.username === 'string' ? body.username.trim() : ''
    const password = typeof body.password === 'string' ? body.password : ''
    if (!username || !password) {
      return reply.code(400).send({ error: '请输入用户名和密码' })
    }

    const ip = ipOf(req)
    const rateKey = `${ip}|${username.toLowerCase()}`
    if (store.isLoginRateLimited(rateKey)) {
      writeAudit(store, req, 'auth.login.rate_limited', 429, { username })
      return reply.code(429).send({ error: '尝试过于频繁，请稍后再试' })
    }

    const user = await store.authenticate(username, password)
    if (!user) {
      store.recordLoginFailure(rateKey)
      writeAudit(store, req, 'auth.login.failure', 401, { username })
      return reply.code(401).send({ error: '用户名或密码错误' })
    }

    store.clearLoginFailures(rateKey)
    const session = store.createSession(user.id, ip, uaOf(req))
    reply.header('Set-Cookie', sessionCookie(session.token, session.expiresAt, secureCookie))
    writeAudit(store, req, 'auth.login.success', 200, {
      userId: user.id,
      username: user.username
    })
    return { user }
  })

  app.post('/api/auth/logout', async (req, reply) => {
    const token = sessionTokenFromRequest(req)
    if (token) store.deleteSession(token)
    if (req.authUser) writeAudit(store, req, 'auth.logout', 204)
    reply.header('Set-Cookie', clearSessionCookie(secureCookie))
    return reply.code(204).send()
  })

  app.get('/api/auth/me', async (req, reply) => {
    if (!req.authUser) return reply.code(401).send({ error: '请先登录' })
    return { user: req.authUser }
  })

  /**
   * 供 Caddy forward_auth / Nginx auth_request 使用。
   * 成功返回 204 + 用户头；失败 401。
   */
  app.get('/api/auth/verify', async (req, reply) => {
    if (!req.authUser) return reply.code(401).send({ error: '请先登录' })
    reply.header('X-Studio-User', encodeURIComponent(req.authUser.username))
    reply.header('X-Studio-Role', req.authUser.role)
    return reply.code(204).send()
  })

  app.post('/api/auth/password', async (req, reply) => {
    const user = requireUser(req)
    const body = (req.body ?? {}) as Partial<ChangePasswordRequest>
    if (!body.currentPassword || !body.newPassword) {
      return reply.code(400).send({ error: '缺少当前密码或新密码' })
    }
    const verified = await store.authenticate(user.username, body.currentPassword)
    if (!verified) return reply.code(400).send({ error: '当前密码不正确' })

    await store.setPassword(user.id, body.newPassword, {
      exceptTokenHash: req.sessionTokenHash ?? undefined
    })
    writeAudit(store, req, 'auth.password.change', 200)
    return { ok: true }
  })

  // ---- 账号管理（admin-only，由 guard 拦截） ----

  app.get('/api/users', async () => ({ users: store.listUsers() }))

  app.post('/api/users', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<CreateUserRequest>
    if (!body.username || !body.password || !body.role) {
      return reply.code(400).send({ error: '缺少用户名、密码或角色' })
    }
    const user = await store.createUser({
      username: body.username,
      displayName: body.displayName,
      password: body.password,
      role: body.role
    })
    writeAudit(store, req, 'user.create', 200, { detail: `created ${user.username} (${user.role})` })
    return { user }
  })

  app.patch<{ Params: { id: string }; Body: UpdateUserRequest }>('/api/users/:id', async (req, reply) => {
    const { id } = req.params
    const body = (req.body ?? {}) as UpdateUserRequest
    if (req.authUser?.id === id && body.disabled === true) {
      return reply.code(400).send({ error: '不能禁用自己' })
    }
    const user = store.updateUser(id, body)
    writeAudit(store, req, 'user.update', 200, {
      detail: JSON.stringify({ role: user.role, disabled: user.disabled })
    })
    return { user }
  })

  app.post<{ Params: { id: string }; Body: ResetUserPasswordRequest }>(
    '/api/users/:id/password',
    async (req, reply) => {
      const { id } = req.params
      const body = (req.body ?? {}) as Partial<ResetUserPasswordRequest>
      if (!body.newPassword) return reply.code(400).send({ error: '缺少新密码' })
      await store.setPassword(id, body.newPassword)
      writeAudit(store, req, 'user.password.reset', 200)
      return { ok: true }
    }
  )

  app.delete<{ Params: { id: string } }>('/api/users/:id', async (req, reply) => {
    const { id } = req.params
    if (req.authUser?.id === id) {
      return reply.code(400).send({ error: '不能删除自己' })
    }
    const target = store.getUser(id)
    store.deleteUser(id)
    writeAudit(store, req, 'user.delete', 204, {
      detail: target ? `deleted ${target.username}` : undefined
    })
    return reply.code(204).send()
  })

  app.get<{ Querystring: { limit?: string } }>('/api/audit', async (req) => {
    const limit = Number.parseInt(req.query?.limit ?? '', 10)
    return { entries: store.audit.list(Number.isFinite(limit) ? limit : 200) }
  })
}
