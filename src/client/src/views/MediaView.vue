<script setup lang="ts">
import { onMounted } from 'vue'
import { NButton, NEmpty, NImage, NInput, NSpin, NUpload } from 'naive-ui'
import { api } from '../api'
import { IMAGE_CATEGORIES as CATEGORIES, useImageLibrary } from '../composables/useImageLibrary'
import type { ImageCategory } from '../../../shared/types'

/** 上传图标（与原型 i-upload 同源） */
const uploadIcon =
  '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>'
/** 搜索图标（与原型 i-search 同源） */
const searchIcon = '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>'

// 上传 / 过滤 / 删除逻辑与图片库弹窗同源，见 composables/useImageLibrary.ts
const {
  images,
  loading,
  uploading,
  filter,
  keyword,
  filtered,
  countOf,
  refresh,
  formatSize,
  formatDate,
  onUploadChange,
  onDrop,
  copyPath,
  confirmDelete
} = useImageLibrary({ focusCategoryOnUpload: true })

onMounted(refresh)
</script>

<template>
  <div>
    <!-- 页头：与原型 media 页一致，上传图片按钮位于右上角 page-actions -->
    <div class="page-head">
      <div>
        <div class="page-title">媒体资源</div>
        <div class="page-desc">统一管理站点图片，支持分类与引用路径复制</div>
      </div>
      <div class="page-actions">
        <NUpload
          multiple
          :default-upload="false"
          accept="image/*"
          :show-file-list="false"
          @change="onUploadChange"
        >
          <NButton type="primary" size="small" :loading="uploading">
            <svg class="icon" viewBox="0 0 24 24" v-html="uploadIcon" />上传图片
          </NButton>
        </NUpload>
      </div>
    </div>

    <div class="card">
      <div class="toolbar" style="margin-bottom: 14px">
        <div class="segmented">
          <button
            v-for="c in [{ value: 'all', label: '全部' }, ...CATEGORIES.map((x) => ({ value: x.value, label: x.label })), { value: '', label: '未分类' }]"
            :key="c.value"
            type="button"
            class="seg"
            :class="{ active: filter === c.value }"
            @click="filter = (c.value || '') as ImageCategory | 'all'"
          >
            {{ c.label }} {{ countOf(c.value as 'all' | ImageCategory) }}
          </button>
        </div>
        <div class="spacer" />
        <div class="search-field" style="width: 220px">
          <svg class="icon" viewBox="0 0 24 24" v-html="searchIcon" />
          <NInput v-model:value="keyword" size="small" placeholder="搜索文件名" clearable />
        </div>
      </div>

      <NUpload
        class="dropzone-upload"
        multiple
        :default-upload="false"
        accept="image/*"
        :show-file-list="false"
        @change="onUploadChange"
      >
        <div class="dropzone" @drop.prevent="onDrop" @dragover.prevent @dragenter.prevent>
          <svg class="icon dropzone-icon" viewBox="0 0 24 24" v-html="uploadIcon" />
          <div class="dropzone-title">拖拽图片到此处，或点击上传</div>
          <div class="dropzone-sub">支持 JPG / PNG / GIF / SVG，文件名自动重命名</div>
        </div>
      </NUpload>
    </div>

    <NSpin :show="loading">
      <NEmpty
        v-if="filtered.length === 0 && !loading"
        :description="images.length === 0 ? 'public/images 下暂无图片，上传或拖入图片开始使用' : '没有匹配的图片'"
        class="empty-block"
      />
      <div v-else class="gallery">
        <div v-for="img in filtered" :key="img.path" class="gallery-item">
          <div class="gallery-thumb">
            <NImage
              :src="api.imageUrl(img.path)"
              :alt="img.name"
              object-fit="cover"
              lazy
              class="gallery-image"
            />
          </div>
          <div class="gallery-meta">
            <div class="gallery-name" :title="img.name">{{ img.name }}</div>
            <div class="gallery-sub">
              <span class="tag" :class="img.category === 'assets' ? 'green' : img.category === 'content' ? 'blue' : 'gray'">
                {{ img.category === 'assets' ? '素材' : img.category === 'content' ? '内容图' : '未分类' }}
              </span>
              {{ formatSize(img.size) }} · {{ formatDate(img.mtime) }}
            </div>
            <div class="gallery-ops">
              <NButton size="tiny" type="primary" @click="copyPath(img)">复制路径</NButton>
              <NButton size="tiny" type="error" tertiary @click="confirmDelete(img)">删除</NButton>
            </div>
          </div>
        </div>
      </div>
    </NSpin>
  </div>
</template>

<style scoped>
/* NUpload 默认 trigger 为 inline-block，会按内容收缩；拖拽区需撑满卡片宽度 */
.dropzone-upload :deep(.n-upload-trigger) {
  display: block;
  width: 100%;
}
/* NImage 默认按图片自然尺寸渲染，缩略图需显式约束，避免画廊里的图片被放大 */
.gallery-image {
  width: 100%;
  height: 110px;
  display: block;
}
.gallery-image :deep(img) {
  width: 100%;
  height: 110px;
  object-fit: cover;
  display: block;
}
</style>
