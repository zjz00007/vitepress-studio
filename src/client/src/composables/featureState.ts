import { computed } from 'vue'
import { canUseCarrier, resolveFeatureState } from '../../../shared/features'
import type { FeatureCarrier, FeatureContext, FeatureId } from '../../../shared/features'
import { useStudio } from '../store'

/**
 * 项目状态 → 功能上下文（各功能面板共用）。
 * 与 FeaturesView、App.vue 的保存前预检是同一套判据，避免面板里各自拼一遍
 * ——漏拼一次就会出现「列表说可用、面板里开关却是灰的」。
 */
export function useFeatureContext() {
  const studio = useStudio()
  return computed<FeatureContext>(() => ({
    themeState: studio.project?.themeState ?? 'free',
    themeComposeAvailable: studio.project?.themeComposeAvailable === true,
    compose: studio.config.theme?.compose === true,
    attachMode: studio.attachMode
  }))
}

/** 某载体当前是否可用（面板里的开关 disabled 状态用） */
export function useCarrierAvailable(carrier: FeatureCarrier) {
  const ctx = useFeatureContext()
  return computed(() => canUseCarrier(carrier, ctx.value))
}

/** 某功能是否已启用（面板里的「未启用只给说明」分支用；与左侧状态点同一判据） */
export function useFeatureOn(id: FeatureId) {
  const studio = useStudio()
  return computed(() => resolveFeatureState(studio.config, id).on)
}
