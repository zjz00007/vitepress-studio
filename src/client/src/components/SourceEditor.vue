<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorView, basicSetup } from 'codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { css } from '@codemirror/lang-css'
import { createDiscreteApi } from 'naive-ui'
import { api } from '../api'

/**
 * 轻量 CodeMirror 源码编辑器：
 * - markdown：MarkdownEditor 的 simple 模式（index.md 等内容全在 frontmatter 的文件）
 * - css：主题管理的「自定义 CSS」编辑器
 */
const props = defineProps<{
  value: string
  readOnly?: boolean
  language?: 'markdown' | 'css'
}>()

const emit = defineEmits<{
  (e: 'update:value', v: string): void
}>()

const { message } = createDiscreteApi(['message'])

const container = ref<HTMLDivElement | null>(null)
let view: EditorView | null = null
let applyingExternal = false

onMounted(() => {
  if (!container.value) return
  view = new EditorView({
    parent: container.value,
    doc: props.value,
    extensions: [
      basicSetup,
      props.language === 'css' ? css() : markdown(),
      EditorView.lineWrapping,
      EditorView.editable.of(!props.readOnly),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !applyingExternal) {
          emit('update:value', update.state.doc.toString())
        }
      }),
      ...(props.language === 'css' ? [] : [imagePasteHandler()])
    ]
  })
})

onBeforeUnmount(() => {
  view?.destroy()
})

watch(
  () => props.value,
  (next) => {
    if (!view) return
    const current = view.state.doc.toString()
    if (next !== current) {
      applyingExternal = true
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next }
      })
      applyingExternal = false
    }
  }
)

// ---------- 图片粘贴 / 拖拽上传 ----------

function imagePasteHandler(): import('@codemirror/view').Extension {
  return EditorView.domEventHandlers({
    paste: (event: ClipboardEvent, v: EditorView) => {
      const items = event.clipboardData?.items ?? []
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          event.preventDefault()
          const file = item.getAsFile()
          if (file) void uploadAndInsert(file, v)
          return true
        }
      }
      return false
    },
    drop: (event: DragEvent, v: EditorView) => {
      const files = event.dataTransfer?.files
      if (files && files.length === 1 && files[0].type.startsWith('image/')) {
        event.preventDefault()
        void uploadAndInsert(files[0], v)
        return true
      }
      return false
    }
  })
}

async function uploadAndInsert(file: File, v: EditorView): Promise<void> {
  message.loading({ content: `上传 ${file.name} 中…`, duration: 0, key: 'upload' })
  try {
    const buf = await file.arrayBuffer()
    let binary = ''
    const bytes = new Uint8Array(buf)
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
    }
    const res = await api.uploadImage({ filename: file.name, data: btoa(binary) })
    v.dispatch(v.state.replaceSelection(`![${file.name}](${res.url})`))
    message.success({ content: '图片已保存到 public/images', key: 'upload', duration: 2500 })
  } catch (e) {
    message.error({ content: `上传失败: ${(e as Error).message}`, key: 'upload', duration: 3000 })
  }
}

defineExpose({ focus: () => view?.focus() })
</script>

<template>
  <div ref="container" class="se-host" />
</template>

<style scoped>
.se-host {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.se-host :deep(.cm-editor) {
  height: 100%;
}
.se-host :deep(.cm-scroller) {
  font-family: 'Cascadia Code', Consolas, 'Courier New', monospace;
  font-size: 15px;
}
.se-host :deep(.cm-content) {
  padding: 14px 0;
}
</style>
