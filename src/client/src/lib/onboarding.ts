/**
 * 老项目首次接入引导：判定 + 本地状态（纯函数，无 Vue 依赖，可单独跑测试）。
 *
 * 背景（ARCHITECTURE 4.5 / 4.7）：老项目进后台是「未接入」态，
 * `config.mts` 的字面量键会整体遮蔽 studio.config.json —— 用户在 Studio
 * 里改站点标题、主题配置都不生效。接管向导是正解，但它要跑目标项目的
 * esbuild 做求值快照，**不能每次进后台都弹**。所以：
 *
 *   首次进入自动弹一次 → 用户拒绝后降级为概览页顶部的醒目引导卡片。
 *
 * 状态按项目根目录存 localStorage（同一台机器管多个项目互不干扰），
 * 只记「提示过没有」这类 UI 状态，绝不碰配置数据。
 */
import type { StudioAttachMode } from '../../../shared/types'

/** 判定所需的最小输入（前后端字段同名，方便直接从 store / ProjectInfo 取） */
export interface AttachPromptInput {
  /** 未识别到 VitePress 项目（初始化向导态，此时不引导接管） */
  setupRequired: boolean
  attachMode: StudioAttachMode
  /** 原生配置文件相对路径；null = 项目没有配置文件 */
  configRelPath: string | null
  /** studio.config.json 是否已存在（true = Studio 已经写过这个项目） */
  studioConfigExists: boolean
}

/**
 * 是否需要「接入 + 接管」引导。
 *
 * 三条都必须满足，缺一不可：
 * - 已接入（托管 / 注入）→ 无需引导；
 * - 没有配置文件 → 没有可接管的东西，走初始化向导那条线；
 * - Studio 写过 studio.config.json → 说明这不是「从没接管过的老项目」
 *   （新项目由 setupTakeover 自动播种，退出托管后再进来也不该被反复打扰）。
 */
export function needsAttachPrompt(i: AttachPromptInput): boolean {
  if (i.setupRequired) return false
  if (i.attachMode !== 'none') return false
  if (!i.configRelPath) return false
  return !i.studioConfigExists
}

/** 引导状态（两件事各自独立记忆） */
export interface AttachPromptState {
  /** 迁移接管向导已自动弹出过 —— 之后不再自动弹，避免每次进后台都跑一次 esbuild 求值 */
  migratePrompted: boolean
  /** 引导卡片被用户点过「不再提示」 */
  cardDismissed: boolean
}

export const ATTACH_PROMPT_DEFAULT: AttachPromptState = {
  migratePrompted: false,
  cardDismissed: false
}

/** 最小 storage 形状：测试传假对象，浏览器传 localStorage */
export interface PromptStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** localStorage 可能在隐私模式下直接抛异常，拿不到就退回 null（状态降级为「每次都像首次」） */
export function defaultPromptStorage(): PromptStorage | null {
  try {
    const ls = (globalThis as { localStorage?: PromptStorage }).localStorage
    return ls ?? null
  } catch {
    return null
  }
}

/** 状态键按项目根目录隔离 */
export function attachPromptKey(root: string): string {
  return `vp-studio:onboarding:${root}`
}

export function readAttachPrompt(
  storage: PromptStorage | null | undefined,
  root: string
): AttachPromptState {
  if (!storage) return { ...ATTACH_PROMPT_DEFAULT }
  try {
    const raw = storage.getItem(attachPromptKey(root))
    if (!raw) return { ...ATTACH_PROMPT_DEFAULT }
    const v = JSON.parse(raw) as Partial<AttachPromptState>
    return {
      migratePrompted: v.migratePrompted === true,
      cardDismissed: v.cardDismissed === true
    }
  } catch {
    // 存储内容损坏 / JSON 非法：按首次对待，宁可多提示一次也不静默漏掉引导
    return { ...ATTACH_PROMPT_DEFAULT }
  }
}

/** 合并写入并返回最新状态；storage 不可用时只返回内存态（本次会话内仍生效） */
export function writeAttachPrompt(
  storage: PromptStorage | null | undefined,
  root: string,
  patch: Partial<AttachPromptState>
): AttachPromptState {
  const next: AttachPromptState = { ...readAttachPrompt(storage, root), ...patch }
  if (!storage) return next
  try {
    storage.setItem(attachPromptKey(root), JSON.stringify(next))
  } catch {
    /* 配额满 / 隐私模式：忽略，UI 状态丢了不影响功能 */
  }
  return next
}

/**
 * 用户点「不再提示」：卡片与自动弹向导**一起**关掉。
 *
 * 只置 cardDismissed 是不够的 —— migratePrompted 仍为 false，下次进后台
 * 照样自动弹向导，与「不再提示」的字面承诺自相矛盾。
 */
export function dismissAttachPrompt(
  storage: PromptStorage | null | undefined,
  root: string
): AttachPromptState {
  return writeAttachPrompt(storage, root, { cardDismissed: true, migratePrompted: true })
}
