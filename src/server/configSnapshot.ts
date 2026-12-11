/**
 * 原生配置求值快照（迁移预览 / 初始化向导播种共用）。
 *
 * 用目标项目自带的 esbuild 把 config 打包成临时 .mjs 后 import，得到求值后的完整配置
 * （动态侧栏、模板字符串都已算好）。产物必须落在 config 同目录：config 里的
 * `import.meta.url` 相对路径（读数据文件等）才不会错位；读完即删。
 *
 * esbuild 缺失或求值失败时回退 Node 原生加载（只能拿到托管键，Node ≥ 22.18 可加载 .mts）。
 * 快照按「配置源码 hash + 短 TTL」缓存：迁移弹窗每切一次勾选都会请求 preview，而求值是
 * 整个接口里最贵的一步。配置源码本身被外部修改会因 hash 变化立刻重算；被 import 的本地
 * 数据文件变更由 TTL 兜底。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { ADOPTABLE_KEYS, loadConfigValues } from './adopt.js'
import { hashOf } from './studioConfig.js'

/** 求值快照结果（可辨识联合：ok=false 时只有 reason 有意义，调用方无需 `!` 断言） */
export interface ConfigSnapshotOk {
  ok: true
  method: 'esbuild' | 'import'
  /** 顶层键 → 求值后的值 */
  config: Record<string, unknown>
}

export interface ConfigSnapshotFail {
  ok: false
  method: 'esbuild' | 'import' | null
  reason: string
}

export type ConfigSnapshot = ConfigSnapshotOk | ConfigSnapshotFail

const SNAPSHOT_CACHE_TTL = 30_000
let snapshotCache: { key: string; hash: string; at: number; value: ConfigSnapshotOk } | null = null

/** 配置写入 / 外部编辑后主动失效（apply 与向导播种会调用） */
export function invalidateConfigSnapshot(): void {
  snapshotCache = null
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
  let source: string
  try {
    source = fs.readFileSync(configAbs, 'utf-8')
  } catch (e) {
    return { ok: false, method: null, reason: `读取配置失败: ${(e as Error).message}` }
  }

  const cacheKey = path.resolve(configAbs)
  const sourceHash = hashOf(source)
  const cached = snapshotCache
  if (
    cached &&
    cached.key === cacheKey &&
    cached.hash === sourceHash &&
    Date.now() - cached.at < SNAPSHOT_CACHE_TTL
  ) {
    return cached.value
  }
  const remember = (value: ConfigSnapshotOk): ConfigSnapshotOk => {
    snapshotCache = { key: cacheKey, hash: sourceHash, at: Date.now(), value }
    return value
  }

  const ext = path.extname(configAbs).toLowerCase()
  if (ext === '.json') {
    try {
      const parsed = JSON.parse(source)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return remember({ ok: true, method: 'import', config: parsed as Record<string, unknown> })
      }
      return { ok: false, method: null, reason: 'JSON 配置不是对象，无法接管' }
    } catch (e) {
      return { ok: false, method: null, reason: `读取 JSON 配置失败: ${(e as Error).message}` }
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
    let bundleError: string | null = null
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
        return { ok: false, method: 'esbuild', reason: '配置没有导出对象，无法求值快照' }
      }
      return remember({ ok: true, method: 'esbuild', config: cfg as Record<string, unknown> })
    } catch (e) {
      // 打包 / 执行失败：记下真实原因，再落到 Node 原生加载兜底
      bundleError = (e as Error).message
    } finally {
      try {
        if (fs.existsSync(tmp)) fs.rmSync(tmp)
      } catch { /* 临时文件清理失败不影响结果 */ }
    }

    try {
      const values = await loadConfigValues(configAbs, ADOPTABLE_KEYS)
      return remember({ ok: true, method: 'import', config: values })
    } catch (e) {
      const fallback = (e as Error).message
      return {
        ok: false,
        method: null,
        reason: `配置文件求值失败（esbuild: ${bundleError ?? '未知错误'}；Node 原生加载: ${fallback}）。可改用顶部警告条的「遮蔽键接管」（仅处理字面量键）或手动迁移。`
      }
    }
  }

  try {
    const values = await loadConfigValues(configAbs, ADOPTABLE_KEYS)
    return remember({ ok: true, method: 'import', config: values })
  } catch (e) {
    return {
      ok: false,
      method: null,
      reason: `配置文件求值失败：${(e as Error).message}。可改用顶部警告条的「遮蔽键接管」（仅处理字面量键）或手动迁移。`
    }
  }
}
