/**
 * 迁移向导：把「别人已经跑起来的 VitePress 项目」的核心数据吸收进 Studio 格式（混合接管）。
 *
 * 与「遮蔽键接管」（adopt.ts）的区别：接管只处理源码里的字面量键；迁移向导先用目标项目
 * 自带的 esbuild 把 config 打包求值出完整快照（动态侧栏、模板字符串都已算好），再分三栏报告：
 *   ✅ 可接管 —— Studio 管理、值可 JSON 序列化、且能从源码静态剥离的键（勾选式）
 *   ⚠️ 需确认 —— 值由运行时计算生成（dynamic=true）：接管后冻结为静态快照，动态更新会失效
 *   ❌ 不接管 —— 构建钩子 / Studio 暂不管理的键：原样留在 config.mts，托管合并后继续生效
 *
 * apply = 写 studio.config.json（用户线上值覆盖 Studio 空位）+ 剥离 config 已接管键
 *        + 栏目播种 +（可选）启用托管模式。全部走备份 + diff 预览确认，可回滚。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import type {
  MigrateAttachMode,
  MigrateFeaturesHint,
  MigrateKeepItem,
  MigrateKeyItem,
  MigrateManualItem,
  MigratePreviewResponse,
  NavLink,
  SidebarItem,
  StudioConfig
} from '../shared/types.js'
import {
  ADOPTABLE_KEYS,
  inspectTopLevelKeys,
  isJsonSafe,
  loadConfigValues,
  stripShadowedKeys
} from './adopt.js'
import { buildInjectedContent } from './inject.js'
import { groupDirKey, normRoute } from './autosidebar.js'
import { hashOf, previewConfigDiff, readStudioConfig } from './studioConfig.js'
import { buildWrapperContent } from './managed.js'

/** 求值快照结果：config 为顶层键 → 求值后的值 */
export interface ConfigSnapshot {
  ok: boolean
  method: 'esbuild' | 'import' | null
  reason?: string
  config: Record<string, unknown> | null
}

interface EsbuildLike {
  build: (options: Record<string, unknown>) => Promise<void>
}

/**
 * 用目标项目自己的 esbuild 把配置文件打包成临时 .mjs 后 import，得到求值后的完整快照。
 * 产物必须落在配置文件同目录：config 里的 `import.meta.url` 相对路径（读数据文件等）才不会错位。
 * esbuild 缺失或打包失败时回退 Node 原生加载（只能拿到托管键，Node ≥ 22.18 可加载 .mts）。
 */
export async function snapshotUserConfig(root: string, configAbs: string): Promise<ConfigSnapshot> {
  const ext = path.extname(configAbs).toLowerCase()
  if (ext === '.json') {
    try {
      const parsed = JSON.parse(fs.readFileSync(configAbs, 'utf-8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, method: 'import', config: parsed as Record<string, unknown> }
      }
      return { ok: false, method: null, reason: 'JSON 配置不是对象，无法接管', config: null }
    } catch (e) {
      return { ok: false, method: null, reason: `读取 JSON 配置失败: ${(e as Error).message}`, config: null }
    }
  }

  let esbuild: EsbuildLike | null = null
  try {
    const req = createRequire(path.join(root, 'package.json'))
    esbuild = (await import(pathToFileURL(req.resolve('esbuild')).href)) as unknown as EsbuildLike
  } catch {
    esbuild = null
  }

  if (esbuild) {
    const dir = path.dirname(configAbs)
    const tmp = path.join(dir, `.studio-snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mjs`)
    try {
      await esbuild.build({
        entryPoints: [configAbs],
        outfile: tmp,
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'node18',
        // vitepress 由运行时提供（defineConfig 是恒等函数），打进包反而拖慢且易出错
        external: ['vitepress'],
        logLevel: 'silent'
      })
      const mod = (await import(`${pathToFileURL(tmp).href}?snap=${Date.now()}`)) as { default?: unknown }
      let cfg = mod.default
      if (typeof cfg === 'function') {
        cfg = await (cfg as (ctx: Record<string, unknown>) => unknown)({ command: 'build', mode: 'production' })
      }
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
        return { ok: false, method: 'esbuild', reason: '配置没有导出对象，无法求值快照', config: null }
      }
      return { ok: true, method: 'esbuild', config: cfg as Record<string, unknown> }
    } catch {
      // 打包 / 执行失败：落到 Node 原生加载兜底
    } finally {
      try {
        if (fs.existsSync(tmp)) fs.rmSync(tmp)
      } catch { /* 临时文件清理失败不影响结果 */ }
    }
  }

  try {
    const values = await loadConfigValues(configAbs, ADOPTABLE_KEYS)
    return { ok: true, method: 'import', config: values }
  } catch (e) {
    return {
      ok: false,
      method: null,
      reason: `配置文件求值失败：${(e as Error).message}。可改用顶部警告条的「遮蔽键接管」（仅处理字面量键）或手动迁移。`,
      config: null
    }
  }
}

/** 保留在 config.mts 的常见构建钩子键（值可能不是 function 类型但语义仍是钩子/高级配置） */
const HOOK_KEYS = new Set(['transformPageData', 'transformHead', 'transformHtml', 'buildEnd', 'extends'])

function valueSummary(v: unknown): string {
  try {
    const s = JSON.stringify(v, (_, x) => (typeof x === 'function' ? '__FN__' : x)) ?? String(v)
    return s.length > 100 ? s.slice(0, 100) + '…' : s
  } catch {
    return typeof v
  }
}

/**
 * 从接管后的侧边栏多路径 + 导航推导栏目中文名（只播种，不覆盖 Studio 已有条目）。
 *
 * 分两层，因为 `scanColumns` 是递归的（目录直接含 md 即栏目）：
 *   ① 顶层栏目 `/tech/` → `tech`，文案优先取 nav（/tech → 技术分享），否则退回首个分组的文案；
 *   ② 嵌套栏目 `tech/guide` → 分组的目录标识（组内链接公共前缀，groupDirKey）+ 分组自己的文案。
 * 只播 ① 会让 tech/guide 这类嵌套栏目在栏目管理 / 新建文章 / 侧边栏编辑里退回英文目录名
 * （label 为 null → 占位符用 dir），applyColumnLabels 也拿不到 label，新分组只能是英文目录名。
 *
 * 顶层已播的键不被分组文案覆盖：分组文案可能只是子栏目名（规范与指南 ≠ 技术分享）。
 */
export function seedColumns(cfg: StudioConfig): Record<string, { label: string }> {
  const out: Record<string, { label: string }> = {}
  const sidebar = cfg.themeConfig?.sidebar
  if (!sidebar || Array.isArray(sidebar)) return out
  const navText = new Map<string, string>()
  const walkNav = (items: NavLink[]): void => {
    for (const it of items) {
      if (it.link) navText.set(normRoute(it.link), it.text)
      if (it.items) walkNav(it.items)
    }
  }
  if (cfg.themeConfig?.nav) walkNav(cfg.themeConfig.nav)

  // ① 顶层栏目
  for (const prefix of Object.keys(sidebar)) {
    const m = prefix.match(/^\/?([\w.\-]+(?:\/[\w.\-]+)*)\/?$/)
    if (!m) continue
    const dir = m[1]
    if (dir === 'index') continue
    let label = navText.get(normRoute('/' + dir))
    if (!label) {
      const items = sidebar[prefix]
      if (Array.isArray(items) && items[0]?.text) label = items[0].text
    }
    if (label) out[dir] = { label }
  }

  // ② 嵌套栏目（含组中组）
  for (const prefix of Object.keys(sidebar)) {
    const items = sidebar[prefix]
    if (!Array.isArray(items)) continue
    const walkGroups = (list: SidebarItem[]): void => {
      for (const g of list) {
        if (!g?.items) continue
        const raw = groupDirKey(g)
        if (raw) {
          const key = raw.replace(/^\//, '')
          const label = navText.get(normRoute('/' + key)) ?? (g.text || undefined)
          // 顶层已播的键（nav 推导出的栏目名）不覆盖
          if (label && !(key in out)) out[key] = { label }
        }
        walkGroups(g.items)
      }
    }
    walkGroups(items)
  }
  return out
}

/**
 * 把栏目播种应用到 proposed：数据源取「求值快照优先、磁盘 proposed 兜底」的 themeConfig。
 *
 * 栏目中文名是核心数据，不能依赖 themeConfig 是否被勾选接管：未勾选时侧边栏留在 config.mts
 * 照常生效，但 proposed 里没有 sidebar —— 直接用 proposed 播种会一条都种不上，
 * 栏目管理整页退回英文目录名（接管后「中文名没过来」的根因）。
 * 快照是求值后的生效配置，nav/sidebar 永远在；已勾选接管时两者本就是同一份对象。
 * 返回播种结果供接口回传（columnsSeed），proposed.columns 同步写入以便 diff 展示。
 */
export function applyColumnsSeed(
  proposed: StudioConfig,
  snapshot: Record<string, unknown>
): Record<string, { label: string }> {
  const themeConfig = (snapshot.themeConfig ?? proposed.themeConfig) as StudioConfig['themeConfig']
  const seed = seedColumns(themeConfig ? ({ themeConfig } as StudioConfig) : ({} as StudioConfig))
  if (Object.keys(seed).length > 0) {
    proposed.columns = { ...seed, ...proposed.columns }
  }
  return seed
}

function detectFeaturesHint(src: string, cfg: Record<string, unknown>): MigrateFeaturesHint {
  return {
    llms: /\bllms\b/i.test(src) || 'llms' in cfg,
    seo: /transformPageData|transformHead/.test(src),
    sitemap: /(^|[^.\w])sitemap\s*:/.test(src) || 'sitemap' in cfg
  }
}

/**
 * 哪些能力已经由用户自己的配置实现了——勾上 Studio 版也不会产生新效果：
 *   llms：源码里直接读写 llms.txt，Studio 的 buildEnd 会让位（不覆盖用户产物）
 *   seo：已有 transformHead，Studio 按标签去重后只补齐缺失项
 *   sitemap：features 运行时有 `!out.sitemap` 守卫，Studio 版会被整个跳过
 */
function detectFeaturesOwned(src: string, cfg: Record<string, unknown>): MigrateFeaturesHint {
  return {
    llms: /llms\.txt/.test(src),
    seo: /\btransformHead\b/.test(src),
    sitemap: 'sitemap' in cfg || /(^|[^.\w])sitemap\s*:/.test(src)
  }
}

/** 混合接管的合并入口：没有它，studio.config.json 就不会被读到，接管的键会凭空失效 */
export interface MigrateAttachPlan {
  mode: MigrateAttachMode
  /** 实际写入原生配置文件的内容（inject 模式下含合并入口两行） */
  content: string
  /** 无法建立合并入口时的原因；非空时禁止写入 */
  error?: string
}

export function planAttach(input: {
  /** 剥离后的配置源码 */
  source: string
  canManage: boolean
  alreadyManaged: boolean
  alreadyInjected: boolean
  enableManaged: boolean
}): MigrateAttachPlan {
  if (input.alreadyManaged) return { mode: 'managed', content: input.source }
  if (input.enableManaged && input.canManage) return { mode: 'managed', content: input.source }
  if (input.alreadyInjected) return { mode: 'injected', content: input.source }
  const injected = buildInjectedContent(input.source)
  if (injected.ok && injected.content) return { mode: 'inject', content: injected.content }
  return {
    mode: 'inject',
    content: input.source,
    error: injected.reason ?? '写法无法自动注入，无法建立配置合并入口'
  }
}

export interface MigratePreviewInput {
  root: string
  vitepressDir: string
  configAbs: string
  configRelPath: string
  canManage: boolean
  alreadyManaged: boolean
  userConfigFileName: string | null
  /** 本次选择接管的键（缺省 = 全部可接管键） */
  keys?: string[]
  features?: StudioConfig['features']
  enableManaged?: boolean
}

/** 计算迁移预览：三栏分类 + 改写后的 config 源码 + studio.config.json diff */
export async function buildMigratePreview(input: MigratePreviewInput): Promise<MigratePreviewResponse> {
  const before = fs.readFileSync(input.configAbs, 'utf-8')
  const disk = readStudioConfig(input.vitepressDir)
  const base: MigratePreviewResponse = {
    evaluated: false,
    adopt: [],
    selected: [],
    manual: [],
    keep: [],
    featuresHint: { llms: false, seo: false, sitemap: false },
    featuresOwned: { llms: false, seo: false, sitemap: false },
    columnsSeed: {},
    configRelPath: input.configRelPath,
    before,
    after: before,
    configHash: hashOf(before),
    proposed: disk.config,
    diff: [],
    canManage: input.canManage,
    alreadyManaged: input.alreadyManaged,
    enableManaged: false,
    attachMode: 'inject'
  }

  const snap = await snapshotUserConfig(input.root, input.configAbs)
  if (!snap.ok || !snap.config) {
    return { ...base, reason: snap.reason ?? '配置求值失败' }
  }
  const cfg = snap.config

  // ---- 三栏分类 ----
  const sourceInfo = inspectTopLevelKeys(before, ADOPTABLE_KEYS as readonly string[])
  const candidates: MigrateKeyItem[] = []
  const manual: MigrateManualItem[] = []
  for (const k of ADOPTABLE_KEYS as readonly string[]) {
    if (!(k in cfg)) continue
    const info = sourceInfo.get(k)
    if (!info) {
      manual.push({ key: k, reason: '在配置源码中找不到字段声明（可能来自展开/计算），无法自动剥离' })
      continue
    }
    if (!isJsonSafe(cfg[k])) {
      manual.push({ key: k, reason: '值包含函数等无法序列化的内容，保留在配置文件中需手动处理' })
      continue
    }
    candidates.push({ key: k, dynamic: !info.literal, summary: valueSummary(cfg[k]) })
  }

  const wanted = input.keys ? candidates.filter((c) => input.keys!.includes(c.key)) : candidates
  let stripped: { next: string; removed: string[] }
  try {
    stripped = stripShadowedKeys(before, wanted.map((c) => c.key))
  } catch (e) {
    return { ...base, evaluated: true, method: snap.method ?? undefined, adopt: candidates, reason: (e as Error).message }
  }
  const removedSet = new Set(stripped.removed)
  for (const c of wanted) {
    if (!removedSet.has(c.key)) manual.push({ key: c.key, reason: '写法无法安全识别，已保留在配置文件中' })
  }

  // ---- proposed：用户线上值接管进来（覆盖语义，diff 里可见、用户确认才落盘） ----
  const proposed: StudioConfig = JSON.parse(JSON.stringify(disk.config)) as StudioConfig
  const record = proposed as unknown as Record<string, unknown>
  for (const k of stripped.removed) record[k] = cfg[k]

  // 站点网址：用户没写 siteUrl 时从 sitemap.hostname 播种。
  // 运行时本来就有这个兜底（features 用 out.sitemap.hostname 补 siteUrl），
  // 但预览不体现就会一直提示「请填写站点网址」，误导用户以为漏配了。
  if (!proposed.siteUrl) {
    const hostname = (cfg.sitemap as { hostname?: unknown } | undefined)?.hostname
    if (typeof hostname === 'string' && /^https?:\/\//i.test(hostname)) {
      proposed.siteUrl = hostname.replace(/\/+$/, '')
    }
  }

  // 栏目播种与 themeConfig 勾选解耦：数据源用求值快照（见 applyColumnsSeed）
  const columnsSeed = applyColumnsSeed(proposed, cfg)
  if (input.features) proposed.features = input.features

  // ---- keep：不接管、留在 config.mts 的键 ----
  const keep: MigrateKeepItem[] = []
  for (const k of Object.keys(cfg)) {
    if (removedSet.has(k)) continue
    if (k === 'locales') {
      keep.push({ key: k, kind: 'unsupported', note: '多语言 locales 暂只遮蔽不接管，保留在配置文件中生效' })
      continue
    }
    if (typeof cfg[k] === 'function' || HOOK_KEYS.has(k)) {
      keep.push({ key: k, kind: 'hook', note: '构建钩子，Studio 不接管；保留后照常生效' })
      continue
    }
    if (ADOPTABLE_KEYS.includes(k)) continue // 可接管/需手动处理的键已在 adopt、manual 报告
    keep.push({ key: k, kind: 'unsupported', note: 'Studio 暂不管理该字段，保留在配置文件中（托管合并后照常生效）' })
  }

  const plan = planAttach({
    source: stripped.next,
    canManage: input.canManage,
    alreadyManaged: input.alreadyManaged,
    alreadyInjected: before.includes('studio.config.json'),
    enableManaged: Boolean(input.enableManaged)
  })
  const managedNow = plan.mode === 'managed' && !input.alreadyManaged
  return {
    ...base,
    evaluated: true,
    method: snap.method ?? undefined,
    adopt: candidates,
    selected: stripped.removed,
    manual,
    keep,
    featuresHint: detectFeaturesHint(before, cfg),
    featuresOwned: detectFeaturesOwned(before, cfg),
    columnsSeed,
    after: plan.content,
    proposed,
    diff: previewConfigDiff(input.vitepressDir, proposed),
    enableManaged: managedNow,
    attachMode: plan.mode,
    attachError: plan.error,
    wrapperContent: managedNow ? buildWrapperContent(input.userConfigFileName) : undefined
  }
}
