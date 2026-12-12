import type { AuthUser } from '../shared/auth.js'

declare module 'fastify' {
  interface FastifyRequest {
    /** 当前登录用户；未登录 / 本地模式为 null */
    authUser: AuthUser | null
    /** 当前会话 token 的 sha256；改密时用于保留当前会话 */
    sessionTokenHash: string | null
  }
}
