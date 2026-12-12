<script setup lang="ts">
/**
 * robots.txt 面板：规则内容 + 自动追加 Sitemap 行。
 * 写 studio.config.features.robots，由托管运行时在构建期消费；
 * 开关打开即覆盖 public/robots.txt 复制出的同名产物（源文件不受影响）。
 */
import { computed } from 'vue'
import { NButton, NInput, NSwitch } from 'naive-ui'
import { ensureFeatures, markDirty, navigate, useStudio } from '../../store'
import { DEFAULT_ROBOTS_CONTENT } from '../../../../shared/features'
import { useCarrierAvailable, useFeatureOn } from '../../composables/featureState'

const studio = useStudio()
const enabled = useFeatureOn('robots')
const available = useCarrierAvailable('runtime')
/** 未显式关闭即视为开启（与运行时 default true 保持一致） */
const autoSitemap = computed(() => studio.config.features?.robots?.autoSitemap !== false)
/** 编辑框显示实际内容：未自定义时展示默认模板，用户一改就落盘成自定义内容 */
const content = computed(() => studio.config.features?.robots?.content ?? DEFAULT_ROBOTS_CONTENT)
const sitemapUrl = computed(() => {
  const url = String(studio.config.siteUrl ?? '').trim().replace(/\/+$/, '')
  return url ? `${url}/sitemap.xml` : ''
})
const siteUrlMissing = computed(() => !String(studio.config.siteUrl ?? '').trim())

function onContent(v: string): void {
  // 清空即回退到内置默认模板，避免生成一个空 robots.txt
  ensureFeatures().robots = { ...ensureFeatures().robots, content: v.trim() ? v : undefined }
  markDirty()
}
function resetContent(): void {
  const r = ensureFeatures().robots
  if (r) r.content = undefined
  markDirty()
}
function onAutoSitemap(on: boolean): void {
  ensureFeatures().robots = { ...ensureFeatures().robots, autoSitemap: on }
  markDirty()
}
</script>

<template>
  <div class="panel">
    <div v-if="!enabled" class="pre-enable">
      <strong>启用后可配置</strong>
      <p>
        构建结束生成 <code>dist/robots.txt</code>，用于控制搜索引擎与 AI 爬虫；可按站点网址自动追加 Sitemap 行。
        开启后以这里的规则为准：已有 <code>public/robots.txt</code> 不会被修改，但不再进入产物。
      </p>
    </div>
    <template v-else>
      <div class="setting-block">
        <div class="robots-head">
          <label class="setting-label">规则内容</label>
          <NButton size="tiny" text type="primary" @click="resetContent">恢复默认</NButton>
        </div>
        <NInput type="textarea" :rows="8" :value="content" class="robots-editor" @update:value="onContent" />
        <span class="hint">留空使用默认模板（允许全部抓取 + Content-Signal）。</span>
      </div>
      <div class="setting-row">
        <label class="setting-label">自动 Sitemap</label>
        <div class="setting-control">
          <NSwitch :value="autoSitemap" :disabled="!available" @update:value="onAutoSitemap" />
          <span class="hint">
            {{ sitemapUrl ? `追加 Sitemap: ${sitemapUrl}` : '填写站点网址后自动追加 Sitemap 行' }}
          </span>
        </div>
      </div>
      <div v-if="siteUrlMissing" class="inline-note">
        <span>未填写站点网址，不会自动追加 Sitemap 行。</span>
        <NButton size="tiny" text type="primary" @click="navigate('site')">去填写</NButton>
      </div>
      <!-- <div class="inline-note robots-note">
        开启后构建产物 <code>dist/robots.txt</code> 以这里的规则为准，<code>public/robots.txt</code>
        源文件不会被修改；关闭开关即恢复使用它。
      </div> -->
    </template>
  </div>
</template>
