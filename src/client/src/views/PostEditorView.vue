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
import { api, ApiError } from '../api'
import { onSyncEvent, useStudio, cleanConfig, markDirty, onSaved, refreshFiles, closePostEditor } from '../store'
import type { SidebarItem, PublishPreviewResponse } from '../../../shared/types'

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

/** 读取客户端当前侧边栏中某前缀的条目（不改动 store，可能含未保存修改） */
function clientSidebarFor(prefix: string): SidebarItem[] {
  const sb = studio.config.themeConfig?.sidebar
  const rec = (
    Array.isArray(sb) ? { '/': sb } : sb && typeof sb === 'object' ? sb : {}
  ) as Record<string, SidebarItem[]>
  return rec[prefix] ?? []
}

/** 发布检测 + 弹窗。保存成功后自动调用，不适用的场景静默跳过 */
async function tryPublish(): Promise<void> {
  if (!current.value) return
  const relPath = current.value.relPath
  try {
    const check = await api.publishCheck({ relPath, columns: studio.config.columns })
    if (!check.applicable) return
    if (!check.needsPublish && check.sidebar.addedCount === 0) return
    const preview = await api.publishPreview({
      relPath,
      sidebarExisting: clientSidebarFor(check.sidebar.prefix),
      columns: studio.config.columns
    })
    publishState.value = { show: true, preview, publishing: false }
  } catch {
    // 静默：发布检测失败不打断正常保存流程
  }
}

async function confirmPublish(): Promise<void> {
  const pv = publishState.value.preview
  if (!pv || !current.value) return
  publishState.value.publishing = true
  try {
    // 1. 栏目页文章列表（目标页 + 父栏目聚合页；服务端自动备份 + 多文件乐观锁）
    const indexBaseHashes = Object.fromEntries(
      (pv.indexWrites ?? []).map((w) => [w.relPath, w.hash])
    )
    const res = await api.publishApply({
      relPath: current.value.relPath,
      indexBaseHash: pv.indexHash,
      indexBaseHashes,
      columns: studio.config.columns
    })
    // 2. 侧边栏收录（走配置保存流；已注入时直接应用，否则进页面底部「保存」按钮）
    let sidebarNote = ''
    if (pv.sidebar.addedCount > 0) {
      const tc = studio.config.themeConfig ?? (studio.config.themeConfig = {})
      const rec = (
        Array.isArray(tc.sidebar) ? { '/': tc.sidebar } : (tc.sidebar ?? {})
      ) as Record<string, SidebarItem[]>
      rec[pv.sidebar.prefix] = pv.sidebar.mergedItems
      tc.sidebar = rec
      if (studio.injected || studio.managed) {
        try {
          await api.applyConfig({ config: cleanConfig(studio.config), baseHash: studio.baseHash })
          const cfg = await api.getConfig()
          onSaved(cfg.hash)
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) {
            markDirty()
            sidebarNote = '；侧边栏配置冲突，请在页面底部「保存」按钮处理'
          } else {
            throw e
          }
        }
      } else {
        markDirty()
        sidebarNote = '；侧边栏变更已加入待保存列表，请点击底部「保存」确认'
      }
    }
    publishState.value.preview = null
    publishState.value.show = false
    const dirLabel = studio.config.columns?.[pv.dir]?.label ?? pv.dir
    const indexNote =
      res.indexWrites.length === 0
        ? pv.autoList
          ? ''
          : '（已关闭自动列表，未修改栏目页）'
        : res.created
          ? '（已创建栏目页）'
          : `（已更新 ${res.indexWrites.length} 个栏目页）`
    message.success(`已发布到「${dirLabel}」栏目${indexNote}${sidebarNote}`, {
      duration: 6000
    })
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
