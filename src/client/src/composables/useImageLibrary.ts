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

  // ---------- 上传前归一化（长边 ≤1920、>1.5MB 才重编码） ----------

  /** 展示图上限：再大对文档站没有意义，只会拖慢 LCP */
  const MAX_EDGE = 1920
  const MAX_BYTES = 1.5 * 1024 * 1024
  /** 超过这个体积先劝用户自己处理，避免 canvas 解码把浏览器内存打满 */
  const MAX_INPUT_BYTES = 25 * 1024 * 1024
  /** 矢量 / 动画 / 图标不做 canvas 重编码（会丢矢量、丢动画、丢多尺寸） */
  const SKIP_COMPRESS = new Set(['image/svg+xml', 'image/gif', 'image/x-icon', 'image/vnd.microsoft.icon'])

  async function blobToBase64(blob: Blob): Promise<string> {
    const buf = await blob.arrayBuffer()
    let binary = ''
    const bytes = new Uint8Array(buf)
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
    }
    return btoa(binary)
  }

  let webpEncode: boolean | null = null
  /** 浏览器是否支持 canvas 编码 WebP（一次探测，结果缓存） */
  function canEncodeWebp(): boolean {
    if (webpEncode !== null) return webpEncode
    try {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      webpEncode = canvas.toDataURL('image/webp').startsWith('data:image/webp')
    } catch {
      webpEncode = false
    }
    return webpEncode
  }

  function pickEncodeFormat(type: string): { mime: string; ext: string; quality: number } | null {
    if (type === 'image/png') {
      // PNG 可能带透明：优先 WebP（保留 alpha）；不支持编码就保持原图，绝不转 JPEG（透明会变黑）
      return canEncodeWebp() ? { mime: 'image/webp', ext: '.webp', quality: 0.85 } : null
    }
    if (canEncodeWebp()) return { mime: 'image/webp', ext: '.webp', quality: 0.82 }
    return { mime: 'image/jpeg', ext: '.jpg', quality: 0.82 }
  }

  function replaceExt(name: string, ext: string): string {
    const dot = name.lastIndexOf('.')
    return (dot > 0 ? name.slice(0, dot) : name) + ext
  }

  function loadImage(file: File): Promise<HTMLImageElement> {
    const url = URL.createObjectURL(file)
    const img = new Image()
    return new Promise((resolve, reject) => {
      const done = (): void => URL.revokeObjectURL(url)
      img.onload = () => {
        done()
        resolve(img)
      }
      img.onerror = () => {
        done()
        reject(new Error('无法读取图片内容'))
      }
      img.src = url
    })
  }

  function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
  }

  interface PreparedImage {
    filename: string
    data: string
    originalBytes: number
    bytes: number
  }

  async function prepareImage(file: File): Promise<PreparedImage> {
    const skip = SKIP_COMPRESS.has(file.type)
    if (file.size > MAX_INPUT_BYTES || (skip && file.size > 12 * 1024 * 1024)) {
      throw new Error(`图片过大（${(file.size / 1024 / 1024).toFixed(1)} MB），请先压缩后再上传`)
    }

    const asOriginal = async (): Promise<PreparedImage> => ({
      filename: file.name,
      data: await blobToBase64(file),
      originalBytes: file.size,
      bytes: file.size
    })

    if (skip) return asOriginal()

    const img = await loadImage(file)
    const w = img.naturalWidth
    const h = img.naturalHeight
    const scale = Math.min(1, MAX_EDGE / Math.max(w, h))
    if (!w || !h || (scale === 1 && file.size <= MAX_BYTES)) return asOriginal()

    const format = pickEncodeFormat(file.type)
    if (!format) return asOriginal()

    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return asOriginal()
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

    const blob = await canvasToBlob(canvas, format.mime, format.quality)
    // 压完反而更大就保留原图（小图重编码很常见）
    if (!blob || blob.size >= file.size) return asOriginal()
    return {
      filename: replaceExt(file.name, format.ext),
      data: await blobToBase64(blob),
      originalBytes: file.size,
      bytes: blob.size
    }
  }

  // ---------- 上传（多选 + 拖拽） ----------

  async function uploadFiles(files: File[]): Promise<void> {
    const imgs = files.filter((f) => f.type.startsWith('image/'))
    if (imgs.length === 0) return
    uploading.value = true
    let ok = 0
    let originalBytes = 0
    let savedBytes = 0
    let compressed = 0
    const failures: string[] = []
    try {
      for (const file of imgs) {
        try {
          const prepared = await prepareImage(file)
          await api.uploadImage({
            filename: prepared.filename,
            data: prepared.data,
            category: uploadTarget.value
          })
          ok++
          originalBytes += prepared.originalBytes
          savedBytes += prepared.bytes
          if (prepared.bytes < prepared.originalBytes) compressed++
        } catch (e) {
          // 单张失败不拖累整批：收集起来最后一起提示
          failures.push(`${file.name}：${(e as Error).message}`)
        }
      }
      if (ok > 0) {
        const label = IMAGE_CATEGORIES.find((c) => c.value === uploadTarget.value)?.label ?? ''
        const saving =
          compressed > 0
            ? `，${compressed} 张已压缩 ${formatSize(originalBytes)} → ${formatSize(savedBytes)}`
            : ''
        message.success(
          `已上传 ${ok} 张图片（${label}）${saving}，文件名已自动重命名`
        )
        if (options.focusCategoryOnUpload) filter.value = uploadTarget.value
        await refresh()
      }
      if (failures.length > 0) message.error(`部分图片上传失败：${failures.join('；')}`)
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
      content: `确定删除「${item.name}」吗？本地存储会先备份，可在「备份管理」回滚；云端存储会直接删除，无法恢复。若文章仍在引用该图片，请先检查对应页面。`,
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
