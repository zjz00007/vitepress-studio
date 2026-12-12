import type { FastifyInstance, FastifyReply } from 'fastify'

/**
 * 本机 / 服务端模式共用的安全边界。
 *
 * 本地模式（默认）：Host/Origin 只认 localhost，行为与改造前一致。
 * 服务端模式：额外允许 --public-url 与 --allowed-host / --allowed-origin；
 *            非 GET 必须带 X-Requested-With: vp-studio（CSRF 防线）。
 */

export interface SecurityOptions {
  serverMode: boolean
  publicUrl?: string
  allowedHosts?: string[]
  allowedOrigins?: string[]
}

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]']
const LOCAL_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/
const CSRF_HEADER = 'x-requested-with'
const CSRF_VALUE = 'vp-studio'

/** 去掉协议 / 端口 / 路径，只留小写主机名；IPv6 保留方括号 */
export function normalizeHost(value: string): string {
  let v = value.trim().toLowerCase()
  if (!v) return ''
  if (v.includes('://')) {
    try {
      v = new URL(v).host
    } catch {
      /* 原样继续 */
    }
  }
  v = v.split('/')[0]
  if (v.startsWith('[')) {
    const end = v.indexOf(']')
    return end >= 0 ? v.slice(0, end + 1) : v
  }
  return v.split(':')[0]
}

export function allowedHosts(opts: SecurityOptions): Set<string> {
  const set = new Set<string>(LOCAL_HOSTS)
  if (opts.serverMode) {
    if (opts.publicUrl) {
      try {
        set.add(normalizeHost(new URL(opts.publicUrl).host))
      } catch {
        /* 非法 URL 忽略 */
      }
    }
    for (const host of opts.allowedHosts ?? []) {
      const norm = normalizeHost(host)
      if (norm) set.add(norm)
    }
  }
  return set
}

export function isHostAllowed(hostHeader: string | undefined, opts: SecurityOptions): boolean {
  const set = allowedHosts(opts)
  const host = normalizeHost(hostHeader ?? '')
  return Boolean(host) && set.has(host)
}

export function allowedOrigins(opts: SecurityOptions): Set<string> {
  const set = new Set<string>()
  if (opts.publicUrl) {
    try {
      set.add(new URL(opts.publicUrl).origin.toLowerCase())
    } catch {
      /* 非法 URL 忽略 */
    }
  }
  for (const origin of opts.allowedOrigins ?? []) {
    const norm = origin.trim().replace(/\/+$/, '').toLowerCase()
    if (norm) set.add(norm)
  }
  return set
}

export function isOriginAllowed(origin: string | undefined, opts: SecurityOptions): boolean {
  if (!origin) return true
  if (LOCAL_ORIGIN_RE.test(origin)) return true
  if (!opts.serverMode) return false
  return allowedOrigins(opts).has(origin.toLowerCase())
}

export function hasCsrfHeader(headers: Record<string, unknown>): boolean {
  return headers[CSRF_HEADER] === CSRF_VALUE
}

function sendForbidden(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(403).send({ error: message })
}

export function registerSecurityHooks(app: FastifyInstance, opts: SecurityOptions): void {
  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'same-origin')
    reply.header('X-Frame-Options', 'SAMEORIGIN')
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')

    if (req.method === 'OPTIONS') {
      reply.code(204).send()
      return
    }

    const host = req.headers.host ?? req.hostname
    if (!isHostAllowed(host, opts)) {
      return sendForbidden(reply, `非法 Host: ${host}`)
    }

    const origin = req.headers.origin
    if (!isOriginAllowed(origin, opts)) {
      return sendForbidden(reply, `非法 Origin: ${origin}`)
    }

    // CSRF：浏览器跨站表单无法自定义该头；服务端模式只对写请求强制
    if (
      opts.serverMode &&
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      !hasCsrfHeader(req.headers as Record<string, unknown>)
    ) {
      return sendForbidden(reply, '缺少 CSRF 校验头')
    }
  })
}
