<script setup lang="ts">
import { onMounted, ref, computed } from 'vue'
import { NButton, NEmpty, NImage, NInput, NSpin, NUpload } from 'naive-ui'
import { api } from '../api'
import MediaStorageSettings from '../components/MediaStorageSettings.vue'
import { IMAGE_CATEGORIES as CATEGORIES, useImageLibrary } from '../composables/useImageLibrary'
import { useStudio } from '../store'
import type { ImageCategory } from '../../../shared/types'

/** 上传图标（与原型 i-upload 同源） */
const uploadIcon =
  '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>'
/** 搜索图标（与原型 i-search 同源） */
const searchIcon = '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>'
/** 设置图标（与侧栏「站点配置」齿轮同源） */
const settingsIcon =
  '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v0a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15z"/>'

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

const showStorage = ref(false)
const studio = useStudio()
/** 存储设置属于管理员（服务端模式）；本地模式没有账号，直接可用 */
const canManageStorage = computed(
  () => !studio.authEnabled || studio.authUser?.role === 'admin'
)

onMounted(refresh)
</script>

<template>
  <div>
    <!-- 页头：标题与说明；上传/存储设置按钮放在工具栏搜索框右侧 -->
    <div class="page-head">
      <div>
        <div class="page-title">媒体资源</div>
        <div class="page-desc">统一管理站点图片，支持分类与引用路径复制</div>
      </div>
    </div>

    <div class="card">
      <div class="toolbar media-toolbar" style="margin-bottom: 14px">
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
        <div class="media-toolbar-actions">
          <NUpload
            multiple
            :default-upload="false"
            accept="image/*"
            :show-file-list="false"
            @change="onUploadChange"
          >
            <NButton type="primary" size="small" :loading="uploading">
              <template #icon>
                <svg class="icon" viewBox="0 0 24 24" v-html="uploadIcon" />
              </template>
              上传图片
            </NButton>
          </NUpload>
          <NButton
            v-if="canManageStorage"
            size="small"
            type="primary"
            secondary
            class="storage-settings-btn"
            @click="showStorage = true"
          >
            <template #icon>
              <svg class="icon" viewBox="0 0 24 24" v-html="settingsIcon" />
            </template>
            存储设置
          </NButton>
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
        :description="images.length === 0 ? '当前存储中暂无图片，上传或拖入图片开始使用' : '没有匹配的图片'"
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
            <!-- <div class="gallery-name" :title="img.name">{{ img.name }}</div> -->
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

    <MediaStorageSettings v-model:show="showStorage" @changed="refresh" />
  </div>
</template>

<style scoped>
/* 搜索框右侧的操作按钮组 */
.media-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.media-toolbar :deep(.n-button .icon) {
  width: 15px;
  height: 15px;
}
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
