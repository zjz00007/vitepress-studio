<script setup lang="ts">
/**
 * 自定义广告位面板：文档页右侧目录下方的图片广告（排在官方 Carbon Ads 之上）。
 * 写 studio.config.features.ads；未启用时只给「启用后可配置」说明。
 */
import { computed, ref } from 'vue'
import { NButton, NInput, createDiscreteApi } from 'naive-ui'
import ImageManagerModal from '../ImageManagerModal.vue'
import { ensureFeatures, markDirty, useStudio } from '../../store'
import { api } from '../../api'
import { useFeatureOn } from '../../composables/featureState'

const { dialog } = createDiscreteApi(['dialog'])
const studio = useStudio()
const enabled = useFeatureOn('ads')
const ads = computed(() => studio.config.features?.ads)
const items = computed(() => (Array.isArray(ads.value?.items) ? ads.value!.items! : []))

const imageShow = ref(false)
const imageIndex = ref(-1)

function ensureAds() {
  const f = ensureFeatures()
  if (!f.ads) f.ads = {}
  return f.ads
}
function addAd(): void {
  const a = ensureAds()
  if (!Array.isArray(a.items)) a.items = []
  a.items.push({ image: '', link: '' })
  markDirty()
}
function removeAd(i: number): void {
  dialog.warning({
    title: '删除这条广告？',
    content: '删除后还需点底部「保存」才会写入站点配置。',
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => {
      ensureAds().items?.splice(i, 1)
      markDirty()
    }
  })
}
function setAdLink(i: number, v: string): void {
  const item = items.value[i]
  if (item) item.link = v
  markDirty()
}
function imageSrc(src?: string): string | null {
  if (!src) return null
  if (/^(https?:|data:)/.test(src)) return src
  if (!src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
}
function pickImage(i: number): void {
  imageIndex.value = i
  imageShow.value = true
}
function onImagePicked(url: string): void {
  const item = items.value[imageIndex.value]
  if (item) {
    item.image = url
    markDirty()
  }
  imageIndex.value = -1
}
function clearImage(i: number): void {
  const item = items.value[i]
  if (item) {
    delete item.image
    markDirty()
  }
}
</script>

<template>
  <div class="panel">
    <div v-if="!enabled" class="pre-enable">
      <strong>启用后可配置</strong>
      <p>文档页右侧目录下方的图片广告，排在官方 Carbon Ads 卡片上方，整卡点击跳转。</p>
    </div>
    <template v-else>
      <div class="sec-title">
        <span>广告条目</span>
        <NButton size="tiny" text type="primary" @click="addAd">+ 添加广告</NButton>
      </div>
      <p v-if="!items.length" class="hint">已启用但还没有条目，文档页不会显示广告。</p>
      <div v-for="(item, i) in items" :key="i" class="ad-item-card">
        <div class="ad-item-head">
          <span class="ad-item-index">广告 {{ i + 1 }}</span>
          <NButton size="tiny" quaternary type="error" @click="removeAd(i)">删除</NButton>
        </div>
        <div class="ad-item-grid">
          <div class="ad-image-col">
            <button type="button" class="logo-tile ad-image-tile" title="从图片库选择" @click="pickImage(i)">
              <img v-if="item.image" :src="imageSrc(item.image) ?? undefined" alt="" />
              <span v-else>+</span>
            </button>
            <NButton v-if="item.image" size="tiny" quaternary type="error" @click="clearImage(i)">清除图片</NButton>
          </div>
          <div class="ad-fields">
            <NInput
              :value="item.link"
              size="small"
              placeholder="跳转链接（选填，如 https://…）"
              @update:value="(v: string) => setAdLink(i, v)"
            />
            <span class="hint">卡片即图片本身，点击整张卡片跳转。</span>
          </div>
        </div>
      </div>
    </template>

    <ImageManagerModal v-model:show="imageShow" @insert="onImagePicked" />
  </div>
</template>
