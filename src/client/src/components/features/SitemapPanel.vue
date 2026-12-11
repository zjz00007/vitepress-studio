<script setup lang="ts">
/**
 * sitemap.xml 面板：可按源文件修改时间补 lastmod。
 * 写 studio.config.features.sitemap，由托管运行时在构建期消费。
 */
import { computed } from 'vue'
import { NButton, NSwitch } from 'naive-ui'
import { ensureFeatures, markDirty, navigate, useStudio } from '../../store'
import { useCarrierAvailable, useFeatureOn } from '../../composables/featureState'

const studio = useStudio()
const enabled = useFeatureOn('sitemap')
const available = useCarrierAvailable('runtime')
const lastmod = computed(() => studio.config.features?.sitemap?.lastmodFromFile === true)
const siteUrlMissing = computed(() => !String(studio.config.siteUrl ?? '').trim())

function onLastmodToggle(on: boolean): void {
  ensureFeatures().sitemap = { ...ensureFeatures().sitemap, lastmodFromFile: on }
  markDirty()
}
</script>

<template>
  <div class="panel">
    <div v-if="!enabled" class="pre-enable">
      <strong>启用后可配置</strong>
      <p>构建时生成 sitemap.xml，提交搜索引擎收录；可按源文件修改时间补 lastmod。</p>
    </div>
    <template v-else>
      <div class="setting-row">
        <label class="setting-label">lastmod</label>
        <div class="setting-control">
          <NSwitch :value="lastmod" :disabled="!available" @update:value="onLastmodToggle" />
          <span class="hint">用源文件的修改时间填写最后更新时间</span>
        </div>
      </div>
      <div v-if="siteUrlMissing" class="inline-note">
        <span>未填写站点网址，sitemap.xml 无法生成绝对地址。</span>
        <NButton size="tiny" text type="primary" @click="navigate('site')">去填写</NButton>
      </div>
    </template>
  </div>
</template>
