import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify'
import fastifyStatic from '@fastify/static'
import type {
  ConfigApplyRequest,
  ConfigPreviewRequest,
  ManagedEnableRequest,
  SetupOptions,
  StudioAttachMode,
  StudioConfig,
  FileCreateRequest,
  FileRenameRequest,
  MarkdownSaveRequest,
  PostCreateRequest,
  UploadRequest,
  ImageDeleteRequest,
  SidebarGenerateRequest,
  PublishPreviewRequest,
  PublishApplyRequest,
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
import { deepDiff } from './diff.js'
import {
  ADOPTABLE_KEYS,
  adoptableShadowed,
  isJsonSafe,
  loadConfigValues,
  stripShadowedKeys
} from './adopt.js'
import {
  readStudioConfig,
  writeStudioConfig,
  studioConfigPath,
  hashOf,
  STUDIO_CONFIG_KEYS
} from './studioConfig.js'
import { previewConfigDiff } from './studioConfig.js'
import { buildInjectedContent, manualGuide, stripInjectedContent } from './inject.js'
import {
  buildWrapperContent,
  configDirUsable,
  disableManaged,
  enableManaged,
  findWrapper,
  wrapperAbsPath,
  wrapperExtFor
} from './managed.js'
import { SetupRunner } from './setup.js'
import { scanPages, extractTitle } from './pages.js'
import { FileManager, sha1 } from './files.js'
import {
  columnIndexRelPath,
  scanColumnArticles,
  buildIndexContent,
  listBlockLinks,
  hashIndexContent
} from './column.js'
import { ContentManager, saveUploadedImage, type MarkdownWriteRequest } from './content.js'
import { deleteImage, listImages, lookupImage } from './images.js'
import { scanColumns, buildColumnIndexContent } from './columns.js'
import { generateSidebar, mergeAddOnly, normalizeSidebar } from './autosidebar.js'
import { findBrokenLinks } from './links.js'
import { PreviewScheduler } from './preview.js'
import { SyncWatcher } from './sync.js'
import { BuildScheduler } from './build.js'
import { zipDirectory } from './zip.js'
import { diagnoseProject, fixDiagnostics, type DiagnosticItem } from './diagnostics.js'
import { buildDeployConfig, applyDeployConfig, type DeployPlatform } from './deploy.js'

export interface ServerOptions {
  root: string
  host: string
  port: number
}

export interface ServerContext {
  detect: DetectResult
  backup: BackupManager
  injectedContent: string | null
  files: FileManager
  content: ContentManager
  preview: PreviewScheduler
  sync: SyncWatcher
  build: BuildScheduler
}

// ---------- 安全边界 ----------

const LOCAL_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/
const LOCAL_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/

function registerSecurityHooks(app: FastifyInstance): void {
  // Host 校验：防御 DNS rebinding（绑定地址之外的第一道补充）
  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    const host = (req.headers.host ?? '').toLowerCase().trim()
    if (!LOCAL_HOST_RE.test(host)) {
      return sendForbidden(reply, `非法 Host: ${host}`)
    }
    const origin = req.headers.origin
    // Origin 校验仅为 best-effort hardening，非浏览器客户端无 Origin 会被放行，
    // 首要边界始终是服务只绑定 127.0.0.1
    if (origin && !LOCAL_ORIGIN_RE.test(origin)) {
      return sendForbidden(reply, `非法 Origin: ${origin}`)
    }
  })
}

function sendForbidden(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(403).send({ error: message })
}

// ---------- 服务 ----------

export async function createServer(opts: ServerOptions): Promise<FastifyInstance> {
  // 图片上传走 base64 JSON，适度放宽请求体上限；服务仅监听本机。
  const app = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024 })

  registerSecurityHooks(app)
  app.setErrorHandler((error, _req, reply) => {
    const err = error as Error & { statusCode?: number }
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500
    return reply.code(status).send({ error: err.message || '服务器内部错误' })
  })

  const sync = new SyncWatcher()
  const setup = new SetupRunner(opts.root)

  function buildContext(detect: DetectResult): ServerContext {
    const files = new FileManager(detect.srcDirAbs)
    return {
      detect,
      backup: new BackupManager(detect.info.vitepressDir, detect.info.root),
      injectedContent: null,
      files,
      content: new ContentManager(files),
      preview: new PreviewScheduler(opts.root, detect.info.srcDir),
      sync,
      build: new BuildScheduler(opts.root, detect.info.srcDir)
    }
  }

  // 未识别到项目时也构建 ctx（管理器闲置不用），由 preHandler 拦截业务路由，
  // 初始化向导完成后 recheck 原地重建。
  let ctx: ServerContext = buildContext(detectProject(opts.root))

  function startSync(): void {
    ctx.sync.start(ctx.detect.srcDirAbs, ctx.detect.info.vitepressDir, [
      studioConfigPath(ctx.detect.info.vitepressDir)
    ], (filePath, event) => ctx.content.markPostPathChanged(filePath, event))
  }
  if (ctx.detect.info.isVitePressProject) startSync()

  // 初始化向导完成前，除项目/向导/事件端点外一律拒绝
  app.addHook('preHandler', async (req, reply) => {
    const url = req.url.split('?')[0]
    if (!url.startsWith('/api/')) return
    if (url === '/api/project' || url === '/api/events' || url.startsWith('/api/setup/')) return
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

  // ---- 项目信息 ----
  app.get('/api/project', async () => {
    // 实时重扫：injected / managed / shadowedKeys 可能因外部编辑而变化
    const fresh = detectProject(opts.root)
    const info = fresh.info
    info.pageCount = scanPages(fresh.srcDirAbs).reduce(
      (n, node) => n + countFiles(node),
      0
    )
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
    await Promise.all([ctx.preview.stop(), ctx.build.stop()])
    await ctx.sync.stop()
    ctx = buildContext(fresh)
    startSync()
    return { ok: true, info: fresh.info }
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
  app.post('/api/config/preview', async (req, reply) => {
    const body = req.body as ConfigPreviewRequest
    if (!isValidConfig(body?.config)) return reply.code(400).send({ error: '无效的配置结构' })
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    const conflict = Boolean(body.baseHash && body.baseHash !== disk.hash)
    const diff = previewConfigDiff(ctx.detect.info.vitepressDir, body.config)
    const files: string[] = []
    if (diff.length > 0 || !disk.exists) files.push(studioConfigPath(ctx.detect.info.vitepressDir))
    return { diff, files, conflict }
  })

  // ---- 配置写入（含备份；可选同步注入 config.mts） ----
  app.post('/api/config/apply', async (req, reply) => {
    const body = req.body as ConfigApplyRequest
    if (!isValidConfig(body?.config)) return reply.code(400).send({ error: '无效的配置结构' })

    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    if (body.baseHash && body.baseHash !== disk.hash && !body.force) {
      return reply.code(409).send({ error: '配置已被外部修改（IDE 或其他进程），请刷新对比后重试', conflict: true })
    }

    const filesToBackup: string[] = []
    if (disk.exists) filesToBackup.push(studioConfigPath(ctx.detect.info.vitepressDir))
    // 托管模式下包装文件已遮蔽配置，无需也不应再注入 config.mts
    const injecting = Boolean(body.inject && body.injectedContent && ctx.detect.configAbsPath) && currentMode() !== 'managed'
    if (injecting && ctx.detect.configAbsPath) filesToBackup.push(ctx.detect.configAbsPath)

    if (injecting && body.injectedContent && !body.injectedContent.includes('studio.config.json')) {
      // 基本校验：注入内容必须包含合并入口，避免误写
      return reply.code(400).send({ error: '注入内容缺少 studio.config.json 合并入口，已中止' })
    }

    const backupId = ctx.backup.create(filesToBackup)

    if (injecting && ctx.detect.configAbsPath && body.injectedContent) {
      fs.writeFileSync(ctx.detect.configAbsPath, body.injectedContent, 'utf-8')
    }

    writeStudioConfig(ctx.detect.info.vitepressDir, body.config)
    return {
      ok: true,
      backupId,
      injected: ctx.detect.configAbsPath ? checkInjected(ctx.detect.configAbsPath) : false,
      mode: currentMode()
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
      const proposed: StudioConfig = { ...disk.config }
      const adopted: string[] = []
      const record = proposed as unknown as Record<string, unknown>
      for (const k of stripped.removed) {
        // Studio 侧已有现成值则保留 Studio 的，只用用户值补空缺
        if (record[k] === undefined) {
          record[k] = values[k]
          adopted.push(k)
        }
      }
      if (!isValidConfig(proposed)) {
        return reply.code(400).send({ error: '接管后的配置结构校验未通过，请手动处理' })
      }

      // 这些键接管后以 Studio 现有值生效；若与站点当前生效值不同，站点表现会随之变化——
      // studio.config.json 的 diff 里看不到（它本来就没变），必须单独提示
      const valueChanges: Array<{ key: string; live: unknown; studio: unknown }> = []
      for (const k of stripped.removed) {
        if (deepDiff(record[k], values[k]).length > 0) {
          valueChanges.push({ key: k, live: values[k], studio: record[k] })
        }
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

    fs.writeFileSync(configAbs, body.after, 'utf-8')
    const hash = writeStudioConfig(vpDir, body.proposed)
    ctx.detect = detectProject(opts.root)

    return {
      ok: true,
      backupId,
      hash,
      injected: checkInjected(configAbs),
      mode: currentMode(),
      shadowedKeys: ctx.detect.info.shadowedKeys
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
    return { pages: scanPages(ctx.detect.srcDirAbs), srcDir: ctx.detect.info.srcDir }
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
    return { columns: scanColumns(ctx.detect.srcDirAbs, disk.config) }
  })

  app.post('/api/columns/create', async (req, reply) => {
    const body = (req.body ?? {}) as ColumnCreateRequest
    try {
      const label = (body.label ?? '').trim()
      if (!label) return reply.code(400).send({ error: '缺少栏目名' })
      const slug = (body.slug ?? '').trim().toLowerCase()
      if (!slug) return reply.code(400).send({ error: '缺少目录名' })
      if (!/^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?$/.test(slug)) {
        return reply.code(400).send({ error: '目录名只能使用小写字母、数字和连字符，且不能以连字符开头或结尾' })
      }
      const dir = slug
      const indexRel = columnIndexRelPath(dir)
      if (ctx.files.exists(dir)) return reply.code(400).send({ error: `目录已存在: ${dir}` })
      if (ctx.files.exists(indexRel)) return reply.code(400).send({ error: `栏目页已存在: ${indexRel}` })
      ctx.files.create(dir, 'dir')
      fs.writeFileSync(ctx.files.resolveWritable(indexRel), buildColumnIndexContent(label), 'utf-8')
      return { dir, indexRel }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  app.post('/api/columns/delete', async (req, reply) => {
    const body = (req.body ?? {}) as ColumnDeleteRequest
    try {
      const dir = (body.dir ?? '').trim().replace(/^\/+|\/+$/g, '')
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
    try {
      if (!body?.filename || !body?.data) return reply.code(400).send({ error: '参数不完整' })
      const saved = saveUploadedImage(ctx.detect.srcDirAbs, body.filename, body.data, body.category)
      return { url: saved.url, category: saved.category }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 图片管理（画廊） ----
  app.get('/api/images', async () => ({ images: listImages(ctx.detect.srcDirAbs) }))

  // 图片原始内容（仅供本工具画廊缩略图使用），路径强制限制在 public/ 内
  app.get('/api/images/raw', async (req, reply) => {
    const p = (req.query as { path?: string }).path
    if (!p) return reply.code(400).send({ error: '缺少 path 参数' })
    const hit = lookupImage(ctx.detect.srcDirAbs, p)
    if (!hit) return reply.code(404).send({ error: '图片不存在' })
    if (hit.mime === 'image/svg+xml') reply.header('Content-Security-Policy', "script-src 'none'; object-src 'none'")
    return reply.type(hit.mime).send(fs.createReadStream(hit.abs))
  })

  // 图片直链（对齐 VitePress：public/ 挂在站点根）。
  // 上传的图片保存在 <srcDir>/public/images/...，markdown 写 /images/xxx；
  // Studio 自己的服务也要能出这些文件，否则编辑器右侧预览 <img src="/images/xxx"> 会 404。
  app.get('/images/*', async (req, reply) => {
    const rest = (req.params as { '*': string })['*'] ?? ''
    const hit = lookupImage(ctx.detect.srcDirAbs, `public/images/${rest}`)
    if (!hit) return reply.code(404).send({ error: '图片不存在' })
    if (hit.mime === 'image/svg+xml') reply.header('Content-Security-Policy', "script-src 'none'; object-src 'none'")
    return reply.type(hit.mime).send(fs.createReadStream(hit.abs))
  })

  // 删除图片：删除前先备份，可在「备份管理」回滚
  app.post('/api/images/delete', async (req, reply) => {
    const body = req.body as ImageDeleteRequest
    if (!body?.path) return reply.code(400).send({ error: '缺少 path 参数' })
    try {
      deleteImage(ctx.detect.srcDirAbs, body.path, (abs) => ctx.backup.create([abs]))
      return { ok: true }
    } catch (e) {
      const msg = (e as Error).message
      return reply.code(msg.includes('路径非法') ? 400 : 404).send({ error: msg })
    }
  })

  // ---- 侧边栏自动生成（只增不删） ----
  app.post('/api/sidebar/generate', async (req, reply) => {
    const body = req.body as SidebarGenerateRequest
    try {
      if (!body?.prefix) return reply.code(400).send({ error: '缺少路由前缀' })
      const generated = generateSidebar({
        srcDirAbs: ctx.detect.srcDirAbs,
        scopeDir: body.scopeDir ?? '',
        sortRule: body.sortRule ?? 'filename'
      })

      // 读取磁盘上的最新配置计算合并（只增不删）
      const disk = readStudioConfig(ctx.detect.info.vitepressDir)
      const sidebar = normalizeSidebar(disk.config.themeConfig?.sidebar)
      const existing = sidebar[body.prefix] ?? []
      const merged = mergeAddOnly(existing, applyColumnLabels(generated, body.scopeDir ?? '', disk.config.columns, existing))

      // 统计新增数量（按链接去重计数）
      const existingLinks = new Set<string>()
      const collect = (items: typeof existing): void => {
        for (const i of items) {
          if (i.link) existingLinks.add(i.link)
          if (i.items) collect(i.items)
        }
      }
      collect(existing)
      let addedCount = 0
      const countNew = (items: typeof generated): void => {
        for (const i of items) {
          if (!i.items && i.link && !existingLinks.has(i.link)) addedCount++
          if (i.items) countNew(i.items)
        }
      }
      countNew(generated)

      return { addedCount, mergedItems: merged }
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

  /** 统计 generated 中尚未存在于 existing 的链接数 */
  function countAddedLinks(existing: SidebarItem[], generated: SidebarItem[]): number {
    const known = new Set<string>()
    const collect = (items: SidebarItem[]): void => {
      for (const i of items) {
        if (i.link) known.add(i.link)
        if (i.items) collect(i.items)
      }
    }
    collect(existing)
    let n = 0
    const walk = (items: SidebarItem[]): void => {
      for (const i of items) {
        if (!i.items && i.link && !known.has(i.link)) n++
        if (i.items) walk(i.items)
      }
    }
    walk(generated)
    return n
  }

  /**
   * 生成的分组 text 应用栏目中文名映射。
   * 仅对「新」分组生效：现有分组若已用目录名（或已是中文），保持原样不动（只增不删）。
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
        const text =
          label && label !== item.text && !existingTexts.has(item.text) && !existingTexts.has(label)
            ? label
            : item.text
        return { ...item, text, items: rename(item.items, route) }
      })
    return rename(items, baseDir)
  }

  app.post('/api/publish/check', async (req) => {
    const { relPath } = (req.body ?? {}) as { relPath?: string }
    const clean = (relPath ?? '').replace(/\\/g, '/')
    if (!clean || !MD_EXT_RE.test(clean)) return { applicable: false, reason: '仅支持 Markdown 文档' }
    if (INDEX_MD_RE.test(clean.split('/').pop() ?? '')) {
      return { applicable: false, reason: 'index.md 即栏目页，无需发布' }
    }
    const dir = columnDirOf(clean)
    if (!dir) return { applicable: false, reason: '根目录文章请手动维护首页链接与侧边栏' }

    const indexRel = columnIndexRelPath(dir)
    const indexExists = ctx.files.exists(indexRel)
    const indexContent = indexExists ? ctx.files.readFile(indexRel).content : null
    const route = clean.replace(MD_EXT_RE, '')
    const prefix = `/${dir}/`
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    const existing = normalizeSidebar(disk.config.themeConfig?.sidebar)[prefix] ?? []
    const generated = generateSidebar({
      srcDirAbs: ctx.detect.srcDirAbs,
      scopeDir: dir,
      sortRule: 'filename'
    })
    return {
      applicable: true,
      dir,
      indexRel,
      indexExists,
      hasListBlock: indexContent !== null && indexContent.includes('studio:article-list:start'),
      inList: listBlockLinks(indexContent).has('/' + route),
      articleTitle: extractTitle(ctx.files.absolute(clean)),
      sidebar: { prefix, addedCount: countAddedLinks(existing, generated) }
    }
  })

  app.post('/api/publish/preview', async (req, reply) => {
    const body = req.body as PublishPreviewRequest
    const clean = (body?.relPath ?? '').replace(/\\/g, '/')
    if (!clean || !MD_EXT_RE.test(clean)) return reply.code(400).send({ error: '仅支持 Markdown 文档' })
    const dir = columnDirOf(clean)
    if (!dir) return reply.code(400).send({ error: '根目录文章不支持栏目发布' })

    const indexRel = columnIndexRelPath(dir)
    const indexExists = ctx.files.exists(indexRel)
    const indexBefore = indexExists ? ctx.files.readFile(indexRel).content : null
    const articles = scanColumnArticles(ctx.detect.srcDirAbs, dir)
    const indexAfter = buildIndexContent(indexBefore, dir, articles)

    const prefix = `/${dir}/`
    const existing = Array.isArray(body.sidebarExisting)
      ? body.sidebarExisting
      : normalizeSidebar(readStudioConfig(ctx.detect.info.vitepressDir).config.themeConfig?.sidebar)[prefix] ?? []
    const generated = generateSidebar({
      srcDirAbs: ctx.detect.srcDirAbs,
      scopeDir: dir,
      sortRule: 'filename'
    })
    const merged = mergeAddOnly(existing, generated)
    return {
      dir,
      indexRel,
      indexCreate: !indexExists,
      indexBefore,
      indexAfter,
      indexHash: hashIndexContent(indexBefore),
      articles: articles.map((a) => ({ title: a.title, url: '/' + a.route, dated: a.dated })),
      sidebar: { prefix, mergedItems: merged, addedCount: countAddedLinks(existing, generated) }
    }
  })

  app.post('/api/publish/apply', async (req, reply) => {
    const body = req.body as PublishApplyRequest
    const clean = (body?.relPath ?? '').replace(/\\/g, '/')
    if (!clean || !MD_EXT_RE.test(clean)) return reply.code(400).send({ error: '仅支持 Markdown 文档' })
    const dir = columnDirOf(clean)
    if (!dir) return reply.code(400).send({ error: '根目录文章不支持栏目发布' })

    try {
      const indexRel = columnIndexRelPath(dir)
      const exists = ctx.files.exists(indexRel)
      const articles = scanColumnArticles(ctx.detect.srcDirAbs, dir)
      const indexBefore = exists ? ctx.files.readFile(indexRel).content : null
      // 乐观锁：已存在的栏目页必须经过预览并携带基准 hash；预览后被外部修改则中止
      if (exists && !body.indexBaseHash) {
        return reply.code(409).send({ error: '缺少栏目页预览校验信息，请重新预览后发布' })
      }
      if (exists && sha1(indexBefore!) !== body.indexBaseHash) {
        return reply.code(409).send({ error: '栏目页已被外部修改，请重新发布' })
      }
      const next = buildIndexContent(indexBefore, dir, articles)
      const abs = ctx.files.resolveWritable(indexRel)
      if (exists) ctx.backup.create([abs])
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, next, 'utf-8')
      return { ok: true, indexRel, created: !exists, hash: sha1(next) }
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message })
    }
  })

  // ---- 失效链接检测 ----
  app.post('/api/links/scan', async () => {
    const disk = readStudioConfig(ctx.detect.info.vitepressDir)
    return { broken: findBrokenLinks(disk.config, ctx.detect.srcDirAbs) }
  })

  // ---- 开发服务器调度 ----
  app.post('/api/preview/start', async () => ctx.preview.start())
  app.post('/api/preview/stop', async () => {
    await ctx.preview.stop()
    return ctx.preview.status()
  })
  app.get('/api/preview/status', async () => ctx.preview.status())

  // ---- 生产构建 ----
  app.post('/api/build/start', async () => ctx.build.start())
  app.get('/api/build/status', async () => ctx.build.status())

  app.post('/api/build/zip', async (_req, reply) => {
    const st = ctx.build.status()
    if (st.running) return reply.code(400).send({ error: '构建进行中，请稍候' })
    const dist = ctx.build.distDir()
    if (!fs.existsSync(dist)) return reply.code(400).send({ error: '尚未构建，请先执行构建' })
    const zipPath = path.join(ctx.detect.info.root, `${path.basename(ctx.detect.info.root)}-dist.zip`)
    try {
      const result = zipDirectory(dist, zipPath)
      return { ok: true, zipPath, files: result.files, bytes: result.bytes }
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
    return fixDiagnostics(ctx.detect.srcDirAbs, items, (abs) => ctx.backup.create([abs]))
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
      Connection: 'keep-alive'
    })
    reply.raw.write(': connected\n\n')
    ctx.sync.addClient(reply)
    // 保持连接打开，不结束响应
    return reply
  })

  // 退出时清理子进程与监听
  app.addHook('onClose', async () => {
    await Promise.all([ctx.preview.stop(), ctx.build.stop()])
    await ctx.sync.stop()
  })

  return app
}

export async function startServer(opts: ServerOptions): Promise<{ app: FastifyInstance; url: string }> {
  const app = await createServer(opts)
  await app.listen({ port: opts.port, host: opts.host })
  const url = `http://127.0.0.1:${opts.port}`
  return { app, url }
}

function countFiles(node: { type: string; children?: Array<{ type: string; children?: unknown[] }> }): number {
  if (node.type === 'file') return 1
  return (node.children ?? []).reduce((n: number, c) => n + countFiles(c as never), 0)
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

  // columns 形态校验：Record<string, { label: string }>
  if (obj.columns !== undefined) {
    if (typeof obj.columns !== 'object' || obj.columns === null || Array.isArray(obj.columns)) return false
    for (const v of Object.values(obj.columns as Record<string, unknown>)) {
      if (typeof v !== 'object' || v === null || typeof (v as { label?: unknown }).label !== 'string') return false
    }
  }
  return true
}
