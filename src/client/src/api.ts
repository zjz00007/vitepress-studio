import type {
  ConfigApplyRequest,
  ConfigApplyResponse,
  ConfigPreviewRequest,
  ConfigPreviewResponse,
  ConfigResponse,
  InjectPreviewResponse,
  PageNode,
  ProjectInfo,
  FileCreateRequest,
  FileRenameRequest,
  MarkdownReadResponse,
  MarkdownSaveRequest,
  MarkdownSaveResponse,
  PostCreateRequest,
  PostCreateResponse,
  PostSummary,
  ColumnListResponse,
  ColumnCreateRequest,
  ColumnCreateResponse,
  PreviewStatusResponse,
  SidebarGenerateRequest,
  SidebarGenerateResponse,
  LinkScanResponse,
  UploadRequest,
  UploadResponse,
  ImageListResponse,
  ImageDeleteRequest,
  MediaCloudProviderId,
  MediaSettingsView,
  MediaSettingsUpdateRequest,
  MediaSecretsUpdateRequest,
  MediaTestResult,
  DependencyInstallRequest,
  DependencyStatusResponse,
  ProjectDepsStatusResponse,
  BuildStatusResponse,
  BackupRecord,
  DiagnosticReport,
  DiagnosticItem,
  DiagnosticsFixResponse,
  DeployPlatform,
  DeployPreviewResponse,
  DeployApplyResponse,
  PublishCheckRequest,
  PublishCheckResponse,
  PublishPreviewRequest,
  PublishPreviewResponse,
  PublishApplyRequest,
  PublishApplyResponse,
  ColumnSyncPreviewRequest,
  ColumnSyncPreviewResponse,
  ColumnSyncApplyRequest,
  ColumnSyncApplyResponse,
  ManagedPreviewResponse,
  ManagedEnableRequest,
  ManagedEnableResponse,
  ManagedDisableResponse,
  ShadowPreviewResponse,
  ShadowApplyRequest,
  ShadowApplyResponse,
  MigratePreviewRequest,
  MigratePreviewResponse,
  MigrateApplyRequest,
  MigrateApplyResponse,
  SetupEnvResponse,
  SetupOptions,
  SetupStatusResponse,
  SetupRecheckResponse,
  VerifyStatusResponse
} from '../../shared/types'
import type {
  AuditEntry,
  AuthUser,
  ChangePasswordRequest,
  CreateUserRequest,
  LoginRequest,
  LoginResponse,
  MeResponse,
  ResetUserPasswordRequest,
  UpdateUserRequest
} from '../../shared/auth'

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public data?: unknown
  ) {
    super(message)
  }
}

let unauthorizedHandler: (() => void) | null = null

/** 全局 401 回调：App.vue 注册后，任何接口掉登录都会回到登录页 */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn
}

function jsonHeaders(init?: RequestInit): Headers {
  const headers = new Headers(init?.headers)
  headers.set('Content-Type', 'application/json')
  // 服务端模式的 CSRF 防线：跨站表单无法自定义该头
  headers.set('X-Requested-With', 'vp-studio')
  return headers
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: jsonHeaders(init),
    credentials: 'same-origin'
  })
  let data: unknown = null
  try {
    data = await res.json()
  } catch { /* 空响应 */ }
  // 登录失败 / 启动探测的 401 由调用方处理，不触发全局「会话过期」回跳
  if (
    res.status === 401 &&
    !url.startsWith('/api/auth/login') &&
    url !== '/api/auth/me'
  ) {
    unauthorizedHandler?.()
  }
  if (!res.ok) {
    const msg =
      typeof data === 'object' && data !== null && 'error' in (data as Record<string, unknown>)
        ? String((data as Record<string, unknown>).error)
        : `请求失败 (${res.status})`
    throw new ApiError(msg, res.status, data)
  }
  return data as T
}

/** 从 Content-Disposition 取附件名（优先 RFC 5987 的 UTF-8 形式，目录名可能有中文） */
function filenameFromDisposition(cd: string): string {
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(cd)
  if (star) {
    try {
      return decodeURIComponent(star[1].trim())
    } catch { /* 落到下面的普通形式 */ }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(cd)
  return plain ? plain[1].trim() : ''
}

/** 触发浏览器保存文件：对象 URL 用完延迟释放，避免个别浏览器下载被截断 */
function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * 打包产物并直接下载（POST /api/build/zip 现在返回 zip 附件而不是 JSON）。
 * 走 blob 中转而不是直接跳 URL：失败时能拿到服务端的 error 文案，
 * 直接跳转会把 JSON 错误显示成整页、丢掉当前视图。
 */
async function downloadZip(): Promise<{ name: string; bytes: number; zipPath: string }> {
  const res = await fetch('/api/build/zip', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({}),
    credentials: 'same-origin'
  })
  if (res.status === 401) unauthorizedHandler?.()
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`
    try {
      const data = (await res.json()) as Record<string, unknown>
      if (data && typeof data.error === 'string') msg = data.error
    } catch { /* 非 JSON 响应 */ }
    throw new ApiError(msg, res.status)
  }
  const blob = await res.blob()
  const name = filenameFromDisposition(res.headers.get('content-disposition') ?? '') || 'dist.zip'
  const rawPath = res.headers.get('x-zip-path') ?? ''
  saveBlob(blob, name)
  return { name, bytes: blob.size, zipPath: rawPath ? decodeURIComponent(rawPath) : '' }
}

export const api = {
  // ---- 认证 / 账号 ----
  login: (body: LoginRequest) =>
    request<LoginResponse>('/api/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  logout: () => request<null>('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) }),
  me: () => request<MeResponse>('/api/auth/me'),
  changePassword: (body: ChangePasswordRequest) =>
    request<{ ok: boolean }>('/api/auth/password', { method: 'POST', body: JSON.stringify(body) }),
  listUsers: () => request<{ users: AuthUser[] }>('/api/users'),
  createUser: (body: CreateUserRequest) =>
    request<{ user: AuthUser }>('/api/users', { method: 'POST', body: JSON.stringify(body) }),
  updateUser: (id: string, body: UpdateUserRequest) =>
    request<{ user: AuthUser }>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    }),
  resetUserPassword: (id: string, body: ResetUserPasswordRequest) =>
    request<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}/password`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  deleteUser: (id: string) =>
    request<null>(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listAudit: (limit = 200) => request<{ entries: AuditEntry[] }>(`/api/audit?limit=${limit}`),

  getProject: () =>
    request<{ info: ProjectInfo; studioConfigExists: boolean; setupRequired?: boolean }>('/api/project'),
  getConfig: () => request<ConfigResponse & { exists: boolean }>('/api/config'),
  previewConfig: (body: ConfigPreviewRequest) =>
    request<ConfigPreviewResponse>('/api/config/preview', { method: 'POST', body: JSON.stringify(body) }),
  applyConfig: (body: ConfigApplyRequest) =>
    request<ConfigApplyResponse>('/api/config/apply', { method: 'POST', body: JSON.stringify(body) }),
  themeCleanup: () =>
    request<{ ok: boolean; removed: string[] }>('/api/theme/cleanup', { method: 'POST', body: JSON.stringify({}) }),
  injectPreview: () => request<InjectPreviewResponse>('/api/inject/preview'),
  getPages: () => request<{ pages: PageNode[]; srcDir: string }>('/api/pages'),
  listBackups: () => request<{ records: BackupRecord[] }>('/api/backup/list'),
  restoreBackup: (id: string) =>
    request<{ ok: boolean; files: string[] }>('/api/backup/restore', {
      method: 'POST',
      body: JSON.stringify({ id })
    }),
  // ---- Phase 2 ----
  listFiles: () => request<{ tree: import('../../shared/types').FileNode[] }>('/api/files'),
  createFile: (body: FileCreateRequest) =>
    request<{ ok: boolean }>('/api/files/create', { method: 'POST', body: JSON.stringify(body) }),
  renameFile: (body: FileRenameRequest) =>
    request<{ ok: boolean; linksFixed: number }>('/api/files/rename', { method: 'POST', body: JSON.stringify(body) }),
  deleteFile: (relPath: string) =>
    request<{ ok: boolean }>('/api/files/delete', { method: 'POST', body: JSON.stringify({ relPath }) }),
  writeRawFile: (relPath: string, content: string, baseHash?: string) =>
    request<{ hash: string }>('/api/files/write', {
      method: 'POST',
      body: JSON.stringify({ relPath, content, baseHash })
    }),
  readMarkdown: (relPath: string) =>
    request<MarkdownReadResponse>(`/api/markdown?path=${encodeURIComponent(relPath)}`),
  saveMarkdown: (body: MarkdownSaveRequest) =>
    request<MarkdownSaveResponse>('/api/markdown/save', { method: 'POST', body: JSON.stringify(body) }),
  listPosts: () => request<{ posts: PostSummary[] }>('/api/posts'),
  createPost: (body: PostCreateRequest) =>
    request<PostCreateResponse>('/api/posts/create', { method: 'POST', body: JSON.stringify(body) }),
  // ---- 栏目管理 ----
  listColumns: () => request<ColumnListResponse>('/api/columns'),
  createColumn: (body: ColumnCreateRequest) =>
    request<ColumnCreateResponse>('/api/columns/create', { method: 'POST', body: JSON.stringify(body) }),
  deleteColumn: (dir: string) =>
    request<{ ok: boolean }>('/api/columns/delete', { method: 'POST', body: JSON.stringify({ dir }) }),
  uploadImage: (body: UploadRequest) =>
    request<UploadResponse>('/api/upload', { method: 'POST', body: JSON.stringify(body) }),
  listImages: () => request<ImageListResponse>('/api/images'),
  deleteImage: (body: ImageDeleteRequest) =>
    request<{ ok: boolean }>('/api/images/delete', { method: 'POST', body: JSON.stringify(body) }),
  /** 画廊缩略图地址（走 studio 服务原始端点，限制在 public/ 内） */
  imageUrl: (path: string) => `/api/images/raw?path=${encodeURIComponent(path)}`,
  // ---- 媒体存储设置（工具级；不写 studio.config.json） ----
  getMediaSettings: () => request<MediaSettingsView>('/api/media/settings'),
  saveMediaSettings: (body: MediaSettingsUpdateRequest) =>
    request<MediaSettingsView>('/api/media/settings', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  saveMediaSecrets: (body: MediaSecretsUpdateRequest) =>
    request<MediaSettingsView>('/api/media/secrets', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  clearMediaSecrets: (provider?: MediaCloudProviderId) =>
    request<MediaSettingsView>('/api/media/secrets/clear', {
      method: 'POST',
      body: JSON.stringify({ provider })
    }),
  testMedia: () =>
    request<MediaTestResult>('/api/media/test', { method: 'POST', body: JSON.stringify({}) }),
  // ---- 可选依赖可视化安装（COS / OSS SDK） ----
  depsStatus: () => request<DependencyStatusResponse>('/api/deps/status'),
  installDependency: (body: DependencyInstallRequest) =>
    request<DependencyStatusResponse>('/api/deps/install', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  // ---- 项目依赖可视化安装（站点 node_modules/vitepress） ----
  projectDepsStatus: () => request<ProjectDepsStatusResponse>('/api/project/deps/status'),
  projectDepsInstall: () =>
    request<ProjectDepsStatusResponse>('/api/project/deps/install', {
      method: 'POST',
      body: JSON.stringify({})
    }),
  generateSidebar: (body: SidebarGenerateRequest) =>
    request<SidebarGenerateResponse>('/api/sidebar/generate', { method: 'POST', body: JSON.stringify(body) }),
  scanLinks: () => request<LinkScanResponse>('/api/links/scan', { method: 'POST', body: JSON.stringify({}) }),
  previewStart: () => request<PreviewStatusResponse>('/api/preview/start', { method: 'POST', body: JSON.stringify({}) }),
  previewStop: () => request<PreviewStatusResponse>('/api/preview/stop', { method: 'POST', body: JSON.stringify({}) }),
  previewStatus: () => request<PreviewStatusResponse>('/api/preview/status'),
  // ---- Phase 3 ----
  buildStart: () => request<BuildStatusResponse>('/api/build/start', { method: 'POST', body: JSON.stringify({}) }),
  buildStatus: () => request<BuildStatusResponse>('/api/build/status'),
  buildZip: downloadZip,
  // ---- 后台验证（配置写盘后的异步构建） ----
  verifyStatus: () => request<VerifyStatusResponse>('/api/verify/status'),
  verifyRetry: () => request<VerifyStatusResponse>('/api/verify/retry', { method: 'POST', body: JSON.stringify({}) }),
  diagnosticsScan: () => request<DiagnosticReport>('/api/diagnostics/scan', { method: 'POST', body: JSON.stringify({}) }),
  diagnosticsFix: (items: DiagnosticItem[]) =>
    request<DiagnosticsFixResponse>('/api/diagnostics/fix', { method: 'POST', body: JSON.stringify({ items }) }),
  deployPreview: (platform: DeployPlatform) =>
    request<DeployPreviewResponse>('/api/deploy/preview', { method: 'POST', body: JSON.stringify({ platform }) }),
  deployApply: (platform: DeployPlatform) =>
    request<DeployApplyResponse>('/api/deploy/apply', { method: 'POST', body: JSON.stringify({ platform }) }),
  // ---- 栏目发布 ----
  publishCheck: (body: PublishCheckRequest) =>
    request<PublishCheckResponse>('/api/publish/check', { method: 'POST', body: JSON.stringify(body) }),
  publishPreview: (body: PublishPreviewRequest) =>
    request<PublishPreviewResponse>('/api/publish/preview', { method: 'POST', body: JSON.stringify(body) }),
  publishApply: (body: PublishApplyRequest) =>
    request<PublishApplyResponse>('/api/publish/apply', { method: 'POST', body: JSON.stringify(body) }),
  // ---- 栏目同步 ----
  columnSyncPreview: (body: ColumnSyncPreviewRequest) =>
    request<ColumnSyncPreviewResponse>('/api/columns/sync/preview', { method: 'POST', body: JSON.stringify(body) }),
  columnSyncApply: (body: ColumnSyncApplyRequest) =>
    request<ColumnSyncApplyResponse>('/api/columns/sync/apply', { method: 'POST', body: JSON.stringify(body) }),
  // ---- 托管模式 ----
  managedPreview: () => request<ManagedPreviewResponse>('/api/managed/preview'),
  managedEnable: (body: ManagedEnableRequest) =>
    request<ManagedEnableResponse>('/api/managed/enable', { method: 'POST', body: JSON.stringify(body) }),
  managedDisable: () =>
    request<ManagedDisableResponse>('/api/managed/disable', { method: 'POST', body: JSON.stringify({}) }),
  // ---- 遮蔽键接管 ----
  shadowPreview: () =>
    request<ShadowPreviewResponse>('/api/shadow/preview', { method: 'POST', body: JSON.stringify({}) }),
  shadowApply: (body: ShadowApplyRequest) =>
    request<ShadowApplyResponse>('/api/shadow/apply', { method: 'POST', body: JSON.stringify(body) }),
  // ---- 迁移接管 ----
  migratePreview: (body: MigratePreviewRequest) =>
    request<MigratePreviewResponse>('/api/migrate/preview', { method: 'POST', body: JSON.stringify(body) }),
  migrateApply: (body: MigrateApplyRequest) =>
    request<MigrateApplyResponse>('/api/migrate/apply', { method: 'POST', body: JSON.stringify(body) }),
  // ---- 初始化向导 ----
  setupEnv: () => request<SetupEnvResponse>('/api/setup/env'),
  setupStart: (body: SetupOptions) =>
    request<SetupStatusResponse>('/api/setup/start', { method: 'POST', body: JSON.stringify(body) }),
  setupStatus: () => request<SetupStatusResponse>('/api/setup/status'),
  setupRecheck: () => request<SetupRecheckResponse>('/api/setup/recheck', { method: 'POST', body: JSON.stringify({}) })
}
