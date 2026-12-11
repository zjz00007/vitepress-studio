/**
 * 初始化向导的「搭完即可管理」收尾：
 *
 * 向导按官方命令 / 官方模板搭出的 config.<ext> 里带 title / description / themeConfig
 * 等字面量键。托管包装的合并顺序是 { ...studioConfig, ...userConfig }，这些键会遮蔽
 * Studio 的值——用户刚搭完站点就在 Studio 改标题，会发现改了不生效，还要手动点一次
 * 「遮蔽键接管」。本模块在 setup/recheck 时自动做这一次搬运：
 *
 *   求值脚手架配置 → 可序列化键写入 studio.config.json → 从原生配置剥离 →
 *   建立合并入口（优先托管）→ 写前备份（失败可回滚）
 *
 * 前提：studio.config.json 不存在（全新站点）。已有文件一律不碰，避免覆盖用户数据；
 * 任何一步失败都只返回 reason，不阻断进入后台，仍可在项目概览手动接管。
 */
import fs from 'node:fs'
import path from 'node:path'
import type { SetupSeedResult, StudioAttachMode, StudioConfig } from '../shared/types.js'
import type { BackupManager } from './backup.js'
import type { DetectResult } from './project.js'
import { checkInjected } from './project.js'
import {
  ADOPTABLE_KEYS,
  inspectTopLevelKeys,
  isJsonSafe,
  stripShadowedKeys
} from './adopt.js'
import {
  readStudioConfig,
  studioConfigPath,
  writeStudioConfig
} from './studioConfig.js'
import { invalidateConfigSnapshot, snapshotUserConfig } from './configSnapshot.js'
import { planAttach } from './attachPlan.js'
import {
  configDirUsable,
  enableManaged,
  findWrapper,
  wrapperAbsPath,
  wrapperExtFor
} from './managed.js'

function userConfigFileName(configAbs: string): string | null {
  const base = path.basename(configAbs)
  return /^config\.(js|ts|mjs|mts)$/.test(base) ? base : null
}

function emptyResult(attachMode: StudioAttachMode, reason: string): SetupSeedResult {
  return { changed: false, keys: [], attachMode, backupId: null, reason }
}

/**
 * 在 setup/recheck 识别出新项目后调用。只读脚手架配置，写前备份，失败自动回滚。
 */
export async function seedStudioConfigAfterSetup(
  root: string,
  detect: DetectResult,
  backup: BackupManager
): Promise<SetupSeedResult> {
  const vpDir = detect.info.vitepressDir
  const mode: StudioAttachMode = detect.info.attachMode
  const configAbs = detect.configAbsPath
  if (!configAbs) return emptyResult(mode, '未找到原生配置文件，跳过自动接管')

  // 幂等 + 数据保护：已有 studio.config.json 说明不是全新站点，绝不覆盖
  if (fs.existsSync(studioConfigPath(vpDir))) {
    return emptyResult(mode, 'studio.config.json 已存在，跳过自动播种')
  }

  let before: string
  try {
    before = fs.readFileSync(configAbs, 'utf-8')
  } catch (e) {
    return emptyResult(mode, `读取原生配置失败: ${(e as Error).message}`)
  }

  const snap = await snapshotUserConfig(root, configAbs)
  if (!snap.ok) {
    return emptyResult(mode, snap.reason)
  }
  const snapshot = snap.config

  // 只接管「Studio 管理且在源码里有声明」的键：展开 / 计算得来的值没有声明就剥不掉，
  // 强行写进 studio.config.json 会造成同一份配置两处生效。
  const sourceInfo = inspectTopLevelKeys(before, ADOPTABLE_KEYS)
  const wanted = ADOPTABLE_KEYS.filter(
    (k) => k in snapshot && sourceInfo.has(k) && isJsonSafe(snapshot[k])
  )
  if (wanted.length === 0) return emptyResult(mode, '脚手架配置没有可自动接管的字段')

  let stripped: ReturnType<typeof stripShadowedKeys>
  try {
    stripped = stripShadowedKeys(before, wanted)
  } catch (e) {
    return emptyResult(mode, (e as Error).message)
  }
  if (stripped.removed.length === 0) {
    return emptyResult(mode, '原生配置写法无法安全剥离，已保持原样')
  }

  // proposed 以站点当前生效值写入，是零变化搬运（与遮蔽接管 / 迁移向导同语义）
  const proposed: StudioConfig = { ...readStudioConfig(vpDir).config }
  const record = proposed as unknown as Record<string, unknown>
  for (const k of stripped.removed) record[k] = snapshot[k]

  // 默认页脚：官方模板的 themeConfig 不含 footer，新装项目预览会没有页脚。
  // 种一个 VitePress 原生 themeConfig.footer —— 托管包装 spread 后由默认主题直接渲染，
  // 无需生成 Studio 主题文件；只在已接管 themeConfig（默认主题项目）时补，
  // custom 主题有自己的布局，不凭空造 themeConfig。
  if (proposed.themeConfig && !proposed.themeConfig.footer) {
    const siteTitle = typeof proposed.title === 'string' && proposed.title.trim() ? proposed.title.trim() : '我的站点'
    proposed.themeConfig.footer = { copyright: `© ${new Date().getFullYear()} ${siteTitle}` }
  }

  const existingWrapper = findWrapper(vpDir)
  const plan = planAttach({
    source: stripped.next,
    canManage: detect.info.canManage && configDirUsable(vpDir),
    alreadyManaged: existingWrapper !== null,
    alreadyInjected: checkInjected(configAbs),
    enableManaged: true
  })
  if (plan.error) return emptyResult(mode, `无法建立配置合并入口: ${plan.error}`)

  const studioConfig = studioConfigPath(vpDir)
  const absent: string[] = [studioConfig]
  if (plan.mode === 'managed' && !existingWrapper) {
    absent.push(wrapperAbsPath(vpDir, wrapperExtFor(userConfigFileName(configAbs))))
  }
  const backupId = backup.create([configAbs], undefined, absent)
  if (!backupId) return emptyResult(mode, '创建备份失败，已中止自动接管')

  try {
    fs.writeFileSync(configAbs, plan.content, 'utf-8')
    writeStudioConfig(vpDir, proposed)
    // 原生配置已剥离：丢弃按旧源码 hash 缓存的求值快照
    invalidateConfigSnapshot()
    if (plan.mode === 'managed' && !existingWrapper) {
      enableManaged(vpDir, userConfigFileName(configAbs))
    }
  } catch (e) {
    backup.restore(backupId)
    return emptyResult(mode, `自动接管写入失败，已回滚: ${(e as Error).message}`)
  }

  return {
    changed: true,
    keys: stripped.removed,
    // 迁移口径的 injected（源码里已有合并行）对外统一为 Studio 的 inject 态
    attachMode: plan.mode === 'managed' ? 'managed' : 'inject',
    backupId
  }
}
