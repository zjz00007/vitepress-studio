<script setup lang="ts">
/**
 * llms.txt 面板：简介留空时构建期自动复用「站点配置 → 站点描述」。
 * 写 studio.config.features.llms；未启用时只给「启用后可配置」说明。
 */
import { computed } from 'vue'
import { NButton, NInput } from 'naive-ui'
import { ensureFeatures, markDirty, navigate, useStudio } from '../../store'
import { useFeatureOn } from '../../composables/featureState'

const studio = useStudio()
const enabled = useFeatureOn('llms')
const intro = computed(() => studio.config.features?.llms?.intro ?? '')
/** 「站点配置 → 站点描述」：简介留空时构建期自动复用 */
const siteDescription = computed(() => String(studio.config.description ?? '').trim())
/** 简介留空 = 继承站点描述；此时修改站点描述无需再回来同步 */
const inherited = computed(() => intro.value.trim() === '')

function onIntro(v: string): void {
  // 保留原始输入（含换行/尾随空格）；只有全空白才回退为「继承站点描述」
  ensureFeatures().llms = { ...ensureFeatures().llms, intro: v.trim() ? v : undefined }
  markDirty()
}
/** 把站点描述填进简介作为自定义副本（不想跟随后续修改时用） */
function fillFromSite(): void {
  if (!siteDescription.value) return
  ensureFeatures().llms = { ...ensureFeatures().llms, intro: siteDescription.value }
  markDirty()
}
/** 清空自定义简介，恢复构建期自动复用站点描述 */
function resetIntro(): void {
  const l = ensureFeatures().llms
  if (l) l.intro = undefined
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
        :value="intro"
        :placeholder="siteDescription ? '留空自动复用站点描述' : '留空则使用站点描述（当前站点描述为空）'"
        @update:value="onIntro"
      />
      <div class="llms-intro-source">
        <template v-if="inherited">
          <span v-if="siteDescription" class="hint">
            将自动复用「站点配置 → 站点描述」：{{ siteDescription }}
          </span>
          <span v-else class="hint">站点描述为空，生成的 llms.txt 不会输出简介。</span>
          <NButton v-if="siteDescription" size="tiny" text type="primary" @click="fillFromSite">
            填入并自定义
          </NButton>
          <NButton v-else size="tiny" text type="primary" @click="navigate('site')">去填写站点描述</NButton>
        </template>
        <template v-else>
          <span class="hint">已单独设置简介，不再跟随站点描述。</span>
          <NButton size="tiny" text type="primary" @click="resetIntro">改用站点描述</NButton>
        </template>
      </div>
    </div>
  </div>
</template>
