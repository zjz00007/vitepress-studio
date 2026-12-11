/**
 * 栏目发布共用流程：预览请求 + 侧边栏合并/自动保存 + 成功文案。
 *
 * 内容管理（列表操作）与文章编辑页（保存后自动发布）共用同一套实现，
 * 避免两处各写一份后在「冲突 / 自动保存失败」时表现不一致。
 */
import { api, ApiError } from '../api'
import { cleanConfig, markDirty, onSaved, useStudio } from '../store'
import type { PublishPreviewResponse, SidebarItem } from '../../../shared/types'

export interface PublishApplyResult {
  /** 成功提示文案 */
  message: string
  /** 栏目页已更新但侧边栏自动保存失败时的告警（不应伪装成保存失败，也不能只报成功） */
  warning?: string
}

/**
 * 一次请求拿到发布预览（不再先 /check 再 /preview：两次全量扫描）。
 * 不适用的路径由服务端返回 400，调用方按需用 `ApiError.status === 400` 转成 info。
 */
export function previewPublish(relPath: string): Promise<PublishPreviewResponse> {
  const studio = useStudio()
  return api.publishPreview({
    relPath,
    // 传完整侧边栏而非单个前缀：服务端自己解析归属前缀，保留未保存修改
    sidebar: studio.config.themeConfig?.sidebar,
    columns: studio.config.columns
  })
}

/** 预览里是否还有要写入的内容（栏目页 / 侧边栏都是最新时不必弹窗） */
export function hasPublishChanges(pv: PublishPreviewResponse): boolean {
  return (pv.indexWrites?.length ?? 0) > 0 || pv.sidebar.addedCount > 0
}

/**
 * 把合并后的侧边栏写进 store 并尝试自动保存；返回需要拼进成功提示的说明。
 * 先置脏，保证自动保存失败时底部「保存」仍然可见。
 */
export async function applySidebarMerge(
  prefix: string,
  mergedItems: SidebarItem[]
): Promise<string> {
  const studio = useStudio()
  const tc = studio.config.themeConfig ?? (studio.config.themeConfig = {})
  const rec = (
    Array.isArray(tc.sidebar) ? { '/': tc.sidebar } : (tc.sidebar ?? {})
  ) as Record<string, SidebarItem[]>
  rec[prefix] = mergedItems
  tc.sidebar = rec
  markDirty()

  if (!(studio.injected || studio.managed)) {
    return '；侧边栏变更已加入待保存列表，请点击底部「保存」确认'
  }
  try {
    await api.applyConfig({ config: cleanConfig(studio.config), baseHash: studio.baseHash })
    const cfg = await api.getConfig()
    onSaved(cfg.hash)
    return ''
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      return '；侧边栏配置冲突，请在页面底部「保存」按钮处理'
    }
    throw e
  }
}

/**
 * 应用发布预览（栏目页 + 侧边栏）。
 * 栏目页写入成功后，侧边栏失败只作为 warning 返回：此时不能再让用户重试整单，
 * 否则旧的 index hash 必然 409（栏目页已经写进去了）。
 */
export async function applyPublishPreview(
  relPath: string,
  pv: PublishPreviewResponse
): Promise<PublishApplyResult> {
  const studio = useStudio()
  const indexBaseHashes = Object.fromEntries(
    (pv.indexWrites ?? []).map((w) => [w.relPath, w.hash])
  )
  const res = await api.publishApply({
    relPath,
    indexBaseHash: pv.indexHash,
    indexBaseHashes,
    columns: studio.config.columns
  })

  let sidebarNote = ''
  let warning: string | undefined
  if (pv.sidebar.addedCount > 0) {
    try {
      sidebarNote = await applySidebarMerge(pv.sidebar.prefix, pv.sidebar.mergedItems)
    } catch (e) {
      warning = `栏目页已更新，但侧边栏自动保存失败：${(e as Error).message}；请在页面底部「保存」重试`
    }
  }

  const dirLabel = studio.config.columns?.[pv.dir]?.label ?? pv.dir
  const indexNote =
    res.indexWrites.length === 0
      ? pv.autoList
        ? ''
        : '（已关闭自动列表，未修改栏目页）'
      : res.created
        ? '（已创建栏目页）'
        : `（已更新 ${res.indexWrites.length} 个栏目页）`
  return {
    message: `已发布到「${dirLabel}」栏目${indexNote}${sidebarNote}`,
    warning
  }
}
