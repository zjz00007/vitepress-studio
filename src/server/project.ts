import fs from 'node:fs'
import path from 'node:path'
import type { ProjectInfo, StudioAttachMode } from '../shared/types.js'
import { configDirUsable, findWrapper, wrapperAbsPath, wrapperExtFor } from './managed.js'
import { hasStudioConfigEntry } from './inject.js'
import { detectShadowedConfigKeys } from './adopt.js'
import { STUDIO_MANAGED_KEYS } from './studioConfig.js'
import { canComposeTheme, detectThemeState, readThemeManifest } from './theme.js'

/** 重新导出：常量本体已移到 studioConfig.ts（避免 project ↔ adopt 模块环），此处保持既有引用可用 */
export { STUDIO_MANAGED_KEYS }

const CONFIG_CANDIDATES = ['config.mts', 'config.mt', 'config.ts', 'config.mjs', 'config.js', 'config.json']
const FLAT_CONFIG_RE = /^config\.(js|ts|mjs|mts)$/

/** 在目录下查找 package.json 并解析（不存在返回 null） */
function readPackageJson(dir: string): Record<string, unknown> | null {
  try {
    const p = path.join(dir, 'package.json')
    if (!fs.existsSync(p)) return null
    return JSON.parse(fs.readFileSync(p, 'utf-8'))
  } catch {
    return null
  }
}

export function detectPackageManager(root: string): ProjectInfo['packageManager'] {
  if (fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm'
  if (fs.existsSync(path.join(root, 'yarn.lock'))) return 'yarn'
  if (fs.existsSync(path.join(root, 'bun.lockb')) || fs.existsSync(path.join(root, 'bun.lock'))) return 'bun'
  if (fs.existsSync(path.join(root, 'package-lock.json'))) return 'npm'
  // 没有 lockfile 时参考 package.json 的 packageManager 字段（如 pnpm@9.0.0）
  const field = readPackageJson(root)?.packageManager
  if (typeof field === 'string') {
    const name = field.split('@')[0]
    if (name === 'npm' || name === 'pnpm' || name === 'yarn' || name === 'bun') return name
  }
  return 'unknown'
}

function readVitePressVersion(root: string, pkg: Record<string, unknown> | null): string | null {
  // 优先从已安装依赖读取真实版本
  const resolved = (() => {
    try {
      const p = path.join(root, 'node_modules', 'vitepress', 'package.json')
      if (fs.existsSync(p)) {
        const vpPkg = JSON.parse(fs.readFileSync(p, 'utf-8')) as { version?: string }
        if (vpPkg.version) return vpPkg.version
      }
    } catch { /* ignore */ }
    return null
  })()
  if (resolved) return resolved
  const deps = {
    ...((pkg?.dependencies as Record<string, string>) ?? {}),
    ...((pkg?.devDependencies as Record<string, string>) ?? {})
  }
  const spec = deps['vitepress']
  if (!spec) return null
  return spec.replace(/[\^~>=<\s]/g, '') || null
}

/** 统计 markdown 页面数量（不含 index.md，排除 node_modules 与 .vitepress） */
function countPages(srcDirAbs: string): number {
  let count = 0
  const walk = (dir: string, depth: number) => {
    if (depth > 12) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.vitepress' || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full, depth + 1)
      else if (e.isFile() && /\.(md|markdown)$/i.test(e.name) && !/^index\.(md|markdown)$/i.test(e.name)) count++
    }
  }
  if (fs.existsSync(srcDirAbs)) walk(srcDirAbs, 0)
  return count
}

/** 页面数只用于展示：短缓存避免 /api/project、迁移预览、保存后刷新反复全量遍历 */
const PAGE_COUNT_TTL_MS = 2_000
const pageCountCache = new Map<string, { expiresAt: number; count: number }>()

function countPagesCached(srcDirAbs: string): number {
  const now = Date.now()
  const hit = pageCountCache.get(srcDirAbs)
  if (hit && hit.expiresAt > now) return hit.count
  const count = countPages(srcDirAbs)
  pageCountCache.set(srcDirAbs, { expiresAt: now + PAGE_COUNT_TTL_MS, count })
  return count
}

export function invalidatePageCountCache(srcDirAbs?: string): void {
  if (srcDirAbs) pageCountCache.delete(srcDirAbs)
  else pageCountCache.clear()
}

export interface DetectResult {
  info: ProjectInfo
  /** 原生配置文件绝对路径（存在时） */
  configAbsPath: string | null
  /** srcDir 绝对路径 */
  srcDirAbs: string
}

export interface DetectOptions {
  /**
   * 跳过 pageCount 全站遍历。迁移预览会随勾选频繁调用 detectProject，
   * 而预览根本不消费页面数；`/api/project` 用 detectProject 自带的轻量目录计数即可。
   */
  skipPageCount?: boolean
}

export function detectProject(root: string, opts: DetectOptions = {}): DetectResult {
  const pkg = readPackageJson(root)
  const pkgDeps = {
    ...((pkg?.dependencies as Record<string, string>) ?? {}),
    ...((pkg?.devDependencies as Record<string, string>) ?? {})
  }
  const dependenciesReady = fs.existsSync(path.join(root, 'node_modules', 'vitepress', 'package.json'))
  const hasVitePress = 'vitepress' in pkgDeps || dependenciesReady

  // 文档根目录：优先 docs、项目根，再递归找 */.vitepress（深度 ≤3，覆盖自定义 srcDir）
  let srcDirRel = ''
  let vitepressDir = ''
  for (const c of ['docs', '.']) {
    const vp = path.join(root, c, '.vitepress')
    if (fs.existsSync(vp) && fs.statSync(vp).isDirectory()) {
      srcDirRel = c
      vitepressDir = vp
      break
    }
  }
  if (!vitepressDir) {
    const found = findVitepressDirs(root)
    if (found.length > 0) {
      srcDirRel = found[0]
      vitepressDir = path.join(root, found[0], '.vitepress')
    }
  }
  if (!srcDirRel) {
    // 未识别到项目时的占位（与历史行为一致：默认 docs）
    srcDirRel = 'docs'
  }

  let configRelPath: string | null = null
  let configAbsPath: string | null = null
  if (vitepressDir) {
    for (const name of CONFIG_CANDIDATES) {
      const full = path.join(vitepressDir, name)
      if (fs.existsSync(full)) {
        configRelPath = path.posix.join(srcDirRel === '.' ? '' : srcDirRel, '.vitepress', name)
        configAbsPath = full
        break
      }
    }
  }

  // 托管模式状态（文件系统即真相源：包装文件存在且带 Studio 标记即为托管）
  const wrapper = vitepressDir ? findWrapper(vitepressDir) : null
  const vpWinner = vitepressDir ? findVitepressWinner(vitepressDir) : null
  // 可行托管：已生成包装；或遮蔽位可用（config/ 目录空闲）且胜出配置是扁平形态（或根本没有 vitepress 配置文件）
  const canManage = Boolean(vitepressDir) && (wrapper !== null || (configDirUsable(vitepressDir) && (vpWinner === null || FLAT_CONFIG_RE.test(vpWinner))))
  const wrapperPath = vitepressDir
    ? (wrapper ??
        (canManage
          ? wrapperAbsPath(vitepressDir, wrapperExtFor(vpWinner && FLAT_CONFIG_RE.test(vpWinner) ? vpWinner : null))
          : null))
    : null

  const themeState = vitepressDir ? detectThemeState(vitepressDir) : 'free'

  const info: ProjectInfo = {
    root,
    srcDir: srcDirRel,
    vitepressDir,
    configRelPath,
    vitepressVersion: hasVitePress ? readVitePressVersion(root, pkg) : null,
    dependenciesReady,
    packageManager: detectPackageManager(root),
    injected: false,
    managed: wrapper !== null,
    canManage,
    wrapperPath,
    attachMode: 'none',
    themeState,
    themeComposeAvailable:
      themeState === 'custom' && vitepressDir ? canComposeTheme(vitepressDir) : false,
    studioThemeFiles: vitepressDir ? (readThemeManifest(vitepressDir)?.files ?? []) : [],
    pageCount: opts.skipPageCount ? 0 : countPagesCached(path.join(root, srcDirRel)),
    isVitePressProject: Boolean(vitepressDir),
    shadowedKeys: []
  }

  if (configAbsPath) info.injected = checkInjected(configAbsPath)
  info.attachMode = deriveAttachMode(info)
  // 注入态与托管态下用户配置的字面量键都会整体遮蔽 studio 同名键，均需检测提示
  if (configAbsPath && (info.injected || info.managed)) {
    info.shadowedKeys = detectShadowedKeys(configAbsPath, { requireMarker: info.injected })
  }

  return { info, configAbsPath, srcDirAbs: path.join(root, srcDirRel) }
}

/** 由文件系统状态推导接入模式：托管包装 > config 注入 > 未接入 */
export function deriveAttachMode(info: Pick<ProjectInfo, 'managed' | 'injected'>): StudioAttachMode {
  if (info.managed) return 'managed'
  if (info.injected) return 'inject'
  return 'none'
}

/**
 * vitepress 1.x 实际配置解析顺序（源码 resolveUserConfig）：
 * 对每个扩展名 [js, ts, mjs, mts] 依次尝试 config/index.<ext>、config.<ext>。
 * 返回胜出的文件名（如 config.mts / config/index.mts），无命中返回 null。
 */
export function findVitepressWinner(vitepressDir: string): string | null {
  for (const ext of ['js', 'ts', 'mjs', 'mts']) {
    if (fs.existsSync(path.join(vitepressDir, 'config', `index.${ext}`))) return `config/index.${ext}`
    if (fs.existsSync(path.join(vitepressDir, `config.${ext}`))) return `config.${ext}`
  }
  return null
}

/** 递归找子目录下的 .vitepress（深度 ≤3），返回相对项目根的 POSIX 路径，浅层优先 */
function findVitepressDirs(root: string): string[] {
  const results: string[] = []
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > 3 || results.length > 0) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
    // 本层命中优先收集
    for (const d of dirs) {
      if (fs.existsSync(path.join(dir, d.name, '.vitepress'))) {
        results.push(rel ? path.posix.join(rel, d.name) : d.name)
      }
    }
    if (results.length > 0) return
    for (const d of dirs) {
      walk(path.join(dir, d.name), rel ? path.posix.join(rel, d.name) : d.name, depth + 1)
      if (results.length > 0) return
    }
  }
  walk(root, '', 1)
  return results
}

/**
 * 检测原生配置中是否仍存在会覆盖 studio.config.json 的字面量键。
 * 合并方式为 ...studioConfig 在前、用户键在后，同名键会整体遮蔽 studio 配置
 * （对象字段不做深合并），必须提示用户移除。
 * requireMarker：注入模式下仅当文件确实引用了 studio.config.json 才检测；
 * 托管模式下用户配置不含该引用但同样会遮蔽，传 false 跳过该前提。
 */
export function detectShadowedKeys(configAbsPath: string, opts?: { requireMarker?: boolean }): string[] {
  try {
    const content = fs.readFileSync(configAbsPath, 'utf-8')
    if (opts?.requireMarker !== false && !content.includes('studio.config.json')) return []
    // 用分词器定位配置对象的直接属性，避免正则命中注释、类型标注、正则字面量里的同名文本
    // （实测 titleTemplate / title / description 都曾被误报，点开却提示「写法无法安全识别」）
    const scanned = detectShadowedConfigKeys(content, STUDIO_MANAGED_KEYS)
    if (scanned.parsed) return scanned.keys
    // 定位不到配置对象（写法特殊）：退回正则，宁可多提示也不能漏掉真实遮蔽
    const shadowed: string[] = []
    for (const key of STUDIO_MANAGED_KEYS) {
      const re = new RegExp(`(^|[^.\\w])${key}\\s*:`, 'm')
      if (re.test(content)) shadowed.push(key)
    }
    return shadowed
  } catch {
    return []
  }
}

/**
 * 判断 config.mts 是否已包含 studio 合并入口。
 * 走 inject.ts 的精确识别（import + 展开），避免注释里提到文件名就误判为已接入。
 */
export function checkInjected(configAbsPath: string): boolean {
  try {
    return hasStudioConfigEntry(fs.readFileSync(configAbsPath, 'utf-8'))
  } catch {
    return false
  }
}
