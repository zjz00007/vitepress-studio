import fs from 'node:fs'
import type { Stats } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import fastifyStatic from '@fastify/static'
import type {
  ConfigApplyRequest,
  ConfigPreviewRequest,
  ManagedEnableRequest,
  MigrateApplyRequest,
  MigratePreviewRequest,
  SetupOptions,
  StudioAttachMode,
  StudioConfig,
  FileCreateRequest,
  FileRenameRequest,
  MarkdownSaveRequest,
  PostCreateRequest,
  UploadRequest,
  ImageDeleteRequest,
  MediaSettingsView,
  MediaSettingsUpdateRequest,
  MediaSecretsUpdateRequest,
  DependencyInstallRequest,
  SidebarGenerateRequest,
  PublishCheckRequest,
  PublishPreviewRequest,
  PublishApplyRequest,
  ColumnSyncPreviewRequest,
  ColumnSyncApplyRequest,
  ColumnIndexSkipSummary,
  ColumnIndexWriteSummary,
  SidebarItem,
  ColumnCreateRequest,
  ColumnDeleteRequest
} from '../shared/types.js'
import {
  detectProject,
  checkInjected,
  deriveAttachMode,
  type DetectResult
} from './project.js'
import { BackupManager } from './backup.js'
import {
  ADOPTABLE_KEYS,
  adoptableShadowed,
  isJsonSafe,
  loadConfigValues,
  planShadowAdopt,
  stripShadowedKeys
} from './adopt.js'
import {
  readStudioConfig,
  writeStudioConfig,
  studioConfigPath,
  hashOf,
  isValidTheme,
  isValidFeatures,
  STUDIO_CONFIG_KEYS
} from './studioConfig.js'
import { previewConfigDiff } from './studioConfig.js'
import { buildInjectedContent, hasStudioConfigEntry, manualGuide, stripInjectedContent } from './inject.js'
import {
  buildWrapperContent,
  configDirUsable,
  disableManaged,
  enableManaged,
  findWrapper,
  wrapperAbsPath,
  wrapperExtFor,
  wrapperNeedsRefresh
} from './managed.js'
import { buildMigratePreview } from './migrate.js'
import { invalidateConfigSnapshot } from './configSnapshot.js'
import { planAttach } from './attachPlan.js'
import { SetupRunner } from './setup.js'
import { seedStudioConfigAfterSetup } from './setupTakeover.js'
import { OptionalDepsInstaller, isOptionalDependencyId } from './optionalDeps.js'
import { ProjectDepsRunner } from './projectDeps.js'
import { invalidatePagesCache, scanPagesCached, extractTitle } from './pages.js'
import { invalidatePageCountCache } from './project.js'
import { FileManager, sha1 } from './files.js'
import {
  ancestorColumnDirs,
  columnAutoList,
  columnIndexRelPath,
  listBlockLinks,
  planColumnIndexWrites,
  scanColumnIndexData,
  LIST_START,
  LIST_END,
  type ColumnIndexPlan
} from './column.js'
import { ContentManager, type MarkdownWriteRequest } from './content.js'
import { createImageProvider, type ImageProvider } from './images/provider.js'
import { ImageProviderError } from './images/errors.js'
import {
  clearMediaSecrets,
  loadMediaSettings,
  mediaProviderConfigs,
  mediaProviderSource,
  mediaSecretState,
  saveMediaSecrets,
  saveMediaSettings
} from './settings.js'
import { applyColumnConfig, buildColumnIndexContent } from './columns.js'
import { COLUMN_SLUG_RE, MAX_COLUMN_DEPTH, columnDepth, joinColumnDir, normalizeColumnDir } from '../shared/columnPath.js'
import { buildColumnSidebar, countNewLinks, createDateResolver, generateSidebar, mergesIntoByDir, mergeAddOnly, normalizeSidebar, resolveSidebarPrefix } from './autosidebar.js'
import { findBrokenLinks } from './links.js'
import { PreviewScheduler } from './preview.js'
import { SyncWatcher } from './sync.js'
import { BuildScheduler } from './build.js'
import { VerificationCenter, fastCheckConfig } from './verification.js'
import { attachmentDisposition, zipDirectory } from './zip.js'
import { diagnoseProject, fixDiagnostics, type DiagnosticItem } from './diagnostics.js'
import { buildDeployConfig, applyDeployConfig, type DeployPlatform } from './deploy.js'
import { cleanupThemeFiles, planThemeFiles, readThemeManifest, syncThemeFiles } from './theme.js'
import { registerSecurityHooks } from './security.js'
import { AuthStore } from './authStore.js'
import { openDatabase, type StudioDatabase } from './db.js'
import { ensureInitialAdmin, registerAuthGuard, registerAuthRoutes } from './authRoutes.js'
import { resolveDataDir } from './instanceLock.js'

/** 稳定序列化：忽略对象 key 顺序，用于比较 editor 提交的配置是否越界 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(',')}}`
}

/**
 * 解码上传内容：兼容裸 base64 与 data URI（data:image/png;base64,...）。
 * Buffer.from 对非法字符是宽容的，真正的格式校验交给 provider 的 magic bytes。
 */
function decodeBase64Payload(raw: unknown): Buffer | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const comma = raw.indexOf(',')
  const payload = raw.startsWith('data:') && comma >= 0 ? raw.slice(comma + 1) : raw
  try {
    const buf = Buffer.from(payload, 'base64')
    return buf.length > 0 ? buf : null
  } catch {
    return null
  }
}

export interface ServerOptions {
  root: string
  host: string
  port: number
  /** 服务端模式：强制认证、默认禁用初始化向导、绑定可配置 */
  serverMode?: boolean
  /** 浏览器访问地址（如 https://studio.example.com），用于 Host/Origin 白名单与 Cookie Secure */
  publicUrl?: string
  allowedHosts?: string[]
  allowedOrigins?: string[]
  /** 账号 / 会话 / 审计库所在目录；默认 <root>/.vitepress/.studio */
  dataDir?: string
  trustProxy?: boolean
  disableSetup?: boolean
  logLevel?: string
  previewHost?: string
  previewPublicUrl?: string
  /** 首次启动播种管理员（通常来自环境变量） */
  adminUser?: string
  adminPassword?: string
}

export interface ServerContext {
  detect: DetectResult
  backup: BackupManager
  injectedContent: string | null
  files: FileManager
  content: ContentManager
  images: ImageProvider
  preview: PreviewScheduler
  sync: SyncWatcher
  build: BuildScheduler
  verify: VerificationCenter
}

// ---------- 服务 ----------

export async function createServer(opts: ServerOptions): Promise<FastifyInstance> {
  const serverMode = Boolean(opts.serverMode)
  const setupDisabled = serverMode || Boolean(opts.disableSetup)

  // 图片上传走 base64 JSON，适度放宽请求体上限。
  const app = Fastify({
    logger: opts.logLevel ? { level: opts.logLevel } : false,
    bodyLimit: 20 * 1024 * 1024,
    trustProxy: opts.trustProxy ?? false
  })

  registerSecurityHooks(app, {
    serverMode,
    publicUrl: opts.publicUrl,
    allowedHosts: opts.allowedHosts,
    allowedOrigins: opts.allowedOrigins
  })
  app.setErrorHandler((error, _req, reply) => {
    const err = error as Error & { statusCode?: number }
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500
    return reply.code(status).send({ error: err.message || '服务器内部错误' })
  })

  const sync = new SyncWatcher()
  const setup = new SetupRunner(opts.root)
  // 可选依赖（COS/OSS SDK）可视化安装：装到 Studio 用户目录，装完重建图片 provider
  const depsInstaller = new OptionalDepsInstaller({
    projectRoot: opts.root,
    onInstalled: () => reloadImageProvider()
  })

  function buildContext(detect: DetectResult): ServerContext {
    const files = new FileManager(detect.srcDirAbs)
    const build = new BuildScheduler(opts.root, detect.info.srcDir)
    // 未识别到项目时也构造（管理器闲置不用）；stateFile 落在即将成为 .vitepress 的位置，
    // 但构造阶段只读不写，不会污染空目录。setup/recheck 后会用真实目录重建。
    const verify = new VerificationCenter({
      root: opts.root,
      srcDirAbs: detect.srcDirAbs,
      vitepressDir: detect.info.vitepressDir || path.join(detect.srcDirAbs, '.vitepress'),
      build,
      onChange: (status) => {
        // SSE 只用于通知「状态变了」，前端收到后拉 /api/verify/status 取完整结构；
        // 这样刷新页面/断线重连都不会依赖事件里的快照。
        sync.broadcast('verify-changed', {
          verification: status.latest,
          running: status.running,
          pending: status.pending
        })
      }
    })
    // 上次进程中断遗留的验证（interrupted）在启动时自动重新入队，
    // 否则右上角会一直停在「验证中断」，直到用户手动重新验证或再次保存。
    if (detect.info.isVitePressProject) verify.resumeInterrupted()
    return {
      detect,
      backup: new BackupManager(detect.info.vitepressDir, detect.info.root),
      injectedContent: null,
      files,
      content: new ContentManager(files),
      images: createImageProvider(detect.srcDirAbs, opts.root),
      preview: new PreviewScheduler(
        opts.root,
        detect.info.srcDir,
        5388,
        opts.previewHost ?? '127.0.0.1',
        opts.previewPublicUrl
      ),
      sync,
      build,
      verify
    }
  }

  // 未识别到项目时也构建 ctx（管理器闲置不用），由 preHandler 拦截业务路由，
  // 初始化向导完成后 recheck 原地重建。
  const initialDetect = detectProject(opts.root)
  if (serverMode && !initialDetect.info.isVitePressProject) {
    throw new Error(
      '服务端模式要求 --cwd 指向已存在的 VitePress 项目；初始化向导在服务端模式默认关闭，请先在本地初始化或手动放好站点。'
    )
  }
  let ctx: ServerContext = buildContext(initialDetect)
  // 项目依赖（node_modules/vitepress）可视化安装：装到项目根，成功后就地刷新项目探测
  const projectDeps = new ProjectDepsRunner(opts.root, {
    onInstalled: () => {
      ctx.detect = detectProject(opts.root)
    }
  })

  // 账号 / 会话 / 审计库只在服务端模式启用；本地模式零变化
  let db: StudioDatabase | null = null
  let cleanupTimer: NodeJS.Timeout | null = null
  if (serverMode) {
    const dataDir = resolveDataDir(opts.root, opts.dataDir)
    db = openDatabase(path.join(dataDir, 'studio.db'))
    const store = new AuthStore(db)
    const created = await ensureInitialAdmin(store, {
      username: opts.adminUser,
      password: opts.adminPassword
    })
    if (created) console.log('  ✔ 已创建初始管理员账号')
    const secureCookie = (opts.publicUrl ?? '').startsWith('https://')
    registerAuthGuard(app, store, { secureCookie })
    registerAuthRoutes(app, { store, secureCookie })

    // 每小时清理过期会话与 90 天前审计；unref 不阻塞进程退出
    cleanupTimer = setInterval(() => {
      try {
        store.pruneSessions()
        store.audit.prune(90)
      } catch {
        /* 清理失败不影响主流程 */
      }
    }, 60 * 60 * 1000)
    cleanupTimer.unref()
  }

  function startSync(): void {
    ctx.sync.start(ctx.detect.srcDirAbs, ctx.detect.info.vitepressDir, [
      studioConfigPath(ctx.detect.info.vitepressDir)
    ], (filePath, event) => {
      ctx.content.markPostPathChanged(filePath, event)
      ctx.verify.noteContentChanged(filePath)
      // 页面树 / 页面选择器短缓存：任何文件事件都失效，避免显示已删除/重命名的页面
      invalidatePagesCache(ctx.detect.srcDirAbs)
      invalidatePageCountCache(ctx.detect.srcDirAbs)
    })
  }
  if (ctx.detect.info.isVitePressProject) startSync()

  // 初始化向导完成前，除项目/向导/事件端点外一律拒绝；服务端模式默认禁用向导
  app.addHook('preHandler', async (req, reply) => {
    const url = req.url.split('?')[0]
    if (!url.startsWith('/api/')) return
    if (setupDisabled && url.startsWith('/api/setup/')) {
      return reply.code(403).send({ error: '服务端模式已禁用初始化向导' })
    }
    if (
      url === '/api/project' ||
      url === '/api/events' ||
      url === '/api/health' ||
      url.startsWith('/api/setup/') ||
      // 本地模式没有 /api/auth/* 路由，必须让它正常返回 404 供前端判断「认证未启用」；
      // 服务端模式启动时就要求项目已存在，放行也不影响初始化门禁。
      url.startsWith('/api/auth/')
    ) {
      return
    }
    if (!ctx.detect.info.isVitePressProject) {
      return reply.code(503).send({ error: '项目尚未初始化，请先完成初始化向导' })
    }
  })

  // 静态托管构建产物（开发模式下由 Vite dev server 提供，注册失败可忽略）
  const clientRoot = fileURLToPath(new URL('../client', import.meta.url))
  try {
    if (fs.existsSync(path.join(clientRoot, 'index.html'))) {
      await app.register(fastifyStatic, { root: clientRoot, prefix: '/' })
    }
  } catch { /* dev 模式忽略 */ }

  /**
   * 可选渲染器按需加载（P4）：mermaid / katex 体积过大不进 npm 包，本地缺失时 302 到
   * unpkg 取同版本资源——联网时功能不变，离线只影响文档里恰好含对应代码块的预览。
   * 其余 404 保持常规 JSON 提示。
   */
  let vditorCdnBase: string | null | undefined
  app.setNotFoundHandler((req, reply) => {
    const url = (req.url ?? '/').split('?')[0]
    if (url.startsWith('/vditor/')) {
      if (vditorCdnBase === undefined) vditorCdnBase = readVditorCdnBase(clientRoot)
      if (vditorCdnBase) return reply.redirect(`${vditorCdnBase}/${url.slice(1)}`, 302)
    }
    return reply.code(404).send({ error: `未找到: ${req.method} ${url}` })
  })

  // ---- 健康检查（Docker / 反代探测；不暴露任何敏感信息） ----
  app.get('/api/health', async () => ({ ok: true, uptime: process.uptime() }))

  // ---- 项目信息 ----
  app.get('/api/project', async () => {
    // 实时重扫：injected / managed / shadowedKeys 可能因外部编辑而变化。
    // pageCount 用 detectProject 的轻量目录计数（readdir），不再 scanPages 全量读文件解析标题——
    // 后者会为了一次计数把每篇 Markdown 的 frontmatter 都读一遍。
    const fresh = detectProject(opts.root)
    const info = fresh.info
    return { info, studioConfigExists: fs.existsSync(studioConfigPath(info.vitepressDir)), setupRequired: !info.isVitePressProject }
  })

  // ---- 初始化向导 ----
  app.get('/api/setup/env', async () => setup.checkEnv())

  app.post('/api/setup/start', async (req, reply) => {
    const body = req.body as SetupOptions
    if (!body || !['npm', 'pnpm', 'yarn', 'bun'].includes(body.packageManager)) {
      return reply.code(400).send({ error: '缺少或非法的包管理器' })
    }
    const siteDir = (body.siteDir ?? 'docs').trim().replace(/^\.?\/+/, '').replace(/\/+$/, '')
    if (!siteDir) return reply.code(400).send({ error: '缺少站点目录' })
    if (siteDir.includes('..') || path.isAbsolute(siteDir)) {
      return reply.code(400).send({ error: '站点目录必须是项目根内的相对路径' })
    }
    // 与前端表单同一套白名单：这些参数会进 shell 命令，放开会引入注入风险
    if (siteDir !== '.' && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(siteDir)) {
      return reply.code(400).send({ error: '站点目录只允许字母、数字、点、下划线、连字符与斜杠' })
    }
    if (!body.title || !body.title.trim()) return reply.code(400).send({ error: '缺少站点标题' })
    if (ctx.detect.info.isVitePressProject) return reply.code(400).send({ error: '当前目录已是 VitePress 项目，无需初始化' })
    if (setup.status().running) return setup.status()
    return setup.start({ ...body, siteDir })
  })

  app.get('/api/setup/status', async () => setup.status())

  app.post('/api/setup/recheck', async () => {
    const fresh = detectProject(opts.root)
    if (!fresh.info.isVitePressProject) return { ok: false, info: fresh.info }
    // 原地重建上下文：停旧子进程与监听，换新管理器（SyncWatcher 实例复用保留 SSE 客户端）
    ctx.verify.dispose()
    await Promise.all([ctx.preview.stop(), ctx.build.stop()])
    await ctx.sync.stop()
    ctx = buildContext(fresh)
    startSync()

    // 向导搭出的站点：把脚手架配置播种进 Studio 并建立合并入口，
    // 否则用户第一次在 Studio 改标题会被 config.<ext> 的字面量键遮蔽。
    // 只对全新站点（studio.config.json 不存在）生效，失败只报 reason 不阻断进入后台。
    const seeded = await seedStudioConfigAfterSetup(opts.root, fresh, ctx.backup)
    if (seeded.changed) ctx.detect = detectProject(opts.root)
    return { ok: true, info: ctx.detect.info, seeded }
  })

  // ---- 配置读取 ----
  app.get('/api/config', async () => {
    const { config, hash, exists } = readStudioConfig(ctx.detect.info.vitepressDir)
    const injected = ctx.detect.configAbsPath ? checkInjected(ctx.detect.configAbsPath) : false
    return { config, hash, injected, exists, mode: currentMode() }
  })

  /** 当前接入模式（文件系统实时推导） */
  function currentMode(): StudioAttachMode {
    const managed = findWrapper(ctx.detect.info.vitepressDir) !== null
    const injected = ctx.detect.configAbsPath ? checkInjected(ctx.detect.configAbsPath) : false
    return deriveAttachMode({ managed, injected })
  }

  /** 用户配置文件名（托管包装 import 用）；仅当胜出文件是扁平 config.<ext> 形态 */
  function userConfigFileName(): string | null {
    const base = ctx.detect.configAbsPath ? path.basename(ctx.detect.configAbsPath) : null
    return base && /^config\.(js|ts|mjs|mts)$/.test(base) ? base : null
  }

  // ---- 变更预览（写入前强制） ----
  /**
   * editor 的配置写权限只开放 columns（栏目中文名 / 自动列表开关）。
   * 前端虽然隐藏了站点配置页，但 API 必须自己兜底：把 columns 摘掉后，
   * 其余配置必须与磁盘完全一致，否则 403。
   */
  function editorConfigOutOfScope(req: FastifyRequest, submitted: StudioConfig): boolean {
    if (req.authUser?.role !== 'editor') return false
    const disk = readStudioConfig(ctx.detect.info.vitepressDir).config
    const withoutColumns = (config: StudioConfig): StudioConfig => {
      const copy = { ...config } as Record<string, unknown>
      delete copy.columns
      return copy as StudioConfig
    }
    return stableStringify(withoutColumns(submitted)) !== stableStringify(withoutColumns(disk))
  }

  app.post('/api/config/preview', async (req, reply) => {
    const body = req.body as ConfigPreviewRequest
    if (!isValidConfig(body?.config)) return reply.code(400).send({ error: '无效的配置结构' })
    if (editorConfigOutOfScope(req, body.config)) {
      return reply.code(403).send({ error: '编辑账号只能保存栏目相关配置；站点配置请让管理员修改' })
    }
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    const conflict = Boolean(body.baseHash && body.baseHash !== disk.hash)
    const diff = previewConfigDiff(ctx.detect.info.vitepressDir, body.config)
    const files: string[] = []
    if (diff.length > 0 || !disk.exists) files.push(studioConfigPath(ctx.detect.info.vitepressDir))
    // 主题文件规划（纯预览不落盘）：把将生成/删除的主题文件并入 files 列表展示
    const plan = planThemeFiles(ctx.detect.info.vitepressDir, body.config)
    const manifest = readThemeManifest(ctx.detect.info.vitepressDir)?.files ?? []
    const themeSummary = {
      created: [...plan.files.keys()].filter((rel) => !manifest.includes(rel)),
      updated: [...plan.files.keys()].filter((rel) => manifest.includes(rel)),
      removed: manifest.filter((rel) => !plan.files.has(rel)),
      skipped: plan.skipped
    }
    if (themeSummary.created.length || themeSummary.updated.length || themeSummary.removed.length) {
      for (const rel of [...themeSummary.created, ...themeSummary.updated, ...themeSummary.removed]) {
        files.push(path.join(ctx.detect.info.vitepressDir, ...rel.split('/')))
      }
    }
    return { diff, files, conflict, themeSummary }
  })

  // ---- 配置写入（含备份；可选同步注入 config.mts） ----
  // 写盘立即返回，构建验证交给 VerificationCenter 后台执行，见 verification.ts / ARCHITECTURE 4.1

  app.post('/api/config/apply', async (req, reply) => {
    const body = req.body as ConfigApplyRequest
    if (!isValidConfig(body?.config)) return reply.code(400).send({ error: '无效的配置结构' })
    if (editorConfigOutOfScope(req, body.config)) {
      return reply.code(403).send({ error: '编辑账号只能保存栏目相关配置；站点配置请让管理员修改' })
    }
    const editor = req.authUser?.role === 'editor'

    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    // editor 不允许 force 覆盖：冲突时先刷新，避免把管理员刚改的配置冲掉
    if (body.baseHash && body.baseHash !== disk.hash && (!body.force || editor)) {
      return reply.code(409).send({ error: '配置已被外部修改（IDE 或其他进程），请刷新对比后重试', conflict: true })
    }

    const filesToBackup: string[] = []
    if (disk.exists) filesToBackup.push(studioConfigPath(ctx.detect.info.vitepressDir))
    // 托管模式下包装文件已遮蔽配置，无需也不应再注入 config.mts；editor 永远不允许注入
    const injecting =
      !editor &&
      Boolean(body.inject && body.injectedContent && ctx.detect.configAbsPath) &&
      currentMode() !== 'managed'
    if (injecting && ctx.detect.configAbsPath) filesToBackup.push(ctx.detect.configAbsPath)

    if (injecting && body.injectedContent && !body.injectedContent.includes('studio.config.json')) {
      // 基本校验：注入内容必须包含合并入口，避免误写
      return reply.code(400).send({ error: '注入内容缺少 studio.config.json 合并入口，已中止' })
    }

    const backupId = ctx.backup.create(filesToBackup)

    if (injecting && ctx.detect.configAbsPath && body.injectedContent) {
      fs.writeFileSync(ctx.detect.configAbsPath, body.injectedContent, 'utf-8')
    }

    // 写盘前快速检查：只收集提示，不阻断写入（真正的构建验证在后台）
    const warnings = fastCheckConfig(body.config, ctx.detect.srcDirAbs)
    writeStudioConfig(ctx.detect.info.vitepressDir, body.config)
    // studio.config.json 已变：求值快照缓存必须失效，否则迁移向导 30s 内可能拿到旧配置
    invalidateConfigSnapshot()
    // 托管态下旧包装缺少 features 运行时 → 自动刷新（Studio 自有文件，写前备份）
    if (currentMode() === 'managed' && wrapperNeedsRefresh(ctx.detect.info.vitepressDir)) {
      const wrapper = findWrapper(ctx.detect.info.vitepressDir)
      if (wrapper) {
        ctx.backup.create([wrapper])
        enableManaged(ctx.detect.info.vitepressDir, userConfigFileName())
      }
    }
    // 主题文件同步（幂等，内容比对后通常零写入；变更自带备份，见 theme.ts）
    const themeResult = syncThemeFiles(ctx.detect.info.vitepressDir, body.config, ctx.backup)
    // 只写 studio.config.json 不会改变项目形态（页数 / 配置入口 / 主题门控都不变），
    // 不再跑一遍 detectProject()——大站点上那是一次同步全量 scanPages，白等几百毫秒。
    // 用落盘后的配置（而不是请求体）算 hash / 构建指纹：写盘会做空 description meta 清理，
    // 以磁盘为准才能让下一次相同保存稳定命中指纹复用。
    const written = readStudioConfig(ctx.detect.info.vitepressDir)
    return {
      ok: true,
      hash: written.hash,
      backupId,
      injected: ctx.detect.configAbsPath ? checkInjected(ctx.detect.configAbsPath) : false,
      mode: currentMode(),
      theme: themeResult,
      // 写盘已经成功：立即返回，后台验证通过 SSE 推送结果
      verification: ctx.verify.commit({
        config: written.config,
        reason: 'config',
        backupId,
        warnings
      })
    }
  })

  // ---- 主题孤儿文件清理（theme/ 下带 Studio 标记但不在 manifest 的文件，备份后删除） ----
  app.post('/api/theme/cleanup', async (req, reply) => {
    try {
      const removed = cleanupThemeFiles(ctx.detect.info.vitepressDir, ctx.backup)
      ctx.detect = detectProject(opts.root)
      return { ok: true, removed }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 遮蔽键接管：把 config.mts 的字面量键交给 Studio 管理（首体验一键修复） ----
  app.post('/api/shadow/preview', async (req, reply) => {
    // 配置文件可能在服务启动后才被外部改成带遮蔽键的形态，先重扫再判断
    ctx.detect = detectProject(opts.root)
    const configAbs = ctx.detect.configAbsPath
    if (!configAbs) return reply.code(400).send({ error: '未找到原生配置文件' })
    const wanted = adoptableShadowed(ctx.detect.info.shadowedKeys ?? [])
    if (wanted.length === 0) {
      return reply.code(400).send({ error: '没有可交给 Studio 管理的被遮蔽字段' })
    }
    try {
      const before = fs.readFileSync(configAbs, 'utf-8')
      const values = await loadConfigValues(configAbs, wanted)

      // 含函数等无法序列化的值搬过去会静默丢数据：这些键保留在原文件，单独告知用户手动处理
      const movable = wanted.filter(
        (k) => Object.prototype.hasOwnProperty.call(values, k) && isJsonSafe(values[k])
      )
      const manual = wanted.filter((k) => !movable.includes(k))

      const stripped = stripShadowedKeys(before, movable)
      if (stripped.removed.length === 0) {
        return reply.code(400).send({
          error: '这些字段的写法无法安全识别，已放弃自动改写，请手动把它们移到 Studio 管理的配置中',
          manual: wanted
        })
      }

      const disk = readStudioConfig(ctx.detect.info.vitepressDir)
      // 一律以站点当前生效值写入（与迁移向导 / head 去重 / buildEnd 排序同一原则），
      // 接管是零变化的搬运动作；Studio 侧存过但从未生效的旧值会被覆盖并单独提示。
      const { proposed, adopted, valueChanges } = planShadowAdopt(
        disk.config,
        values,
        stripped.removed
      )
      if (!isValidConfig(proposed)) {
        return reply.code(400).send({ error: '接管后的配置结构校验未通过，请手动处理' })
      }

      return {
        keys: stripped.removed,
        adopted,
        manual,
        valueChanges,
        diff: previewConfigDiff(ctx.detect.info.vitepressDir, proposed),
        configRelPath: ctx.detect.info.configRelPath,
        before,
        after: stripped.next,
        configHash: hashOf(before),
        proposed
      }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/shadow/apply', async (req, reply) => {
    const body = (req.body ?? {}) as {
      keys?: string[]
      after?: string
      proposed?: StudioConfig
      configHash?: string
    }
    ctx.detect = detectProject(opts.root)
    const configAbs = ctx.detect.configAbsPath
    if (!configAbs) return reply.code(400).send({ error: '未找到原生配置文件' })
    if (!Array.isArray(body.keys) || body.keys.length === 0 || !body.keys.every((k) => typeof k === 'string')) {
      return reply.code(400).send({ error: '缺少 keys' })
    }
    const allowed = new Set(ADOPTABLE_KEYS)
    if (!body.keys.every((k) => allowed.has(k))) return reply.code(400).send({ error: '包含不可接管的字段' })
    if (typeof body.after !== 'string') return reply.code(400).send({ error: '缺少 after（改写后的配置内容）' })
    if (typeof body.configHash !== 'string') return reply.code(400).send({ error: '缺少 configHash' })
    if (!isValidConfig(body.proposed)) return reply.code(400).send({ error: '无效的配置结构' })

    const before = fs.readFileSync(configAbs, 'utf-8')
    if (hashOf(before) !== body.configHash) {
      return reply.code(409).send({ error: '配置文件已被外部修改，请重新预览', conflict: true })
    }
    // 服务端按 keys 重新推导一遍，必须与预览时展示的内容逐字一致（防止陈旧/伪造内容落盘）
    let expected: string
    try {
      expected = stripShadowedKeys(before, body.keys).next
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
    if (expected !== body.after) {
      return reply.code(400).send({ error: '配置内容与预览不一致，请重新预览' })
    }

    const vpDir = ctx.detect.info.vitepressDir
    const disk = readStudioConfig(vpDir)
    const filesToBackup = [configAbs]
    if (disk.exists) filesToBackup.push(studioConfigPath(vpDir))
    const backupId = ctx.backup.create(filesToBackup)
    const warnings = fastCheckConfig(body.proposed, ctx.detect.srcDirAbs)

    fs.writeFileSync(configAbs, body.after, 'utf-8')
    writeStudioConfig(vpDir, body.proposed)
    invalidateConfigSnapshot()
    ctx.detect = detectProject(opts.root)
    const written = readStudioConfig(vpDir)

    return {
      ok: true,
      backupId,
      hash: written.hash,
      injected: checkInjected(configAbs),
      mode: currentMode(),
      shadowedKeys: ctx.detect.info.shadowedKeys,
      verification: ctx.verify.commit({
        config: written.config,
        reason: 'shadow',
        backupId,
        warnings
      })
    }
  })

  // ---- 迁移向导：把已有站点的核心数据吸收进 Studio（求值快照 + 混合接管） ----
  app.post('/api/migrate/preview', async (req, reply) => {
    // 预览不消费 pageCount：跳过全站遍历，避免每次勾选都同步扫一遍 srcDir
    ctx.detect = detectProject(opts.root, { skipPageCount: true })
    const configAbs = ctx.detect.configAbsPath
    if (!configAbs) return reply.code(400).send({ error: '未找到原生配置文件' })
    const body = (req.body ?? {}) as MigratePreviewRequest
    if (body.keys !== undefined && (!Array.isArray(body.keys) || !body.keys.every((k) => typeof k === 'string'))) {
      return reply.code(400).send({ error: 'keys 必须是字符串数组' })
    }
    try {
      const vpDir = ctx.detect.info.vitepressDir
      return await buildMigratePreview({
        root: opts.root,
        vitepressDir: vpDir,
        configAbs,
        configRelPath: ctx.detect.info.configRelPath ?? path.basename(configAbs),
        canManage: ctx.detect.info.canManage && configDirUsable(vpDir),
        alreadyManaged: findWrapper(vpDir) !== null,
        userConfigFileName: userConfigFileName(),
        keys: body.keys,
        features: body.features,
        enableManaged: body.enableManaged
      })
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/migrate/apply', async (req, reply) => {
    const body = (req.body ?? {}) as MigrateApplyRequest
    ctx.detect = detectProject(opts.root)
    const configAbs = ctx.detect.configAbsPath
    if (!configAbs) return reply.code(400).send({ error: '未找到原生配置文件' })
    if (!Array.isArray(body.keys) || body.keys.length === 0 || !body.keys.every((k) => typeof k === 'string')) {
      return reply.code(400).send({ error: '缺少 keys' })
    }
    const allowed = new Set(ADOPTABLE_KEYS)
    if (!body.keys.every((k) => allowed.has(k))) return reply.code(400).send({ error: '包含不可接管的字段' })
    if (typeof body.after !== 'string') return reply.code(400).send({ error: '缺少 after（改写后的配置内容）' })
    if (typeof body.configHash !== 'string') return reply.code(400).send({ error: '缺少 configHash' })
    if (!isValidConfig(body.proposed)) return reply.code(400).send({ error: '无效的配置结构' })

    const before = fs.readFileSync(configAbs, 'utf-8')
    if (hashOf(before) !== body.configHash) {
      return reply.code(409).send({ error: '配置文件已被外部修改，请重新预览', conflict: true })
    }
    // 与遮蔽键接管同一套防线：服务端按 keys 重新剥离，再据此算合并入口，必须与预览逐字一致
    let expected: string
    try {
      expected = stripShadowedKeys(before, body.keys).next
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }

    const vpDir = ctx.detect.info.vitepressDir
    const canManageNow = ctx.detect.info.canManage && configDirUsable(vpDir)
    const existingWrapper = findWrapper(vpDir)
    const plan = planAttach({
      source: expected,
      canManage: canManageNow,
      alreadyManaged: existingWrapper !== null,
      alreadyInjected: hasStudioConfigEntry(before),
      enableManaged: Boolean(body.enableManaged)
    })
    // 混合接管的生效前提：没有合并入口时 studio.config.json 不会被读到，接管的键会凭空失效。
    // 宁可拒绝写入也不能留下坏状态（写入前拦截，此刻尚未改动任何文件）。
    if (plan.error) {
      return reply.code(400).send({ error: `无法建立配置合并入口：${plan.error}` })
    }
    if (plan.content !== body.after) {
      return reply.code(400).send({ error: '配置内容与预览不一致，请重新预览' })
    }

    const disk = readStudioConfig(vpDir)
    const filesToBackup = [configAbs]
    if (disk.exists) filesToBackup.push(studioConfigPath(vpDir))
    if (existingWrapper) filesToBackup.push(existingWrapper)
    // 回滚必须原子：本次新建的文件记为 absent，恢复备份时一并删掉（否则包装会残留成孤儿）
    const absent: string[] = []
    if (!disk.exists) absent.push(studioConfigPath(vpDir))
    if (plan.mode === 'managed' && !existingWrapper) {
      absent.push(wrapperAbsPath(vpDir, wrapperExtFor(userConfigFileName())))
    }
    const backupId = ctx.backup.create(filesToBackup, undefined, absent)
    if (!backupId) return reply.code(500).send({ error: '创建备份失败，已中止写入' })

    try {
      fs.writeFileSync(configAbs, plan.content, 'utf-8')
      writeStudioConfig(vpDir, body.proposed)
      // 配置源码已变：丢弃求值快照缓存，避免下一次预览拿到旧值（hash 校验本就会挡住，这里显式清理）
      invalidateConfigSnapshot()

      // 混合接管的生效前提：托管包装（未接入时一并启用；已托管则确保包装含 features 运行时）
      if (plan.mode === 'managed' && (!existingWrapper || wrapperNeedsRefresh(vpDir))) {
        enableManaged(vpDir, userConfigFileName())
      }
    } catch (e) {
      // 写盘中途失败（磁盘满 / 包装生成失败等）：恢复备份，绝不能留下半接管状态
      ctx.backup.restore(backupId)
      invalidateConfigSnapshot()
      return reply.code(500).send({ error: `写入失败，已回滚: ${(e as Error).message}` })
    }

    ctx.detect = detectProject(opts.root)
    const written = readStudioConfig(ctx.detect.info.vitepressDir)
    return {
      ok: true,
      attachMode: plan.mode,
      backupId,
      hash: written.hash,
      mode: currentMode(),
      shadowedKeys: ctx.detect.info.shadowedKeys,
      verification: ctx.verify.commit({
        config: written.config,
        reason: 'migrate',
        backupId,
        warnings: fastCheckConfig(written.config, ctx.detect.srcDirAbs)
      })
    }
  })

  // ---- 托管模式（config/index.* 包装遮蔽，零文件修改） ----
  app.get('/api/managed/preview', async () => {
    const vpDir = ctx.detect.info.vitepressDir
    const existing = findWrapper(vpDir)
    const configPath = ctx.detect.configAbsPath ?? undefined
    if (existing) {
      return {
        canManage: true,
        wrapperContent: fs.readFileSync(existing, 'utf-8'),
        targetPath: existing,
        revertContent: null,
        configPath
      }
    }
    if (!ctx.detect.info.canManage || !configDirUsable(vpDir)) {
      return {
        canManage: false,
        reason: '.vitepress/config 目录已被其他文件占用（如已存在 config/index.*），无法使用托管模式；请改用注入模式或先手动清理。',
        configPath
      }
    }
    const ucf = userConfigFileName()
    let revertContent: string | null = null
    if (ucf && configPath && checkInjected(configPath)) {
      revertContent = stripInjectedContent(fs.readFileSync(configPath, 'utf-8'))
    }
    return {
      canManage: true,
      wrapperContent: buildWrapperContent(ucf),
      targetPath: wrapperAbsPath(vpDir, wrapperExtFor(ucf)),
      revertContent,
      configPath
    }
  })

  app.post('/api/managed/enable', async (req, reply) => {
    const body = (req.body ?? {}) as ManagedEnableRequest
    const vpDir = ctx.detect.info.vitepressDir
    const ucf = userConfigFileName()
    const existing = findWrapper(vpDir)
    if (!existing && (!ctx.detect.info.canManage || !configDirUsable(vpDir))) {
      return reply.code(400).send({ error: '当前项目不适用托管模式，请使用注入模式接入' })
    }
    let backupId: string | null = null
    let reverted = false
    // 从注入态切换：还原 config.mts（服务端重新生成剥离结果并与用户确认内容比对，防错写）
    if (body.revertContent && ctx.detect.configAbsPath && checkInjected(ctx.detect.configAbsPath)) {
      const original = fs.readFileSync(ctx.detect.configAbsPath, 'utf-8')
      const expected = stripInjectedContent(original)
      if (body.revertContent !== expected) {
        return reply.code(400).send({ error: '还原内容与预期不一致（config.mts 可能已被外部修改），请重新预览' })
      }
      backupId = ctx.backup.create([ctx.detect.configAbsPath])
      fs.writeFileSync(ctx.detect.configAbsPath, expected, 'utf-8')
      reverted = true
    }
    const wrapperPath = enableManaged(vpDir, ucf)
    ctx.detect = detectProject(opts.root)
    return { ok: true, wrapperPath, backupId, reverted }
  })

  app.post('/api/managed/disable', async () => {
    const vpDir = ctx.detect.info.vitepressDir
    const wrapper = findWrapper(vpDir)
    const backupId = wrapper ? ctx.backup.create([wrapper]) : null
    const removed = disableManaged(vpDir)
    ctx.detect = detectProject(opts.root)
    return { ok: true, removed, backupId }
  })

  // ---- config.mts 注入预览 ----
  app.get('/api/inject/preview', async () => {
    if (!ctx.detect.configAbsPath) {
      return { canInject: false, reason: '未找到 VitePress 配置文件（config.mts / config.ts 等）' }
    }
    if (checkInjected(ctx.detect.configAbsPath)) {
      return { canInject: false, reason: '已包含 studio 合并入口，无需注入' }
    }
    const original = fs.readFileSync(ctx.detect.configAbsPath, 'utf-8')
    const result = buildInjectedContent(original)
    if (!result.ok) {
      return {
        canInject: false,
        reason: result.reason ?? manualGuide(ctx.detect.info.configRelPath ?? 'config.mts')
      }
    }
    return { canInject: true, content: result.content }
  })

  // ---- 页面树 ----
  app.get('/api/pages', async () => {
    return { pages: scanPagesCached(ctx.detect.srcDirAbs), srcDir: ctx.detect.info.srcDir }
  })

  // ---- 备份 ----
  app.get('/api/backup/list', async () => ({ records: ctx.backup.list() }))

  app.post('/api/backup/restore', async (req, reply) => {
    const { id } = (req.body ?? {}) as { id?: string }
    if (!id) return reply.code(400).send({ error: '缺少备份 id' })
    const result = ctx.backup.restore(id)
    if (!result.ok) return reply.code(404).send({ error: '备份不存在或无法恢复' })
    for (const f of result.files) ctx.content.markPostPathChanged(f, 'change')
    return { ok: true, files: result.files }
  })

  // ---- 文件管理 ----
  app.get('/api/files', async () => ({ tree: ctx.files.listTree() }))

  // 原始整文件写入（源码模式），乐观锁防冲突，写入前备份
  app.post('/api/files/write', async (req, reply) => {
    const { relPath, content, baseHash, force } = (req.body ?? {}) as {
      relPath?: string
      content?: string
      baseHash?: string
      force?: boolean
    }
    try {
      if (!relPath || typeof content !== 'string') return reply.code(400).send({ error: '参数不完整' })
      if (baseHash !== undefined && typeof baseHash !== 'string') {
        return reply.code(400).send({ error: 'baseHash 必须是字符串' })
      }
      const abs = ctx.files.resolveWritable(relPath)
      if (!fs.existsSync(abs)) return reply.code(404).send({ error: '文件不存在: ' + relPath })
      if (!baseHash && force !== true) {
        return reply.code(400).send({
          error: '缺少 baseHash（乐观锁）：请先读取文件拿到 hash 再写入；确实要覆盖外部修改时请显式传 force: true'
        })
      }
      ctx.backup.create([abs])
      const hash = ctx.files.writeFile(relPath, content, force === true ? undefined : baseHash)
      if (hash === null) return reply.code(409).send({ error: '文件已被外部修改，请先重新加载' })
      ctx.content.markPostPathChanged(relPath, 'change')
      return { hash }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/files/create', async (req, reply) => {
    const body = req.body as FileCreateRequest
    try {
      if (!body?.relPath || (body.type !== 'file' && body.type !== 'dir')) {
        return reply.code(400).send({ error: '参数不完整' })
      }
      ctx.files.create(body.relPath, body.type)
      if (body.type === 'file') ctx.content.markPostPathChanged(body.relPath, 'add')
      return { ok: true }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/files/rename', async (req, reply) => {
    const body = req.body as FileRenameRequest
    try {
      if (!body?.from || !body?.to) return reply.code(400).send({ error: '参数不完整' })
      const result = ctx.files.rename(
        body.from,
        body.to,
        (abs) => ctx.backup.create([abs])
      )
      ctx.content.markPostPathChanged(body.from, result.isDir ? 'unlinkDir' : 'unlink')
      ctx.content.markPostPathChanged(body.to, result.isDir ? 'addDir' : 'add')
      return { ok: true, linksFixed: result.linksFixed }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/files/delete', async (req, reply) => {
    const { relPath } = (req.body ?? {}) as { relPath?: string }
    try {
      if (!relPath) return reply.code(400).send({ error: '缺少路径' })
      const abs = ctx.files.resolveWritable(relPath)
      const isDir = fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory() ?? false
      ctx.backup.create([abs])
      ctx.files.delete(relPath)
      ctx.content.markPostPathChanged(relPath, isDir ? 'unlinkDir' : 'unlink')
      return { ok: true }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 文章管理（CMS 内容管理） ----
  app.get('/api/posts', async () => ({ posts: ctx.content.listPosts() }))

  app.post('/api/posts/create', async (req, reply) => {
    const body = (req.body ?? {}) as PostCreateRequest
    try {
      if (!body.title || !body.title.trim()) return reply.code(400).send({ error: '缺少标题' })
      return ctx.content.createPost(body)
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 栏目管理（目录英文名 ↔ 中文显示名绑定） ----
  app.get('/api/columns', async () => {
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    // 目录结构与文章计数走共享索引（文件变动自动失效）；中文名映射每次按当前配置叠加
    return { columns: applyColumnConfig(ctx.content.columnStats(), disk.config) }
  })

  app.post('/api/columns/create', async (req, reply) => {
    const body = (req.body ?? {}) as ColumnCreateRequest
    try {
      const label = (body.label ?? '').trim()
      if (!label) return reply.code(400).send({ error: '缺少栏目名' })
      const slug = (body.slug ?? '').trim().toLowerCase()
      if (!slug) return reply.code(400).send({ error: '缺少目录名' })
      if (!COLUMN_SLUG_RE.test(slug)) {
        return reply.code(400).send({ error: '目录名只能使用小写字母、数字和连字符，且不能以连字符开头或结尾' })
      }
      // 上级栏目必须真实存在：create(dir) 是 recursive 的，typo 会静默建出一条链
      const parentDir = normalizeColumnDir(body.parentDir)
      if (parentDir) {
        const cleanParent = cleanColumnDir(parentDir)
        if (!cleanParent) return reply.code(400).send({ error: `上级栏目目录不合法: ${parentDir}` })
        let isDir = false
        try {
          isDir = fs.statSync(ctx.files.resolve(cleanParent)).isDirectory()
        } catch { /* 不存在按下方报错 */ }
        if (!isDir) return reply.code(400).send({ error: `上级栏目不存在: ${cleanParent}` })
      }
      const dir = joinColumnDir(parentDir, slug)
      // 层级上限：只限制新建，已有更深目录仍可扫描/删除/同步
      if (columnDepth(dir) > MAX_COLUMN_DEPTH) {
        return reply.code(400).send({
          error: `最多支持 ${MAX_COLUMN_DEPTH} 级栏目，当前将创建第 ${columnDepth(dir)} 级: ${dir}`
        })
      }
      const indexRel = columnIndexRelPath(dir)
      if (ctx.files.exists(dir)) return reply.code(400).send({ error: `目录已存在: ${dir}` })
      if (ctx.files.exists(indexRel)) return reply.code(400).send({ error: `栏目页已存在: ${indexRel}` })
      const absDir = ctx.files.resolveWritable(dir)
      ctx.files.create(dir, 'dir')
      try {
        fs.writeFileSync(ctx.files.resolveWritable(indexRel), buildColumnIndexContent(label), 'utf-8')
      } catch (e) {
        // 目录是本次新建的：写栏目页失败时回滚，避免留下结构不完整的空栏目
        fs.rmSync(absDir, { recursive: true, force: true })
        throw e
      }
      ctx.content.invalidateColumnStats()
      return { dir, indexRel }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/columns/delete', async (req, reply) => {
    const body = (req.body ?? {}) as ColumnDeleteRequest
    try {
      const dir = normalizeColumnDir(body.dir)
      if (!dir) return reply.code(400).send({ error: '缺少栏目目录' })
      // 仅允许删除空栏目（目录内除栏目页外没有其他文件），防误删有内容的栏目
      const abs = ctx.files.resolveWritable(dir)
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
        return reply.code(400).send({ error: `目录不存在: ${dir}` })
      }
      const others = fs.readdirSync(abs).filter((n) => !/^index\.(md|markdown)$/i.test(n))
      if (others.length > 0) {
        return reply.code(400).send({ error: '栏目内还有文章或子目录，请先清空再删除（防止误删）' })
      }
      ctx.backup.create([abs])
      ctx.files.delete(dir)
      ctx.content.invalidateColumnStats()
      return { ok: true }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- Markdown 读写 ----
  app.get('/api/markdown', async (req, reply) => {
    const relPath = (req.query as { path?: string }).path
    if (!relPath) return reply.code(400).send({ error: '缺少 path 参数' })
    try {
      const r = ctx.content.read(relPath)
      return { relPath: r.relPath, body: r.body, frontmatter: r.frontmatter, content: r.content, hash: r.hash }
    } catch {
      return reply.code(404).send({ error: `文件不存在或不可读: ${relPath}` })
    }
  })

  // Markdown 保存：参数显式校验（不再静默忽略未知参数名）+ 默认强制乐观锁
  app.post('/api/markdown/save', async (req, reply) => {
    const body = (req.body ?? {}) as MarkdownSaveRequest & { content?: unknown; force?: unknown }
    try {
      if (!body.relPath || typeof body.relPath !== 'string') {
        return reply.code(400).send({ error: '缺少 relPath' })
      }
      // 未知参数名必须报错：否则 content 会被当没传、乐观锁被静默跳过，造成「保存成功但没保存」
      if (body.content !== undefined && body.body === undefined) {
        return reply.code(400).send({ error: '参数名应为 body（Markdown 正文），而非 content' })
      }
      if (body.body === undefined && body.frontmatter === undefined) {
        return reply.code(400).send({ error: '缺少 body 或 frontmatter（至少提供一项）' })
      }
      if (body.body !== undefined && typeof body.body !== 'string') {
        return reply.code(400).send({ error: 'body 必须是字符串' })
      }
      if (
        body.frontmatter !== undefined &&
        (typeof body.frontmatter !== 'object' || body.frontmatter === null || Array.isArray(body.frontmatter))
      ) {
        return reply.code(400).send({ error: 'frontmatter 必须是对象' })
      }
      if (body.baseHash !== undefined && typeof body.baseHash !== 'string') {
        return reply.code(400).send({ error: 'baseHash 必须是字符串' })
      }
      const force = body.force === true
      if (!body.baseHash && !force) {
        return reply.code(400).send({
          error: '缺少 baseHash（乐观锁）：请先读取文件拿到 hash 再保存；确实要覆盖外部修改时请显式传 force: true'
        })
      }
      const abs = ctx.files.resolveWritable(body.relPath)
      if (!fs.existsSync(abs)) return reply.code(404).send({ error: '文件不存在: ' + body.relPath })
      // 写入前自动备份
      ctx.backup.create([abs])
      const writeReq: MarkdownWriteRequest = { relPath: body.relPath }
      if (body.body !== undefined) writeReq.body = body.body
      if (body.frontmatter !== undefined) writeReq.frontmatter = body.frontmatter
      if (!force && body.baseHash !== undefined) writeReq.baseHash = body.baseHash
      const hash = ctx.content.write(writeReq)
      if (hash === null) {
        return reply.code(409).send({ error: '文件已被外部修改（IDE 或其他进程），请先重新加载对比' })
      }
      return { hash }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 图片上传 ----
  app.post('/api/upload', async (req, reply) => {
    const body = req.body as UploadRequest
    if (!body?.filename) return reply.code(400).send({ error: '缺少 filename 参数' })
    const data = decodeBase64Payload(body.data)
    if (!data) return reply.code(400).send({ error: '缺少图片内容或 base64 无效' })
    try {
      return await ctx.images.upload({ filename: body.filename, data, category: body.category })
    } catch (e) {
      const err = e as Error & { statusCode?: number }
      const status =
        err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 400
      return reply.code(status).send({ error: err.message })
    }
  })

  // ---- 图片管理（画廊） ----
  app.get('/api/images', async () => ({ images: await ctx.images.list() }))

  /**
   * 图片响应统一出口：画廊/编辑器会反复请求同一张图（lazy 加载、切页面回来）。
   * 带上私有缓存 + ETag，刷新时命中 304，避免整页图片重新下载。
   */
  function sendImage(
    req: FastifyRequest,
    reply: FastifyReply,
    hit: { abs: string; mime: string; stat: Stats }
  ) {
    const etag = `"${hit.stat.mtimeMs.toString(16)}-${hit.stat.size.toString(16)}"`
    reply.header('Cache-Control', 'private, max-age=86400')
    reply.header('ETag', etag)
    reply.header('Last-Modified', hit.stat.mtime.toUTCString())
    if (req.headers['if-none-match'] === etag) return reply.code(304).send()
    if (hit.mime === 'image/svg+xml') {
      reply.header('Content-Security-Policy', "script-src 'none'; object-src 'none'")
    }
    return reply.type(hit.mime).send(fs.createReadStream(hit.abs))
  }

  /** provider.read 的统一出口：本地流式返回，云端 302 到短时签名地址 */
  async function replyImage(req: FastifyRequest, reply: FastifyReply, relPath: string) {
    try {
      const hit = await ctx.images.read(relPath)
      if (!hit) return reply.code(404).send({ error: '图片不存在' })
      if (hit.kind === 'redirect') {
        // 签名地址会变且有时效，不能把 302 本身缓存住
        reply.header('Cache-Control', 'no-store')
        return reply.code(302).header('location', hit.url).send()
      }
      return sendImage(req, reply, hit)
    } catch (e) {
      const err = e as { statusCode?: number; message?: string }
      return reply
        .code(err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500)
        .send({ error: err.message ?? '读取图片失败' })
    }
  }

  // 图片原始内容（仅供本工具画廊缩略图使用），路径强制限制在 public/ 内
  app.get('/api/images/raw', async (req, reply) => {
    const p = (req.query as { path?: string }).path
    if (!p) return reply.code(400).send({ error: '缺少 path 参数' })
    return replyImage(req, reply, p)
  })

  // 图片直链（对齐 VitePress：public/ 挂在站点根）。
  // 上传的图片保存在 <srcDir>/public/images/...，markdown 写 /images/xxx；
  // Studio 自己的服务也要能出这些文件，否则编辑器右侧预览 <img src="/images/xxx"> 会 404。
  app.get('/images/*', async (req, reply) => {
    const rest = (req.params as { '*': string })['*'] ?? ''
    return replyImage(req, reply, `public/images/${rest}`)
  })

  // 删除图片：删除前先备份，可在「备份管理」回滚
  app.post('/api/images/delete', async (req, reply) => {
    const body = req.body as ImageDeleteRequest
    if (!body?.path) return reply.code(400).send({ error: '缺少 path 参数' })
    try {
      await ctx.images.remove(body.path, { beforeDelete: (abs) => ctx.backup.create([abs]) })
      return { ok: true }
    } catch (e) {
      const err = e as Error & { statusCode?: number }
      const msg = err.message
      const status =
        err.statusCode && err.statusCode >= 400 && err.statusCode < 600
          ? err.statusCode
          : msg.includes('路径非法')
            ? 400
            : 404
      return reply.code(status).send({ error: msg })
    }
  })

  /** 当前媒体设置的只读视图（密钥永远只给脱敏状态；每个后端各带自己的配置/状态） */
  function currentMediaView(): MediaSettingsView {
    const media = loadMediaSettings()
    const configs = mediaProviderConfigs()
    return {
      provider: media.provider,
      providerSource: mediaProviderSource(),
      bucket: media.bucket ?? null,
      region: media.region ?? null,
      domain: media.domain ?? null,
      prefix: media.prefix ?? null,
      providers: {
        cos: {
          bucket: configs.cos?.bucket ?? null,
          region: configs.cos?.region ?? null,
          domain: configs.cos?.domain ?? null,
          prefix: configs.cos?.prefix ?? null
        },
        oss: {
          bucket: configs.oss?.bucket ?? null,
          region: configs.oss?.region ?? null,
          domain: configs.oss?.domain ?? null,
          prefix: configs.oss?.prefix ?? null
        }
      },
      secret: mediaSecretState(),
      secrets: {
        cos: mediaSecretState('cos'),
        oss: mediaSecretState('oss')
      }
    }
  }

  /** 设置/凭证变化后重建 provider，下一次上传立即使用新后端 */
  function reloadImageProvider(): void {
    ctx.images = createImageProvider(ctx.detect.srcDirAbs, opts.root)
  }

  // ---- 媒体存储设置（写用户级 settings.json / secrets.json，不写 studio.config.json） ----
  app.get('/api/media/settings', async () => currentMediaView())

  app.post('/api/media/settings', async (req, reply) => {
    const body = req.body as MediaSettingsUpdateRequest
    if (!body || typeof body !== 'object') return reply.code(400).send({ error: '缺少设置内容' })
    if (
      body.provider !== undefined &&
      !['local', 'cos', 'oss'].includes(body.provider)
    ) {
      return reply.code(400).send({ error: '不支持的存储后端' })
    }
    try {
      saveMediaSettings({
        provider: body.provider,
        bucket: body.bucket === null ? '' : body.bucket,
        region: body.region === null ? '' : body.region,
        domain: body.domain === null ? '' : body.domain,
        prefix: body.prefix === null ? '' : body.prefix
      })
      reloadImageProvider()
      return currentMediaView()
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/media/secrets', async (req, reply) => {
    const body = req.body as MediaSecretsUpdateRequest
    if (!body || typeof body !== 'object') return reply.code(400).send({ error: '缺少凭证内容' })
    try {
      const provider = body.provider === 'cos' || body.provider === 'oss' ? body.provider : undefined
      saveMediaSecrets(
        {
          secretId: body.secretId,
          secretKey: body.secretKey,
          sessionToken: body.sessionToken
        },
        provider
      )
      reloadImageProvider()
      return currentMediaView()
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/media/secrets/clear', async (req) => {
    const body = (req.body ?? {}) as { provider?: unknown }
    clearMediaSecrets(body.provider === 'cos' || body.provider === 'oss' ? body.provider : undefined)
    reloadImageProvider()
    return currentMediaView()
  })

  app.post('/api/media/test', async () => {
    try {
      return await ctx.images.test()
    } catch (e) {
      const err = e as Error
      return {
        ok: false,
        provider: loadMediaSettings().provider,
        message: err instanceof ImageProviderError ? err.message : `连接测试失败：${err.message}`
      }
    }
  })

  // ---- 可选依赖可视化安装（COS / OSS SDK，装到 Studio 用户目录） ----
  app.get('/api/deps/status', async () => depsInstaller.status())

  app.post('/api/deps/install', async (req, reply) => {
    const body = req.body as DependencyInstallRequest | null
    if (!body || !isOptionalDependencyId(body.id)) {
      return reply.code(400).send({ error: '未知的依赖 id（仅支持 cos / oss）' })
    }
    return depsInstaller.install(body.id)
  })

  // ---- 侧边栏自动生成（只增不删） ----
  app.post('/api/sidebar/generate', async (req, reply) => {
    const body = req.body as SidebarGenerateRequest
    try {
      if (!body?.prefix) return reply.code(400).send({ error: '缺少路由前缀' })
      const scope = body.scopeDir ?? ''
      const generated = generateSidebar({
        srcDirAbs: ctx.detect.srcDirAbs,
        scopeDir: scope,
        sortRule: body.sortRule ?? 'filename'
      })

      // 读取磁盘上的最新配置计算合并（只增不删）
      const disk = readStudioConfig(ctx.detect.info.vitepressDir)
      const sidebar = normalizeSidebar(disk.config.themeConfig?.sidebar)
      // 子栏目优先并入已有父级侧边栏，避免新建平铺键顶掉原分组
      const prefix = scope ? resolveSidebarPrefix(sidebar, scope) : body.prefix
      const existing = sidebar[prefix] ?? []
      const labeled = applyColumnLabels(generated, scope, disk.config.columns, existing)
      const target = scope ? buildColumnSidebar(prefix, scope, labeled, disk.config.columns) : labeled
      const dateOf = createDateResolver(ctx.detect.srcDirAbs)
      const merged = mergeAddOnly(existing, target, { dateOf })

      const addedCount = countNewLinks(existing, target)

      return { addedCount, mergedItems: merged, prefix }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 栏目发布（index.md 作为栏目页，文章自动入列表 + 侧边栏收录） ----

  const MD_EXT_RE = /\.(md|markdown)$/i
  const INDEX_MD_RE = /^index\.(md|markdown)$/i

  /** 文章所属栏目目录（POSIX），根目录返回 '' */
  function columnDirOf(relPath: string): string {
    const clean = relPath.replace(/\\/g, '/')
    const idx = clean.lastIndexOf('/')
    return idx === -1 ? '' : clean.slice(0, idx)
  }

  /** 校验客户端传来的栏目目录：只接受 srcDir 内的相对 POSIX 目录 */
  function cleanColumnDir(dir: unknown): string | null {
    if (typeof dir !== 'string') return null
    const clean = dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!clean) return null
    const parts = clean.split('/')
    if (parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.'))) return null
    return clean
  }

  /**
   * 生成的分组 text 应用栏目中文名映射。
   * 「是不是新分组」与 mergeAddOnly 统一按目录归属判（不再按文字各判一套）：
   *   · 会按目录并进已有分组 → 不改名，合并后沿用已有分组的文案（改了也用不上）；
   *   · 归属不到、且中文名没被别的分组占走 → 改成栏目中文名；
   *   · 中文名已被占用 → 保持目录名，否则改出第二个同名分组，文字兜底会把它并进错误的组。
   * 已有分组的文字仍全量收集：目录判据只看当前层，深层同名时靠它兜住。
   */
  function applyColumnLabels(
    items: SidebarItem[],
    baseDir: string,
    labels: StudioConfig['columns'],
    existing: SidebarItem[]
  ): SidebarItem[] {
    const existingTexts = new Set<string>()
    const collectTexts = (list: SidebarItem[]): void => {
      for (const i of list) {
        if (i.items) {
          existingTexts.add(i.text)
          collectTexts(i.items)
        }
      }
    }
    collectTexts(existing)
    const rename = (list: SidebarItem[], dirPrefix: string): SidebarItem[] =>
      list.map((item) => {
        if (!item.items) return item
        const route = dirPrefix ? `${dirPrefix}/${item.text}` : item.text
        const label = labels?.[route]?.label
        const isKnown = mergesIntoByDir(existing, item)
        const text =
          label && label !== item.text && !isKnown && !existingTexts.has(label)
            ? label
            : item.text
        return { ...item, text, items: rename(item.items, route) }
      })
    return rename(items, baseDir)
  }

  /**
   * 栏目页写入统一入口（发布 / 同步共用）：
   * 先校验所有文件的 baseHash，再一次性备份、写盘；中途失败回滚已写文件。
   * 旧客户端只传 indexBaseHash 时，仅处理目标栏目页（忽略父级聚合页）。
   */
  function applyIndexWrites(
    writes: ColumnIndexPlan['writes'],
    opts: { hashes?: Record<string, string | null>; legacyHash?: string | null }
  ): { ok: true; writes: ColumnIndexWriteSummary[] } | { ok: false; status: number; error: string } {
    let toWrite = writes.filter((w) => w.changed)
    if (opts.hashes === undefined) {
      const legacyHash = opts.legacyHash ?? null
      toWrite = toWrite.filter((w) => w.kind === 'target')
      if (toWrite.length > 0) {
        const w = toWrite[0]
        if (w.hash !== null && !legacyHash) {
          return { ok: false, status: 409, error: '缺少栏目页预览校验信息，请重新预览后发布' }
        }
        if (w.hash !== legacyHash) {
          return { ok: false, status: 409, error: '栏目页已被外部修改，请重新发布' }
        }
      }
    } else {
      for (const w of toWrite) {
        if (!Object.prototype.hasOwnProperty.call(opts.hashes, w.relPath)) {
          return { ok: false, status: 409, error: `缺少栏目页预览校验信息：${w.relPath}，请重新预览` }
        }
        if (w.hash !== opts.hashes[w.relPath]) {
          return { ok: false, status: 409, error: `栏目页已被外部修改：${w.relPath}，请重新预览` }
        }
      }
    }

    if (toWrite.length === 0) return { ok: true, writes: [] }

    const existing: string[] = []
    const created: string[] = []
    for (const w of toWrite) {
      const abs = ctx.files.resolveWritable(w.relPath)
      if (w.before === null) created.push(abs)
      else existing.push(abs)
    }

    let backupId: string | null = null
    try {
      if (existing.length > 0) backupId = ctx.backup.create(existing, undefined, created)
      for (const w of toWrite) {
        const abs = ctx.files.resolveWritable(w.relPath)
        fs.mkdirSync(path.dirname(abs), { recursive: true })
        fs.writeFileSync(abs, w.after, 'utf-8')
      }
      // 可能新建了栏目页（hasIndex 变化），栏目结构缓存必须失效
      ctx.content.invalidateColumnStats()
    } catch (e) {
      if (backupId) ctx.backup.restore(backupId)
      else for (const abs of created) fs.rmSync(abs, { force: true })
      return { ok: false, status: 400, error: `栏目页写入失败：${(e as Error).message}` }
    }

    return { ok: true, writes: toWrite.map((w) => ({
      dir: w.dir,
      relPath: w.relPath,
      kind: w.kind,
      hash: w.hash,
      created: w.created,
      changed: w.changed,
      requiresMarker: w.requiresMarker
    })) }
  }

  function summarizeIndexWrites(
    writes: ColumnIndexPlan['writes'],
    onlyChanged = false
  ): ColumnIndexWriteSummary[] {
    return writes
      .filter((w) => !onlyChanged || w.changed)
      .map((w) => ({
        dir: w.dir,
        relPath: w.relPath,
        kind: w.kind,
        hash: w.hash,
        created: w.created,
        changed: w.changed,
        requiresMarker: w.requiresMarker
      }))
  }

  function summarizeIndexSkips(skips: ColumnIndexPlan['skipped']): ColumnIndexSkipSummary[] {
    return skips.map((s) => ({
      dir: s.dir,
      relPath: s.relPath,
      kind: s.kind,
      reason: s.reason
    }))
  }

  app.post('/api/publish/check', async (req) => {
    const body = (req.body ?? {}) as PublishCheckRequest
    const { relPath } = body
    const clean = (relPath ?? '').replace(/\\/g, '/')
    if (!clean || !MD_EXT_RE.test(clean)) return { applicable: false, reason: '仅支持 Markdown 文档' }
    if (INDEX_MD_RE.test(clean.split('/').pop() ?? '')) {
      return { applicable: false, reason: 'index.md 即栏目页，无需发布' }
    }
    const rawDir = columnDirOf(clean)
    if (!rawDir) return { applicable: false, reason: '根目录文章请手动维护首页链接与侧边栏' }
    const dir = cleanColumnDir(rawDir)
    if (!dir) return { applicable: false, reason: '非法栏目目录' }

    const indexRel = columnIndexRelPath(dir)
    const indexExists = ctx.files.exists(indexRel)
    const indexContent = indexExists ? ctx.files.readFile(indexRel).content : null
    const route = clean.replace(MD_EXT_RE, '')
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    const columns = body.columns ?? disk.config.columns
    const plan = planColumnIndexWrites({
      srcDirAbs: ctx.detect.srcDirAbs,
      dir,
      columns,
      allowAppendWithoutMarker: true
    })
    const ancestors = ancestorColumnDirs(dir).map((ancestor) => {
      const relPath = columnIndexRelPath(ancestor)
      const content = ctx.files.exists(relPath) ? ctx.files.readFile(relPath).content : null
      return {
        dir: ancestor,
        relPath,
        exists: content !== null,
        hasListBlock: content !== null && content.includes(LIST_START) && content.includes(LIST_END),
        autoList: columnAutoList(columns, ancestor),
        inList: listBlockLinks(content).has('/' + route)
      }
    })

    const sidebarConfig = normalizeSidebar(disk.config.themeConfig?.sidebar)
    // 子栏目优先并入已有父级侧边栏（tech/guide → /tech/），避免新建平铺键顶掉分组
    const prefix = resolveSidebarPrefix(sidebarConfig, dir)
    const existing = sidebarConfig[prefix] ?? []
    const generated = buildColumnSidebar(
      prefix,
      dir,
      generateSidebar({
        srcDirAbs: ctx.detect.srcDirAbs,
        scopeDir: dir,
        sortRule: 'filename'
      }),
      columns
    )
    return {
      applicable: true,
      dir,
      indexRel,
      indexExists,
      hasListBlock: indexContent !== null && indexContent.includes(LIST_START) && indexContent.includes(LIST_END),
      inList: listBlockLinks(indexContent).has('/' + route),
      autoList: columnAutoList(columns, dir),
      needsPublish: plan.writes.some((w) => w.changed),
      ancestors,
      articleTitle: extractTitle(ctx.files.absolute(clean)),
      sidebar: { prefix, addedCount: countNewLinks(existing, generated) }
    }
  })

  app.post('/api/publish/preview', async (req, reply) => {
    const body = req.body as PublishPreviewRequest
    const clean = (body?.relPath ?? '').replace(/\\/g, '/')
    if (!clean || !MD_EXT_RE.test(clean)) return reply.code(400).send({ error: '仅支持 Markdown 文档' })
    const rawDir = columnDirOf(clean)
    if (!rawDir) return reply.code(400).send({ error: '根目录文章不支持栏目发布' })
    const dir = cleanColumnDir(rawDir)
    if (!dir) return reply.code(400).send({ error: '非法栏目目录' })

    const indexRel = columnIndexRelPath(dir)
    const indexExists = ctx.files.exists(indexRel)
    const indexBefore = indexExists ? ctx.files.readFile(indexRel).content : null
    const diskCfg = readStudioConfig(ctx.detect.info.vitepressDir).config
    const columns = body.columns ?? diskCfg.columns
    // 发布流自动更新目标栏目页 + 所有受管父栏目聚合页（父栏目保留子栏目分组）
    const plan = planColumnIndexWrites({
      srcDirAbs: ctx.detect.srcDirAbs,
      dir,
      columns,
      allowAppendWithoutMarker: true
    })
    const target = plan.writes.find((w) => w.kind === 'target')
    const indexAfter = target?.after ?? indexBefore ?? ''
    const { articles } = scanColumnIndexData(ctx.detect.srcDirAbs, dir, columns)

    const sidebarConfig = normalizeSidebar(body.sidebar ?? diskCfg.themeConfig?.sidebar)
    const prefix = resolveSidebarPrefix(sidebarConfig, dir)
    const existing = Array.isArray(body.sidebarExisting)
      ? body.sidebarExisting
      : sidebarConfig[prefix] ?? []
    const generated = buildColumnSidebar(
      prefix,
      dir,
      generateSidebar({
        srcDirAbs: ctx.detect.srcDirAbs,
        scopeDir: dir,
        sortRule: 'filename'
      }),
      columns
    )
    const merged = mergeAddOnly(existing, generated, { dateOf: createDateResolver(ctx.detect.srcDirAbs) })
    return {
      dir,
      indexRel,
      indexCreate: indexBefore === null && target !== undefined,
      indexBefore,
      indexAfter,
      indexHash: target?.hash ?? (indexBefore === null ? null : sha1(indexBefore)),
      autoList: columnAutoList(columns, dir),
      requiresMarker: target?.requiresMarker === true,
      indexWrites: summarizeIndexWrites(plan.writes, true),
      skipped: summarizeIndexSkips(plan.skipped),
      articles: articles.map((a) => ({ title: a.title, url: '/' + a.route, dated: a.dated })),
      sidebar: { prefix, mergedItems: merged, addedCount: countNewLinks(existing, generated) }
    }
  })

  app.post('/api/publish/apply', async (req, reply) => {
    const body = req.body as PublishApplyRequest
    const clean = (body?.relPath ?? '').replace(/\\/g, '/')
    if (!clean || !MD_EXT_RE.test(clean)) return reply.code(400).send({ error: '仅支持 Markdown 文档' })
    const rawDir = columnDirOf(clean)
    if (!rawDir) return reply.code(400).send({ error: '根目录文章不支持栏目发布' })
    const dir = cleanColumnDir(rawDir)
    if (!dir) return reply.code(400).send({ error: '非法栏目目录' })

    try {
      const indexRel = columnIndexRelPath(dir)
      const diskCfg = readStudioConfig(ctx.detect.info.vitepressDir).config
      const columns = body.columns ?? diskCfg.columns
      const plan = planColumnIndexWrites({
        srcDirAbs: ctx.detect.srcDirAbs,
        dir,
        columns,
        allowAppendWithoutMarker: true
      })
      const result = applyIndexWrites(plan.writes, {
        hashes: body.indexBaseHashes,
        legacyHash: body.indexBaseHash
      })
      if (!result.ok) return reply.code(result.status).send({ error: result.error })

      const target = plan.writes.find((w) => w.kind === 'target')
      return {
        ok: true,
        indexRel,
        created: target?.created === true && target.changed,
        hash: sha1(ctx.files.exists(indexRel) ? ctx.files.readFile(indexRel).content : ''),
        indexWrites: result.writes,
        skipped: summarizeIndexSkips(plan.skipped)
      }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 栏目同步（外部新增文章后，一次补齐栏目页列表与侧边栏） ----

  app.post('/api/columns/sync/preview', async (req, reply) => {
    const body = req.body as ColumnSyncPreviewRequest
    const dir = cleanColumnDir(body?.dir)
    if (!dir) return reply.code(400).send({ error: '缺少或非法的栏目目录' })

    try {
      const indexRel = columnIndexRelPath(dir)
      const diskCfg = readStudioConfig(ctx.detect.info.vitepressDir).config
      const columns = body.columns ?? diskCfg.columns
      const { groups, articles, descendantArticles } = scanColumnIndexData(
        ctx.detect.srcDirAbs,
        dir,
        columns
      )
      if (groups.length === 0) {
        return reply.code(400).send({ error: '本栏目及子栏目都没有文章，无需同步' })
      }
      const indexBefore = ctx.files.exists(indexRel) ? ctx.files.readFile(indexRel).content : null
      const hasListBlock =
        indexBefore !== null && indexBefore.includes(LIST_START) && indexBefore.includes(LIST_END)
      const autoList = columnAutoList(columns, dir)
      // 同步是「外部新增文章后的补齐」，绝不向手写页面追加：没有标记时要求用户先加标记
      const requiresMarker = autoList && indexBefore !== null && !hasListBlock
      const plan = planColumnIndexWrites({
        srcDirAbs: ctx.detect.srcDirAbs,
        dir,
        columns,
        allowAppendWithoutMarker: false
      })
      const target = plan.writes.find((w) => w.kind === 'target')
      const indexAfter = target?.after ?? indexBefore ?? ''
      // 目标页必须先加标记时 apply 会被拒绝，父级写入也不应展示成「将写入」
      const indexWrites = requiresMarker ? [] : summarizeIndexWrites(plan.writes, true)

      // 优先使用客户端当前侧边栏（可能含未保存修改），否则退回磁盘配置
      const sidebarConfig = normalizeSidebar(body.sidebar ?? diskCfg.themeConfig?.sidebar)
      const prefix = resolveSidebarPrefix(sidebarConfig, dir)
      const existing = sidebarConfig[prefix] ?? []
      const generated = buildColumnSidebar(
        prefix,
        dir,
        generateSidebar({
          srcDirAbs: ctx.detect.srcDirAbs,
          scopeDir: dir,
          sortRule: 'filename'
        }),
        columns
      )
      const merged = mergeAddOnly(existing, generated, { dateOf: createDateResolver(ctx.detect.srcDirAbs) })
      const addedCount = countNewLinks(existing, generated)

      return {
        dir,
        indexRel,
        indexCreate: indexBefore === null && target !== undefined,
        indexBefore,
        indexAfter,
        hasListBlock,
        requiresMarker,
        autoList,
        indexHash: target?.hash ?? (indexBefore === null ? null : sha1(indexBefore)),
        indexWrites,
        skipped: summarizeIndexSkips(plan.skipped),
        articles: articles.map((a) => ({ title: a.title, url: '/' + a.route, dated: a.dated })),
        descendantArticles,
        groups: groups.map((g) => ({
          dir: g.dir,
          label: g.label ?? (g.dir === dir ? '本栏目' : g.dir),
          articles: g.articles.map((a) => ({ title: a.title, url: '/' + a.route, dated: a.dated }))
        })),
        sidebar: { prefix, mergedItems: merged, addedCount },
        unchanged: !requiresMarker && addedCount === 0 && indexWrites.length === 0
      }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/columns/sync/apply', async (req, reply) => {
    const body = req.body as ColumnSyncApplyRequest
    const dir = cleanColumnDir(body?.dir)
    if (!dir) return reply.code(400).send({ error: '缺少或非法的栏目目录' })

    try {
      const indexRel = columnIndexRelPath(dir)
      const diskCfg = readStudioConfig(ctx.detect.info.vitepressDir).config
      const columns = body.columns ?? diskCfg.columns
      const { groups } = scanColumnIndexData(ctx.detect.srcDirAbs, dir, columns)
      if (groups.length === 0) {
        return reply.code(400).send({ error: '本栏目及子栏目都没有文章，无需同步' })
      }
      const exists = ctx.files.exists(indexRel)
      const indexBefore = exists ? ctx.files.readFile(indexRel).content : null
      const autoList = columnAutoList(columns, dir)
      // 已有内容但没有完整标记时绝不追加：父栏目往往已有手写列表，追加会产生重复
      if (autoList && exists && !(indexBefore!.includes(LIST_START) && indexBefore!.includes(LIST_END))) {
        return reply.code(409).send({
          error: '栏目页已有内容但没有完整的 Studio 列表标记；请先在列表中插入开始/结束标记后再同步，避免重复追加'
        })
      }

      const plan = planColumnIndexWrites({
        srcDirAbs: ctx.detect.srcDirAbs,
        dir,
        columns,
        allowAppendWithoutMarker: false
      })
      const result = applyIndexWrites(plan.writes, {
        hashes: body.indexBaseHashes,
        legacyHash: body.indexBaseHash
      })
      if (!result.ok) {
        return reply.code(result.status).send({
          error: result.error.replace('发布', '同步')
        })
      }

      const target = plan.writes.find((w) => w.kind === 'target')
      const changed = result.writes.length > 0
      return {
        ok: true,
        indexRel,
        created: target?.created === true && target.changed,
        changed,
        hash: sha1(ctx.files.exists(indexRel) ? ctx.files.readFile(indexRel).content : ''),
        indexWrites: result.writes,
        skipped: summarizeIndexSkips(plan.skipped)
      }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 失效链接检测 ----
  app.post('/api/links/scan', async () => {
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    return { broken: findBrokenLinks(disk.config, ctx.detect.srcDirAbs) }
  })

  // ---- 项目依赖可视化安装（站点缺 node_modules/vitepress 时） ----
  // 只做 install，不修改 package.json；服务端模式仅管理员可用（shared/auth.ts 规则）
  app.get('/api/project/deps/status', async () => projectDeps.status())
  app.post('/api/project/deps/install', async () => projectDeps.install())

  // ---- 开发服务器调度 ----
  app.post('/api/preview/start', async () => ctx.preview.start())
  app.post('/api/preview/stop', async () => {
    await ctx.preview.stop()
    return ctx.preview.status()
  })
  app.get('/api/preview/status', async () => ctx.preview.status())

  // ---- 生产构建 ----
  // 手动构建与后台验证共用一个 BuildScheduler：如果当前有未验证的保存，
  // 这次手动构建会顺带完成验证，避免同时跑两份 vitepress build。
  app.post('/api/build/start', async () => ctx.verify.startManual())
  app.get('/api/build/status', async () => ctx.build.status())

  // ---- 后台验证状态（保存不再阻塞，前端靠这里 + SSE 恢复结果） ----
  app.get('/api/verify/status', async () => ctx.verify.status())
  app.post('/api/verify/retry', async () => ctx.verify.retry())

  /**
   * 打包产物并作为**附件下载**（构建进度 / 部署配置两处「下载 zip」共用）。
   * 服务端仍落一份到项目根：Studio 跑在本机，FTP 工具上传的就是这个文件，
   * 路径用 x-zip-path 回传（encodeURIComponent 后是 ASCII，头值安全）。
   */
  app.post('/api/build/zip', async (_req, reply) => {
    const st = ctx.build.status()
    if (st.running) return reply.code(400).send({ error: '构建进行中，请稍候' })
    const dist = ctx.build.distDir()
    if (!fs.existsSync(dist)) return reply.code(400).send({ error: '尚未构建，请先执行构建' })
    const zipPath = path.join(ctx.detect.info.root, `${path.basename(ctx.detect.info.root)}-dist.zip`)
    try {
      const result = await zipDirectory(dist, zipPath)
      return reply
        .header('content-type', 'application/zip')
        .header('content-length', String(result.zipBytes))
        .header('content-disposition', attachmentDisposition(path.basename(zipPath)))
        .header('x-zip-path', encodeURIComponent(zipPath))
        .header('x-zip-files', String(result.files))
        .header('x-zip-bytes', String(result.zipBytes))
        // 流式回传：不再把整包读进内存（站点大时峰值内存翻倍）
        .send(fs.createReadStream(zipPath))
    } catch (e) {
      return reply.code(500).send({ error: `打包失败: ${(e as Error).message}` })
    }
  })

  // ---- 项目诊断 ----
  app.post('/api/diagnostics/scan', async () => {
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    return diagnoseProject(ctx.detect.srcDirAbs, disk.config)
  })

  app.post('/api/diagnostics/fix', async (req, reply) => {
    const { items } = (req.body ?? {}) as { items?: DiagnosticItem[] }
    if (!Array.isArray(items)) return reply.code(400).send({ error: '缺少诊断项列表' })
    return fixDiagnostics(ctx.detect.srcDirAbs, items, (absList) => ctx.backup.create(absList))
  })

  // ---- 配置导出 / 导入 ----
  // （配置导入导出已移除：studio.config.json 本身即唯一配置源，可直接手工复制备份）

  const deployPreview = (platform: DeployPlatform | undefined, reply: FastifyReply): unknown => {
    if (!['github-pages', 'vercel', 'netlify'].includes(platform ?? '')) {
      return reply.code(400).send({ error: '未知部署平台' })
    }
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    return buildDeployConfig(ctx.detect.info.root, ctx.detect.info.srcDir, disk.config.base ?? '/', platform!)
  }
  // POST 为写入型语义的既有入口；GET 版本便于预览/调试时直接在浏览器打开
  app.post('/api/deploy/preview', async (req, reply) => deployPreview((req.body as { platform?: DeployPlatform })?.platform, reply))
  app.get('/api/deploy/preview', async (req, reply) => {
    const q = (req.query ?? {}) as { platform?: string }
    return deployPreview(q.platform as DeployPlatform, reply)
  })

  app.post('/api/deploy/apply', async (req, reply) => {
    const { platform } = (req.body ?? {}) as { platform?: DeployPlatform }
    if (!['github-pages', 'vercel', 'netlify'].includes(platform ?? '')) {
      return reply.code(400).send({ error: '未知部署平台' })
    }
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    const target = buildDeployConfig(ctx.detect.info.root, ctx.detect.info.srcDir, disk.config.base ?? '/', platform!)
    const written = applyDeployConfig(ctx.detect.info.root, ctx.backup, target)
    return { ok: true, written }
  })

  // ---- SSE 事件推送 ----
  app.get('/api/events', (_req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      // Nginx 反代默认会缓冲 SSE；显式关闭（Caddy 侧另有 flush_interval -1）
      'X-Accel-Buffering': 'no'
    })
    reply.raw.write(': connected\n\n')
    ctx.sync.addClient(reply)
    // 保持连接打开，不结束响应
    return reply
  })

  // 退出时清理子进程、监听与数据库
  app.addHook('onClose', async () => {
    if (cleanupTimer) clearInterval(cleanupTimer)
    ctx.verify.dispose()
    await Promise.all([ctx.preview.stop(), ctx.build.stop()])
    await ctx.sync.stop()
    db?.close()
  })

  return app
}

export async function startServer(opts: ServerOptions): Promise<{ app: FastifyInstance; url: string }> {
  const app = await createServer(opts)
  await app.listen({ port: opts.port, host: opts.host })
  const url = opts.publicUrl?.replace(/\/+$/, '') || `http://127.0.0.1:${opts.port}`
  return { app, url }
}

/** 基本结构校验：顶层仅允许已知字段 */
/**
 * 读取随包分发的 vditor 版本，拼出可选渲染器（mermaid / katex）的 CDN 回退地址。
 * copy-vditor.mjs 拷贝资源时写入 vditor/VERSION，版本号与打包时的 devDependencies 一致。
 */
function readVditorCdnBase(clientRoot: string): string | null {
  try {
    const v = fs.readFileSync(path.join(clientRoot, 'vditor', 'VERSION'), 'utf-8').trim()
    return /^[\w.-]+$/.test(v) ? `https://unpkg.com/vditor@${v}` : null
  } catch {
    return null
  }
}

function isValidConfig(c: unknown): c is StudioConfig {
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return false
  const allowed = STUDIO_CONFIG_KEYS
  const obj = c as Record<string, unknown>
  if (!Object.keys(obj).every((k) => allowed.includes(k))) return false

  if (obj.titleTemplate !== undefined && typeof obj.titleTemplate !== 'string' && obj.titleTemplate !== false) return false
  if (obj.siteUrl !== undefined && typeof obj.siteUrl !== 'string') return false
  if (obj.cleanUrls !== undefined && typeof obj.cleanUrls !== 'boolean') return false
  if (obj.lastUpdated !== undefined && typeof obj.lastUpdated !== 'boolean') return false

  if (obj.appearance !== undefined) {
    const v = obj.appearance
    const valid = typeof v === 'boolean' || v === 'dark' || v === 'force-dark' || v === 'force-auto'
    if (!valid) return false
  }

  if (obj.ignoreDeadLinks !== undefined) {
    const v = obj.ignoreDeadLinks
    const valid = typeof v === 'boolean' || v === 'localhostLinks' ||
      (Array.isArray(v) && v.every((x) => typeof x === 'string'))
    if (!valid) return false
  }

  if (obj.head !== undefined) {
    if (!Array.isArray(obj.head)) return false
    for (const entry of obj.head) {
      if (!Array.isArray(entry) || entry.length < 2 || entry.length > 3) return false
      if (typeof entry[0] !== 'string') return false
      if (typeof entry[1] !== 'object' || entry[1] === null || Array.isArray(entry[1])) return false
      if (entry.length === 3 && typeof entry[2] !== 'string') return false
    }
  }

  // columns 形态校验：Record<string, { label?: string; autoList?: boolean }>
  if (obj.columns !== undefined) {
    if (typeof obj.columns !== 'object' || obj.columns === null || Array.isArray(obj.columns)) return false
    for (const v of Object.values(obj.columns as Record<string, unknown>)) {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
      const entry = v as { label?: unknown; autoList?: unknown }
      if (entry.label !== undefined && typeof entry.label !== 'string') return false
      if (entry.autoList !== undefined && typeof entry.autoList !== 'boolean') return false
    }
  }

  // features 形态校验（页面内容扩展 + 构建增强，见 studioConfig.ts）
  if (obj.features !== undefined && !isValidFeatures(obj.features)) return false

  // theme 形态校验（独立函数，见 studioConfig.ts）
  if (obj.theme !== undefined && !isValidTheme(obj.theme)) return false
  return true
}
