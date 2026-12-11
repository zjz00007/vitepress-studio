<script setup lang="ts">
/**
 * SEO 增强面板：两个独立子开关（页面 canonical / 自动摘要），没有统一总开关。
 * 写 studio.config.features.seo，由托管运行时在构建期消费。
 */
import { computed } from 'vue'
import { NButton, NSwitch } from 'naive-ui'
import { ensureFeatures, markDirty, navigate, useStudio } from '../../store'
import { useCarrierAvailable } from '../../composables/featureState'

const studio = useStudio()
const available = useCarrierAvailable('runtime')
const perPage = computed(() => studio.config.features?.seo?.perPageMeta === true)
const autoDesc = computed(() => studio.config.features?.seo?.autoDescription === true)
/** canonical / og 都依赖绝对地址 */
const siteUrlMissing = computed(() => !String(studio.config.siteUrl ?? '').trim())

function onToggle(key: 'perPageMeta' | 'autoDescription', on: boolean): void {
  ensureFeatures().seo = { ...ensureFeatures().seo, [key]: on }
  markDirty()
}
</script>

<template>
  <div class="panel">
    <div class="setting-row">
      <label class="setting-label">页面 canonical</label>
      <div class="setting-control">
        <NSwitch
          :value="perPage"
          :disabled="!available"
          @update:value="(v: boolean) => onToggle('perPageMeta', v)"
        />
        <span class="hint">为每页补 canonical 与 og 标签</span>
      </div>
    </div>
    <div class="setting-row">
      <label class="setting-label">自动摘要</label>
      <div class="setting-control">
        <NSwitch
          :value="autoDesc"
          :disabled="!available"
          @update:value="(v: boolean) => onToggle('autoDescription', v)"
        />
        <span class="hint">页面未写 description 时自动提取正文首段</span>
      </div>
    </div>
    <div v-if="siteUrlMissing" class="inline-note">
      <span>未填写站点网址，canonical / og 无法输出绝对地址。</span>
      <NButton size="tiny" text type="primary" @click="navigate('site')">去填写</NButton>
    </div>
  </div>
</template>
