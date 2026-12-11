import { computed, ref } from 'vue'
import { createDiscreteApi, type UploadFileInfo } from 'naive-ui'
import { api } from '../api'
import type { ImageCategory, ImageItem } from '../../../shared/types'

/** 图片分类（上传目标 + 画廊筛选共用） */
export const IMAGE_CATEGORIES: Array<{ value: Exclude<ImageCategory, ''>; label: string }> = [
  { value: 'content', label: '内容图' },
  { value: 'assets', label: '素材' }
]

export interface UseImageLibraryOptions {
  /**
   * 上传成功后自动切到目标分类。
   * 媒体资源整页需要（刚上传的图应该出现在眼前）；图片库弹窗保持用户当前筛选。
   */
  focusCategoryOnUpload?: boolean
}

/**
 * 图片库共享逻辑：媒体资源整页（MediaView）与图片库弹窗（ImageManagerModal）同源。
 * 两处此前各写了一套上传 / 过滤 / 删除 / 格式化逻辑，容易改一处漏一处。
 */
export function useImageLibrary(options: UseImageLibraryOptions = {}) {
  const { message, dialog } = createDiscreteApi(['message', 'dialog'])

  const images = ref<ImageItem[]>([])
  const loading = ref(false)
  const uploading = ref(false)
  /** 当前浏览的分类筛选（同时决定上传目标） */
  const filter = ref<'all' | ImageCategory>('all')
  const keyword = ref('')

  const filtered = computed(() => {
    let list = images.value
    if (filter.value !== 'all') list = list.filter((img) => img.category === filter.value)
    const kw = keyword.value.trim().toLowerCase()
    if (kw) list = list.filter((img) => img.name.toLowerCase().includes(kw))
    return list
  })

  /** 各分类数量一次算好；模板分段按钮直接查表，避免每个 tab 各扫一遍全量 */
  const counts = computed<Record<'all' | ImageCategory, number>>(() => {
    const out = { all: images.value.length, assets: 0, content: 0, '': 0 } as Record<
      'all' | ImageCategory,
      number
    >
    for (const img of images.value) out[img.category] += 1
    return out
  })

  function countOf(cat: 'all' | ImageCategory): number {
    return counts.value[cat] ?? 0
  }

  /** 上传目标：选中「内容图/素材」时上传到该分类，否则默认内容图 */
  const uploadTarget = computed<Exclude<ImageCategory, ''>>(() =>
    filter.value === 'assets' || filter.value === 'content' ? filter.value : 'content'
  )

  const uploadTargetHint = computed(() =>
    filter.value === 'assets' || filter.value === 'content' ? '' : '（未选分类时默认为内容图）'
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

  function formatDate(iso: string): string {
    return iso.slice(0, 16).replace('T', ' ')
  }

  function formatCategory(cat: ImageCategory): string {
    if (cat === 'assets') return '素材'
    if (cat === 'content') return '内容图'
    return '未分类'
  }

  async function fileToBase64(file: File): Promise<string> {
    const buf = await file.arrayBuffer()
    let binary = ''
    const bytes = new Uint8Array(buf)
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
    }
    return btoa(binary)
  }

  // ---------- 上传（多选 + 拖拽） ----------

  async function uploadFiles(files: File[]): Promise<void> {
    const imgs = files.filter((f) => f.type.startsWith('image/'))
    if (imgs.length === 0) return
    uploading.value = true
    let ok = 0
    try {
      for (const file of imgs) {
        const data = await fileToBase64(file)
        await api.uploadImage({ filename: file.name, data, category: uploadTarget.value })
        ok++
      }
      const label = IMAGE_CATEGORIES.find((c) => c.value === uploadTarget.value)?.label ?? ''
      message.success(
        `已上传 ${ok} 张图片到 public/images/${uploadTarget.value}（${label}），文件名已自动重命名`
      )
      if (options.focusCategoryOnUpload) filter.value = uploadTarget.value
      await refresh()
    } catch (e) {
      message.error(`上传失败: ${(e as Error).message}`)
    } finally {
      uploading.value = false
    }
  }

  function onUploadChange(payload: { fileList: UploadFileInfo[] }): void {
    const files = payload.fileList.map((f) => f.file).filter((f): f is File => Boolean(f))
    if (files.length > 0) void uploadFiles(files)
  }

  function onDrop(e: DragEvent): void {
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length > 0) void uploadFiles(files)
  }

  // ---------- 单张操作 ----------

  async function copyPath(item: ImageItem): Promise<void> {
    try {
      await navigator.clipboard.writeText(item.url)
      message.success(`已复制引用路径: ${item.url}`)
    } catch {
      message.error('复制失败，请手动复制: ' + item.url)
    }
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

  return {
    images,
    loading,
    uploading,
    filter,
    keyword,
    filtered,
    counts,
    countOf,
    uploadTarget,
    uploadTargetHint,
    refresh,
    formatSize,
    formatDate,
    formatCategory,
    uploadFiles,
    onUploadChange,
    onDrop,
    copyPath,
    confirmDelete
  }
}
