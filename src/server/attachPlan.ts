/**
 * 迁移 / 向导播种共用的「合并入口」规划。
 *
 * 接管后 studio.config.json 必须被原生配置读到，否则刚接管的键会凭空失效。
 * 这里只做纯决策：按优先级选托管包装 / 既有注入 / 新注入，绝不改文件、不读盘。
 */
import type { MigrateAttachMode } from '../shared/types.js'
import { buildInjectedContent } from './inject.js'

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
