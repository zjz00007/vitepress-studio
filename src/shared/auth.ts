/**
 * 账号 / 角色 / 路由权限的共享定义（前后端共用，无 Node 依赖）。
 *
 * 这里只放「纯函数 + 类型 + 常量」：
 * - 服务端用 isAdminOnly / canAccess 做强制拦截；
 * - 前端用 canSeeMenu 隐藏入口；
 * - 两边共用用户名 / 密码规则，避免前后端各写一套。
 */

export type Role = 'admin' | 'editor'

export interface AuthUser {
  id: string
  username: string
  displayName: string
  role: Role
  disabled: boolean
  createdAt: string
  lastLoginAt: string | null
}

export interface LoginRequest {
  username: string
  password: string
}

export interface LoginResponse {
  user: AuthUser
}

export interface MeResponse {
  user: AuthUser
}

export interface CreateUserRequest {
  username: string
  displayName?: string
  password: string
  role: Role
}

export interface UpdateUserRequest {
  displayName?: string
  role?: Role
  disabled?: boolean
}

export interface ResetUserPasswordRequest {
  newPassword: string
}

export interface ChangePasswordRequest {
  currentPassword: string
  newPassword: string
}

export interface AuditEntry {
  id: number
  createdAt: string
  userId: string | null
  username: string | null
  ip: string | null
  action: string
  method: string | null
  path: string | null
  status: number | null
  detail: string | null
}

/** 会话 Cookie 名（服务端设置、前端无需读取） */
export const SESSION_COOKIE = 'vp_studio_sid'

/** 会话有效期：7 天 */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** 剩余不足 24h 时滑动续期 */
export const SESSION_RENEW_WINDOW_MS = 24 * 60 * 60 * 1000

/** 登录失败限流：15 分钟 5 次 */
export const LOGIN_MAX_FAILURES = 5
export const LOGIN_WINDOW_MS = 15 * 60 * 1000

/** 密码最少长度 */
export const MIN_PASSWORD_LENGTH = 6

/** 用户名：3~32 位字母 / 数字 / 点 / 下划线 / 连字符 */
export const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/

export function isValidUsername(username: string): boolean {
  return USERNAME_RE.test(username)
}

/** 返回错误文案；null 表示通过 */
export function validatePassword(password: string, username?: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `密码至少需要 ${MIN_PASSWORD_LENGTH} 位`
  }
  if (username && password.toLowerCase() === username.toLowerCase()) {
    return '密码不能与用户名相同'
  }
  return null
}

/**
 * 仅管理员可访问的 API 前缀 / 精确路径。
 *
 * 注意：
 * - `GET /api/config` 不在列表里（editor 渲染栏目中文名要用）；
 * - `/api/config/preview|apply` 不在列表里，但路由内会强制 editor 只能改 `columns`
 *   （栏目名 / 自动列表开关），其余站点配置必须 admin；
 * - `/api/files/*` 不在列表里：FileManager.resolveWritable 已拒绝 `.vitepress`，
 *   editor 只能改 srcDir 内的内容文件；
 * - 构建 / 预览 / 诊断修复按 A 档约定允许 editor。
 */
const ADMIN_ONLY_RULES: RegExp[] = [
  /^\/api\/setup(?:\/|$)/,
  /^\/api\/managed(?:\/|$)/,
  /^\/api\/inject(?:\/|$)/,
  /^\/api\/shadow(?:\/|$)/,
  /^\/api\/migrate(?:\/|$)/,
  /^\/api\/theme(?:\/|$)/,
  /^\/api\/media\/(?:settings|secrets|test)(?:\/|$)/,
  /^\/api\/deps(?:\/|$)/,
  /^\/api\/project\/deps(?:\/|$)/,
  /^\/api\/backup(?:\/|$)/,
  /^\/api\/deploy(?:\/|$)/,
  /^\/api\/users(?:\/|$)/,
  /^\/api\/audit(?:\/|$)/
]

/** 该请求是否仅管理员可执行（method 预留，后续可按方法细分） */
export function isAdminOnly(method: string, pathname: string): boolean {
  void method
  return ADMIN_ONLY_RULES.some((re) => re.test(pathname))
}

/** 角色是否可访问该 API（服务端强制；前端只用于隐藏入口） */
export function canAccess(role: Role, method: string, pathname: string): boolean {
  return role === 'admin' || !isAdminOnly(method, pathname)
}

/** 侧边菜单中仅管理员可见的 key */
export const ADMIN_MENU_KEYS = ['site', 'nav', 'theme', 'features', 'deploy', 'backup', 'users', 'audit'] as const

export function canSeeMenu(role: Role, key: string): boolean {
  return role === 'admin' || !(ADMIN_MENU_KEYS as readonly string[]).includes(key)
}
