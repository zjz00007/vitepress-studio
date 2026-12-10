<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NEmpty, NModal, NRadioGroup, NRadioButton, NSpin, NUpload, createDiscreteApi, type UploadFileInfo } from 'naive-ui'
import { api } from '../api'
import type { ImageCategory, ImageItem } from '../../../shared/types'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
  /** 用户选择插入某张图片（url 为站点引用路径） */
  (e: 'insert', url: string): void
}>()

const { message, dialog } = createDiscreteApi(['message', 'dialog'])

const images = ref<ImageItem[]>([])
const loading = ref(false)
const uploading = ref(false)
/** 当前浏览的分类筛选（同时决定上传目标） */
const filter = ref<'all' | ImageCategory>('all')
/** 下方「预览」按钮打开的图片预览 */
const previewItem = ref<ImageItem | null>(null)

const CATEGORIES: Array<{ value: Exclude<ImageCategory, ''>; label: string }> = [
  { value: 'content', label: '内容图' },
  { value: 'assets', label: '素材' }
]

const filtered = computed(() => {
  if (filter.value === 'all') return images.value
  return images.value.filter((img) => img.category === filter.value)
})

/** 上传目标：选中「内容图/素材」时上传到该分类，否则默认内容图 */
const uploadTarget = computed<Exclude<ImageCategory, ''>>(() =>
  filter.value === 'assets' || filter.value === 'content' ? filter.value : 'content'
)

const uploadTargetHint = computed(() =>
  filter.value === 'assets' || filter.value === 'content' ? '' : '（未选分类时默认为内容图）'
)

watch(
  () => props.show,
  (v) => {
    if (v) void refresh()
  }
)

async function refresh(): Promise<void> {
  loading.value = true
  try {
    const r = await api.listImages()
    images.value = r.images
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    loading.value = false
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatCategory(cat: ImageCategory): string {
  if (cat === 'assets') return '素材'
  if (cat === 'content') return '内容图'
  return '未分类'
}

function formatDate(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ')
}

// ---------- 上传（多选 + 拖拽） ----------

async function uploadFiles(files: File[]): Promise<void> {
  const imgs = files.filter((f) => f.type.startsWith('image/'))
  if (imgs.length === 0) return
  uploading.value = true
  let ok = 0
  try {
    for (const file of imgs) {
      const buf = await file.arrayBuffer()
      let binary = ''
      const bytes = new Uint8Array(buf)
      const chunk = 0x8000
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
      }
      await api.uploadImage({ filename: file.name, data: btoa(binary), category: uploadTarget.value })
      ok++
    }
    const label = CATEGORIES.find((c) => c.value === uploadTarget.value)?.label ?? ''
    message.success(`已上传 ${ok} 张图片到 public/images/${uploadTarget.value}（${label}），文件名已自动重命名`)
    filter.value = uploadTarget.value
    await refresh()
  } catch (e) {
    message.error(`上传失败: ${(e as Error).message}`)
  } finally {
    uploading.value = false
  }
}

function onUploadChange(options: { fileList: UploadFileInfo[] }): void {
  const files = options.fileList.map((f) => f.file).filter((f): f is File => Boolean(f))
  if (files.length > 0) void uploadFiles(files)
}

function onDrop(e: DragEvent): void {
  const files = Array.from(e.dataTransfer?.files ?? [])
  if (files.length > 0) void uploadFiles(files)
}

// ---------- 单张操作 ----------

function insertImage(item: ImageItem): void {
  emit('insert', item.url)
  emit('update:show', false)
}

function openPreview(item: ImageItem): void {
  previewItem.value = item
}

function confirmDelete(item: ImageItem): void {
  dialog.warning({
    title: '删除图片',
    content: `确定删除「${item.name}」吗？删除前会自动备份，可在「备份管理」回滚。若文章仍在引用该图片，请先检查对应页面。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await api.deleteImage({ path: item.path })
        message.success(`已删除 ${item.name}`)
        await refresh()
      } catch (e) {
        message.error(`删除失败: ${(e as Error).message}`)
        return false
      }
    }
  })
}
</script>

<template>
  <NModal
    :show="props.show"
    preset="card"
    title="图片管理"
    style="width: 760px; max-width: 92vw"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div @drop.prevent="onDrop" @dragover.prevent @dragenter.prevent>
      <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 12px">
        <NUpload
          multiple
          :default-upload="false"
          accept="image/*"
          :show-file-list="false"
          @change="onUploadChange"
        >
          <NButton type="primary" size="small" :loading="uploading">上传图片</NButton>
        </NUpload>
        <span style="font-size: 12px; color: #999;width: 260px; text-align: center;">
          {{ uploadTargetHint }}
        </span>
        <div style="flex: 1" />
        <NButton size="small" quaternary @click="refresh">刷新</NButton>
      </div>

      <NRadioGroup v-model:value="filter" size="small" style="margin-bottom: 12px">
        <NRadioButton value="all">全部</NRadioButton>
        <NRadioButton value="content">内容图</NRadioButton>
        <NRadioButton value="assets">素材</NRadioButton>
        <NRadioButton value="">未分类</NRadioButton>
      </NRadioGroup>

      <NSpin :show="loading">
        <NEmpty
          v-if="filtered.length === 0 && !loading"
          :description="filter === 'all' ? 'public/images 下暂无图片，上传或拖入图片开始使用' : '该分类下暂无图片'"
          class="empty-block"
        />
        <div v-else class="gallery gallery--compact">
          <div v-for="img in filtered" :key="img.path" class="gallery-item">
            <button type="button" class="thumb-btn" :title="`点击选中：${img.name}`" @click="insertImage(img)">
              <img :src="api.imageUrl(img.path)" :alt="img.name" loading="lazy" class="thumb-img" />
            </button>
            <div class="meta">
              <div class="name" :title="img.name">{{ img.name }}</div>
              <div class="sub">
                <span class="cat" :class="'cat-' + (img.category || 'none')">{{ formatCategory(img.category) }}</span>
                {{ formatSize(img.size) }}
              </div>
              <div class="ops">
                <NButton size="tiny" @click="openPreview(img)">预览</NButton>
                <NButton size="tiny" type="primary" @click="insertImage(img)">选中</NButton>
                <NButton size="tiny" type="error" tertiary @click="confirmDelete(img)">删除</NButton>
              </div>
            </div>
          </div>
        </div>
      </NSpin>
    </div>
  </NModal>

  <NModal
    :show="!!previewItem"
    preset="card"
    :title="previewItem?.name ?? '图片预览'"
    style="width: auto; max-width: 92vw"
    @update:show="(v: boolean) => { if (!v) previewItem = null }"
  >
    <img
      v-if="previewItem"
      :src="api.imageUrl(previewItem.path)"
      :alt="previewItem.name"
      class="preview-image"
    />
  </NModal>
</template>

<style scoped>
.thumb-btn {
  display: block;
  width: 100%;
  height: 110px;
  padding: 0;
  border: 0;
  background: none;
  overflow: hidden;
  cursor: pointer;
}
.thumb-img {
  width: 100%;
  height: 110px;
  object-fit: cover;
  display: block;
  transition: transform 0.15s;
}
.thumb-btn:hover .thumb-img {
  transform: scale(1.03);
}
.thumb-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}
.preview-image {
  display: block;
  max-width: 76vw;
  max-height: 72vh;
  object-fit: contain;
  margin: 0 auto;
}
.meta {
  padding: 8px;
}
.name {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub {
  font-size: 11px;
  color: var(--text4);
  margin: 2px 0 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.cat {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 8px;
  font-size: 10px;
  line-height: 16px;
  background: var(--border2);
  color: var(--text3);
}
.cat-content {
  background: #e8f3ff;
  color: #1d6fc4;
}
.cat-assets {
  background: var(--primary-soft);
  color: var(--primary-active);
}
.gallery--compact .ops {
  justify-content: flex-start;
}
</style>
