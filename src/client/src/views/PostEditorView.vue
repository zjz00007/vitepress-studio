<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  NAlert,
  NButton,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NSpace,
  createDiscreteApi
} from 'naive-ui'
import FrontmatterPanel from '../components/FrontmatterPanel.vue'
import PublishModal from '../components/PublishModal.vue'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'
import { api } from '../api'
import { onSyncEvent, useStudio, refreshFiles, closePostEditor } from '../store'
import { applyPublishPreview, hasPublishChanges, previewPublish } from '../composables/publishFlow'
import type { PublishPreviewResponse } from '../../../shared/types'

const MarkdownEditor = defineAsyncComponent(() => import('../components/MarkdownEditor.vue'))

const { dialog, message } = createDiscreteApi(['dialog', 'message'])
const studio = useStudio()

interface OpenFile {
  relPath: string
  body: string
  frontmatter: Record<string, unknown>
  hash: string
  savedBody: string
  savedFm: string
  externalChanged: boolean
}

const current = ref<OpenFile | null>(null)
const saving = ref(false)
const propsDrawer = ref(false)

// 编辑 / 沉浸 双模式（切换按钮在顶部编辑条，风格对齐 markdownassistant.com）
const editorMode = ref<'edit' | 'focus'>('edit')

const isDirty = computed(() => {
  if (!current.value) return false
  return (
    current.value.body !== current.value.savedBody ||
    JSON.stringify(current.value.frontmatter) !== current.value.savedFm
  )
})

async function doOpen(relPath: string): Promise<void> {
  try {
    const r = await api.readMarkdown(relPath)
    current.value = {
      relPath: r.relPath,
      body: r.body,
      frontmatter: r.frontmatter,
      hash: r.hash,
      savedBody: r.body,
      savedFm: JSON.stringify(r.frontmatter),
      externalChanged: false
    }
  } catch (e) {
    message.error((e as Error).message)
  }
}

onMounted(() => {
  if (studio.editingPath) void doOpen(studio.editingPath)
})

/** 返回文章列表：有未保存修改时二次确认 */
function backToList(): void {
  if (isDirty.value) {
    dialog.warning({
      title: '有未保存的修改',
      content: `当前 ${current.value?.relPath} 有未保存修改，返回列表将丢失。是否继续？`,
      positiveText: '丢弃并返回',
      negativeText: '留在编辑页',
      onPositiveClick: () => {
        current.value = null
        closePostEditor()
      }
    })
    return
  }
  closePostEditor()
}

function onBodyChange(v: string): void {
  if (!current.value) return
  current.value.body = v
}

async function save(): Promise<void> {
  if (!current.value || !isDirty.value) return
  saving.value = true
  try {
    const res = await api.saveMarkdown({
      relPath: current.value.relPath,
      body: current.value.body,
      frontmatter: JSON.parse(JSON.stringify(current.value.frontmatter)),
      baseHash: current.value.hash
    })
    current.value.hash = res.hash
    current.value.savedBody = current.value.body
    current.value.savedFm = JSON.stringify(current.value.frontmatter)
    current.value.externalChanged = false
    message.success('已保存')
    // 保存成功后自动检测是否需要发布到栏目（不适用时静默跳过）
    void tryPublish()
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    saving.value = false
  }
}

// ---------- 栏目发布（保存后一键确认） ----------

const publishState = ref<{
  show: boolean
  preview: PublishPreviewResponse | null
  publishing: boolean
}>({ show: false, preview: null, publishing: false })

// 用户主动取消发布弹窗时给出提示（确认成功路径会先清空 preview，不会触发）
watch(
  () => publishState.value.show,
  (v, old) => {
    if (old && !v && publishState.value.preview) {
      message.info('已取消发布；下次保存该文档时会再次提示', { duration: 5000 })
    }
  }
)

/** 发布预览 + 弹窗。保存成功后自动调用，不适用的场景静默跳过 */
async function tryPublish(): Promise<void> {
  if (!current.value) return
  try {
    const preview = await previewPublish(current.value.relPath)
    if (!hasPublishChanges(preview)) return
    publishState.value = { show: true, preview, publishing: false }
  } catch {
    // 静默：发布预览失败不打断正常保存流程
  }
}

async function confirmPublish(): Promise<void> {
  const pv = publishState.value.preview
  if (!pv || !current.value) return
  publishState.value.publishing = true
  try {
    const result = await applyPublishPreview(current.value.relPath, pv)
    publishState.value = { show: false, preview: null, publishing: false }
    message.success(result.message, { duration: 6000 })
    if (result.warning) message.warning(result.warning, { duration: 8000 })
    await refreshFiles()
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    publishState.value.publishing = false
  }
}

/** 外部修改冲突时：以磁盘内容覆盖本地（放弃本地修改） */
async function reloadCurrent(): Promise<void> {
  if (!current.value) return
  const p = current.value.relPath
  current.value = null
  await doOpen(p)
}

function overwriteExternal(): void {
  dialog.warning({
    title: '覆盖外部修改？',
    content: '文件在磁盘上已被外部修改。覆盖将以你当前的编辑内容写入（可从备份回滚）。',
    positiveText: '覆盖保存',
    negativeText: '取消',
    onPositiveClick: async () => {
      if (!current.value) return
      try {
        // 先读取服务器最新 hash 作为 baseHash 再保存，实现覆盖
        const latest = await api.readMarkdown(current.value.relPath)
        current.value.hash = latest.hash
        await save()
      } catch (e) {
        message.error((e as Error).message)
      }
    }
  })
}

// ---------- SSE：外部修改检测 ----------

const offSync = onSyncEvent(async (type) => {
  if (type !== 'file-changed' || !current.value || saving.value) return
  try {
    // 延迟读取，等待 awaitWriteFinish 推送与磁盘写入稳定
    await new Promise((r) => setTimeout(r, 600))
    const latest = await api.readMarkdown(current.value.relPath)
    if (latest.hash !== current.value.hash) {
      if (!isDirty.value) {
        // 本地无修改，静默加载最新内容
        current.value.body = latest.body
        current.value.frontmatter = latest.frontmatter
        current.value.hash = latest.hash
        current.value.savedBody = latest.body
        current.value.savedFm = JSON.stringify(latest.frontmatter)
      } else {
        current.value.externalChanged = true
      }
    }
  } catch { /* 文件可能被删除 */ }
})
onUnmounted(() => offSync())
</script>

<template>
  <div class="editor-root">
    <NEmpty
      v-if="!current"
      description="没有正在编辑的文章"
      style="margin-top: 120px"
    >
      <NButton size="small" @click="closePostEditor">返回文章列表</NButton>
    </NEmpty>
    <template v-else>
      <!-- 编辑器工具条（原型 editor-bar；markdown 编辑页不再显示面包屑 .crumb 行） -->
      <div class="editor-bar">
        <NButton size="small" quaternary @click="backToList">‹ 返回列表</NButton>
        <span class="tag" :class="isDirty ? 'orange' : 'green'">{{ isDirty ? '未保存' : '已保存' }}</span>
        <div class="spacer" />
        <div class="mode-switch" role="group" aria-label="编辑器模式">
          <button
            type="button"
            :class="{ active: editorMode === 'edit' }"
            :aria-pressed="editorMode === 'edit'"
            @click="editorMode = 'edit'"
          >
            编辑
          </button>
          <button
            type="button"
            :class="{ active: editorMode === 'focus' }"
            :aria-pressed="editorMode === 'focus'"
            @click="editorMode = 'focus'"
          >
            沉浸
          </button>
        </div>
        <NButton size="small" @click="propsDrawer = true">页面属性</NButton>
        <NButton size="small" type="primary" :disabled="!isDirty" :loading="saving" @click="save">
          保存文档
        </NButton>
      </div>

      <NAlert v-if="current.externalChanged" type="warning" title="文件已被外部修改" style="margin-bottom: 10px">
        <NSpace>
          <NButton size="small" @click="overwriteExternal">覆盖外部修改</NButton>
          <NButton size="small" @click="reloadCurrent">放弃本地修改并重新加载</NButton>
        </NSpace>
      </NAlert>

      <!-- 全页编辑器（卡片化容器） -->
      <div class="editor-area">
        <MarkdownEditor
          v-model:mode="editorMode"
          :value="current.body"
          :show-mode-switch="false"
          @update:value="onBodyChange"
        />
      </div>
    </template>

    <!-- 页面属性抽屉 -->
    <NDrawer v-model:show="propsDrawer" :width="420" placement="right">
      <NDrawerContent title="页面属性（Frontmatter）" closable>
        <template v-if="current">
          <FrontmatterPanel :frontmatter="current.frontmatter" />
        </template>
      </NDrawerContent>
    </NDrawer>

    <!-- 栏目发布确认弹窗 -->
    <PublishModal
      v-model:show="publishState.show"
      :preview="publishState.preview"
      :publishing="publishState.publishing"
      @confirm="confirmPublish"
    />

    <!-- 发布流程产生的待保存侧边栏配置 -->
    <ConfigSaveBar dirty-only />
  </div>
</template>

<style scoped>
.editor-root {
  /* 高度沾满页面剩余空间：由父级 .app-main.app-main--fill(flex column) + flex:1 撑满 */
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.editor-area{
  border-radius: 7px;
}
.editor-area :deep(.cm-editor) {
  flex: 1;
  min-height: 0;
}
.editor-area :deep(.cm-scroller) {
  overflow: auto;
}
</style>
