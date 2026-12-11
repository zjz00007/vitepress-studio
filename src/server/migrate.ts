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
 *
 * 本文件只保留「三栏分类 + proposed 合成 + diff」的编排；求值快照见 configSnapshot.ts，
 * 合并入口决策见 attachPlan.ts，栏目播种见 migrateColumns.ts。
 */
import fs from 'node:fs'
import type {
  MigrateFeaturesHint,
  MigrateKeepItem,
  MigrateKeyItem,
  MigrateManualItem,
  MigratePreviewResponse,
  StudioConfig
} from '../shared/types.js'
import {
  ADOPTABLE_KEYS,
  inspectTopLevelKeys,
  isJsonSafe,
  stripShadowedKeys
} from './adopt.js'
import { hasStudioConfigEntry } from './inject.js'
import { hashOf, previewConfigDiff, readStudioConfig } from './studioConfig.js'
import { buildWrapperContent } from './managed.js'
import { snapshotUserConfig } from './configSnapshot.js'
import { planAttach } from './attachPlan.js'
import { applyColumnsSeed } from './migrateColumns.js'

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

/**
 * features 增量补丁合并：保留磁盘既有键，只用补丁覆盖 llms/seo/sitemap。
 * 独立成纯函数便于单测「勾一个功能不会抹掉页脚/区块/价格/广告」。
 */
export function mergeFeaturePatch(
  base: StudioConfig['features'],
  patch: StudioConfig['features']
): StudioConfig['features'] {
  if (!patch) return base
  return { ...(base ?? {}), ...patch }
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
  if (!snap.ok) {
    return { ...base, reason: snap.reason }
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
  // features 按「磁盘既有值 + 本次勾选补丁」浅合并：补丁只含 llms/seo/sitemap，
  // 页脚/首页区块/价格方案/广告/robots 等未管理的键必须原样保留（整对象覆盖会静默丢数据）。
  if (input.features) {
    proposed.features = mergeFeaturePatch(disk.config.features, input.features)
  }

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
    // 精确判断 import + 展开两行，避免注释/字符串里提到 studio.config.json 就误判为已接入
    alreadyInjected: hasStudioConfigEntry(before),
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
    diff: previewConfigDiff(input.vitepressDir, proposed, disk.config),
    enableManaged: managedNow,
    attachMode: plan.mode,
    attachError: plan.error,
    wrapperContent: managedNow ? buildWrapperContent(input.userConfigFileName) : undefined
  }
}
