<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Vditor from 'vditor'
import 'vditor/dist/index.css'
import { createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import ImageManagerModal from './ImageManagerModal.vue'

// 纯源码模式（CodeMirror）与 Vditor 分开加载，打开编辑器时不必同时下载两套引擎。
const SourceEditor = defineAsyncComponent(() => import('./SourceEditor.vue'))

/**
 * Markdown 编辑器（Vditor 引擎，风格对齐 markdownassistant.com）：
 * - 编辑模式 = Vditor sv 分屏（左源码 + 右实时预览）
 * - 沉浸模式 = Vditor ir 即时渲染（所见即所得，全宽专注写作）
 * - simple 模式 = SourceEditor（CodeMirror 纯源码，用于 frontmatter 文件）
 * 懒加载资源（lute/i18n/katex/mermaid 等）经 copy-vditor.mjs 自托管在 /vditor。
 */
const props = defineProps<{
  value: string
  readOnly?: boolean
  /**
   * 纯源码模式：只保留源码编辑区，隐藏工具栏与预览。
   * 用于 index.md 这类「内容全在 frontmatter、布局由 VitePress 特殊渲染」的文件。
   */
  simple?: boolean
  /** 编辑器内是否渲染模式切换（父组件可用 v-model:mode 自行承载切换按钮） */
  showModeSwitch?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:value', v: string): void
}>()

// ---------- 编辑 / 沉浸 双模式 ----------

type EditorMode = 'edit' | 'focus'
const mode = defineModel<EditorMode>('mode', { default: 'edit' })

const { message } = createDiscreteApi(['message'])

const host = ref<HTMLDivElement | null>(null)
let vditor: Vditor | null = null
let ready = false

// ---------- 工具栏（对齐参考站：常用语法 + 图片上传 + 公式/Mermaid） ----------

// 工具栏只保留 Vditor 内置按钮；末尾的 分隔线/行内公式/公式块/Mermaid 已移除（懂的人直接写语法或粘贴）
const toolbar: string[] = [
  'headings',
  'bold',
  'italic',
  'strike',
  '|',
  'check',
  'list',
  'ordered-list',
  '|',
  'code',
  'inline-code',
  'link',
  'table',
  'upload'
]

// ---------- 初始化 / 销毁（切换模式需以新 mode 重建实例） ----------

function initVditor(): void {
  if (!host.value) return
  ready = false
  vditor?.destroy()
  vditor = new Vditor(host.value, {
    mode: mode.value === 'focus' ? 'ir' : 'sv',
    value: props.value,
    lang: 'zh_CN',
    cdn: '/vditor',
    cache: { enable: false },
    height: '100%',
    minHeight: 200,
    theme: { current: 'classic' },
    toolbar,
    preview: { delay: 200, maxWidth: 1400, actions: [] },
    upload: {
      accept: 'image/*',
      handler: async (files) => {
        for (const file of files) {
          try {
            const res = await uploadFile(file)
            vditor?.insertValue(`![${file.name}](${res.url})`)
            message.success({ content: '图片已保存到 public/images', duration: 2500 })
          } catch (e) {
            message.error(`上传失败: ${(e as Error).message}`)
          }
        }
        return null
      }
    },
    input: (v) => emit('update:value', v),
    after: () => {
      ready = true
      if (props.readOnly) vditor?.disabled()
    }
  })
}

onMounted(() => {
  if (!props.simple) initVditor()
})

onBeforeUnmount(() => {
  vditor?.destroy()
  vditor = null
})

// 模式切换：destroy + 以新 mode 重建（Vditor 不支持运行时切换 mode）
watch(mode, () => {
  if (!props.simple) initVditor()
})

// 外部内容变更（SSE 加载、切文件）时同步进编辑器
watch(
  () => props.value,
  (next) => {
    if (!props.simple && ready && vditor && next !== vditor.getValue()) {
      vditor.setValue(next)
    }
  }
)

// ---------- 图片上传（base64 → public/images，粘贴/拖拽/工具栏共用） ----------

async function uploadFile(file: File): Promise<{ url: string }> {
  const buf = await file.arrayBuffer()
  let binary = ''
  const bytes = new Uint8Array(buf)
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return api.uploadImage({ filename: file.name, data: btoa(binary) })
}

// ---------- 图片画廊 ----------

const imgMgrShow = ref(false)
function openImageManager(): void {
  imgMgrShow.value = true
}
function onGalleryInsert(url: string): void {
  vditor?.insertValue(`![图片](${url})`)
}

defineExpose({
  insertAtCursor: (text: string) => vditor?.insertValue(text),
  openImageManager,
  focus: () => vditor?.focus()
})

// ---------- 状态栏统计 ----------

const stats = computed(() => {
  const text = props.value
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length
  const words = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/\S+/g) ?? []).length
  return {
    words: cjk + words,
    chars: text.length,
    lines: text === '' ? 1 : text.split('\n').length
  }
})
</script>

<template>
  <div class="editor-root" :class="{ simple }">
    <SourceEditor v-if="simple" :value="value" @update:value="emit('update:value', $event)" />
    <div v-else ref="host" class="vditor-host" />

    <div class="statusbar">
      <span>{{ stats.words }} 字 · {{ stats.chars }} 字符 · {{ stats.lines }} 行</span>
      <span v-if="!simple" class="status-note">
        {{ mode === 'focus' ? '沉浸模式 · 所见即所得' : '编辑器内预览仅为写作辅助，最终效果以「预览」页为准' }}
      </span>
      <span v-else class="status-note">直接编辑完整文件（含 frontmatter），保存后生效</span>
    </div>

    <ImageManagerModal v-model:show="imgMgrShow" @insert="onGalleryInsert" />
  </div>
</template>

<style scoped>
.editor-root {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
}
.vditor-host {
  flex: 1;
  min-height: 0;
}
/* .vditor 即宿主 .vditor-host 本身：去掉 Vditor 自带的 1px solid var(--border-color) 边框 */
.vditor-host.vditor {
  border: none;
  border-radius: 0;
}
/* 左侧编辑框 .vditor-sv 与沉浸模式编辑框 .vditor-ir：默认白、点击(:focus)后也保持白色
   （覆盖 Vditor 的 .vditor-sv:focus { background-color: var(--textarea-background-color) }） */
.vditor-host :deep(.vditor-sv),
.vditor-host :deep(.vditor-sv:focus),
.vditor-host :deep(.vditor-ir),
.vditor-host :deep(.vditor-ir:focus) {
  background-color: #fff;
}
.vditor-host :deep(.vditor-toolbar) {
  background: var(--soft);
  border-bottom: 1px solid var(--border);
}
/* 去除预览区顶部的操作行（Desktop/Tablet/Mobile/Wechat/Zhihu） */
.vditor-host :deep(.vditor-preview__action) {
  display: none;
}
/* 工具图标间距加大 + 触屏更易点击 */
.vditor-host :deep(.vditor-toolbar__item) {
  margin: 0 3px;
}
.vditor-host :deep(.vditor-toolbar__item button) {
  min-width: 28px;
  height: 32px;
}
/* 分段线 .vditor-toolbar__divider：flex 居中（不再用 float，不裁 margin-top） */
.vditor-host :deep(.vditor-toolbar) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
}
.vditor-host :deep(.vditor-toolbar__item) {
  float: none;
}
.vditor-host :deep(.vditor-toolbar__divider) {
  float: none;
  height: 16px;
  margin: 0 5px;
}
/* tooltip（n/ne/nw 默认向上）改为向下弹出，避免被上方元素 / overflow 裁剪 */
.vditor-host :deep(.vditor-toolbar .vditor-tooltipped__n::after),
.vditor-host :deep(.vditor-toolbar .vditor-tooltipped__ne::after),
.vditor-host :deep(.vditor-toolbar .vditor-tooltipped__nw::after) {
  bottom: auto;
  top: 100%;
  margin-bottom: 0;
  margin-top: 5px;
}
.vditor-host :deep(.vditor-toolbar .vditor-tooltipped__n::before),
.vditor-host :deep(.vditor-toolbar .vditor-tooltipped__ne::before),
.vditor-host :deep(.vditor-toolbar .vditor-tooltipped__nw::before) {
  top: auto;
  bottom: -5px;
  border-top-color: transparent;
  border-bottom-color: #3b3e43;
}
.statusbar {
  display: flex;
  align-items: center;
  padding: 4px 12px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--text3);
}
.status-note {
  margin-left: auto;
  color: var(--text4);
}
</style>
