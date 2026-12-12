<script setup lang="ts">
/**
 * llms.txt 面板：简介为空时编辑框直接显示「站点配置 → 站点描述」，
 * 与构建期回退（managed 运行时 intro || description）同一个值，无需再点按钮同步。
 * 只有用户改出差异时才落盘自定义简介，站点描述后续修改仍自动跟随。
 * 写 studio.config.features.llms；未启用时只给「启用后可配置」说明。
 */
import { computed, ref } from 'vue'
import { NButton, NInput } from 'naive-ui'
import { ensureFeatures, markDirty, navigate, useStudio } from '../../store'
import { useFeatureOn } from '../../composables/featureState'

const studio = useStudio()
const enabled = useFeatureOn('llms')
const intro = computed(() => studio.config.features?.llms?.intro ?? '')
/** 「站点配置 → 站点描述」：简介为空时展示与生成都直接使用它 */
const siteDescription = computed(() => String(studio.config.description ?? '').trim())
/** 已单独保存的自定义简介（与站点描述同文时视为跟随，不留副本） */
const custom = computed(() => {
  const v = intro.value.trim()
  return v !== '' && v !== siteDescription.value
})
/** 用户手动清空后保持空框，直到重新输入（否则展示值会立刻弹回站点描述） */
const cleared = ref(false)
/** 编辑框显示实际生效的简介：自定义优先，否则直接显示站点描述 */
const display = computed(() => {
  if (custom.value) return intro.value
  return cleared.value ? '' : siteDescription.value
})

function onIntro(v: string): void {
  cleared.value = v.trim() === '' && siteDescription.value !== ''
  // 保留原始输入（含换行/尾随空格）；全空白或与站点描述一致 → 不留自定义副本，继续跟随
  const trimmed = v.trim()
  const next = trimmed && trimmed !== siteDescription.value ? v : undefined
  const features = ensureFeatures()
  if ((features.llms?.intro ?? undefined) === next) return
  features.llms = { ...features.llms, intro: next }
  markDirty()
}
</script>

<template>
  <div class="panel">
    <div v-if="!enabled" class="pre-enable">
      <strong>启用后可配置</strong>
      <p>构建时按顶层目录收录文章，生成 <code>dist/llms.txt</code>，方便大模型抓取站点内容。</p>
    </div>
    <div v-else class="setting-block">
      <label class="setting-label">简介</label>
      <NInput
        type="textarea"
        :rows="3"
        :value="display"
        :placeholder="siteDescription ? '留空自动使用站点描述' : '留空则使用站点描述（当前站点描述为空）'"
        @update:value="onIntro"
      />
      <div class="llms-intro-source">
        <template v-if="custom">
          <span class="hint">已单独设置简介，不再跟随站点描述；清空输入框即可恢复。</span>
        </template>
        <template v-else-if="cleared && siteDescription">
          <span class="hint">留空将自动使用站点描述：{{ siteDescription }}（重新输入可单独设置）</span>
        </template>
        <template v-else-if="siteDescription">
          <span class="hint">当前显示的就是「站点配置 → 站点描述」，llms.txt 将直接使用它。</span>
        </template>
        <template v-else>
          <span class="hint">站点描述为空，生成的 llms.txt 不会输出简介。</span>
          <NButton size="tiny" text type="primary" @click="navigate('site')">去填写站点描述</NButton>
        </template>
      </div>
    </div>
  </div>
</template>
