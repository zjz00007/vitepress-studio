<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NAlert, NButton, NEmpty, NInput, NModal, NSpin, NTab, NTabs, createDiscreteApi } from 'naive-ui'
import { useStudio } from '../store'
import { api } from '../api'
import type { ColumnEntry, PageNode } from '../../../shared/types'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
  /** 最终写入配置的完整链接：站内页面为 /xxx，自定义网址原样写入 */
  (e: 'select', link: string): void
}>()

type PickerMode = 'page' | 'url'

const { message } = createDiscreteApi(['message'])
const studio = useStudio()
const keyword = ref('')
const selectedDir = ref<string>('')
const selectedRoute = ref<string | null>(null)
const mode = ref<PickerMode>('page')
const urlInput = ref('')
const urlError = ref('')

// ---------- 左栏：栏目列表（与栏目管理同源，而非全站目录树） ----------

const columns = ref<ColumnEntry[]>([])
const columnsLoading = ref(false)

async function loadColumns(): Promise<void> {
  columnsLoading.value = true
  try {
    columns.value = (await api.listColumns()).columns
    if (!selectedDir.value && columns.value.length > 0) selectedDir.value = columns.value[0].dir
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    columnsLoading.value = false
  }
}

watch(
  () => props.show,
  (v) => {
    if (v) {
      mode.value = 'page'
      urlInput.value = ''
      urlError.value = ''
      keyword.value = ''
      selectedDir.value = ''
      selectedRoute.value = null
      void loadColumns()
    }
  }
)

const columnEntries = computed(() =>
  columns.value.map((c) => ({
    dir: c.dir,
    name: c.label ?? c.dir.split('/').pop() ?? c.dir,
    articles: c.articles
  }))
)

function selectDir(dir: string): void {
  selectedDir.value = dir
  selectedRoute.value = null
}

/** 当前选中栏目下的文件（按关键词过滤：标题/文件名/路由；搜索时全站匹配） */
const filesInDir = computed<PageNode[]>(() => {
  const kw = keyword.value.trim().toLowerCase()

  // 关键词模式下在全局范围内搜索文件，否则只显示选中目录直属文件
  const collect = (nodes: PageNode[], out: PageNode[]): void => {
    for (const n of nodes) {
      if (n.type === 'file') {
        if (
          !kw ||
          n.name.toLowerCase().includes(kw) ||
          (n.title ?? '').toLowerCase().includes(kw) ||
          n.route.toLowerCase().includes(kw)
        ) {
          out.push(n)
        }
      } else if (kw) {
        collect(n.children ?? [], out)
      }
    }
  }

  const out: PageNode[] = []
  if (kw) {
    collect(studio.pages, out)
  } else {
    const nodes = selectedDir.value
      ? findDir(studio.pages, selectedDir.value)?.children ?? []
      : studio.pages
    for (const n of nodes) if (n.type === 'file') out.push(n)
  }
  return out
})

function findDir(nodes: PageNode[], route: string): PageNode | null {
  for (const n of nodes) {
    if (n.type !== 'dir') continue
    if (n.route === route) return n
    const found = findDir(n.children ?? [], route)
    if (found) return found
  }
  return null
}

function onSelectFile(route: string): void {
  selectedRoute.value = route
}

// ---------- 自定义网址 ----------

const trimmedUrl = computed(() => urlInput.value.trim())

/** 只接受完整网址，避免把 www.example.com 误当成站内路由 */
function isUrlValid(value: string): boolean {
  if (/^(mailto:|tel:)\S+$/i.test(value)) return true
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname
  } catch {
    return false
  }
}

const canConfirm = computed(() =>
  mode.value === 'page' ? selectedRoute.value !== null : isUrlValid(trimmedUrl.value)
)

function onUrlInput(value: string): void {
  urlInput.value = value
  urlError.value = ''
}

function onModeChange(value: string | number): void {
  mode.value = value as PickerMode
  urlError.value = ''
}

function confirm(): void {
  if (mode.value === 'url') {
    const url = trimmedUrl.value
    if (!url) {
      urlError.value = '请输入网址'
      return
    }
    if (!isUrlValid(url)) {
      urlError.value = '请输入完整网址（需带协议，如 https://example.com）'
      return
    }
    emit('select', url)
  } else {
    if (selectedRoute.value === null) return
    emit('select', '/' + selectedRoute.value)
  }
  emit('update:show', false)
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="选择链接"
    style="width: 760px; max-width: 92vw"
    :bordered="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NTabs :value="mode" type="segment" size="small" style="margin-bottom: 12px" @update:value="onModeChange">
      <NTab name="page" tab="站内页面" />
      <NTab name="url" tab="自定义网址" />
    </NTabs>

    <template v-if="mode === 'page'">
      <NInput v-model:value="keyword" placeholder="搜索标题、文件名或路由（搜索时显示全站匹配结果）…" clearable style="margin-bottom: 12px" />
      <NSpin v-if="!studio.loaded" />
      <div v-else class="picker-body">
        <!-- 左栏：栏目（与栏目管理同源） -->
        <div class="dir-pane">
          <div class="pane-title">栏目</div>
          <NSpin v-if="columnsLoading" size="small" style="margin: 24px auto" />
          <div v-else class="dir-list">
            <NEmpty v-if="columnEntries.length === 0" description="暂无栏目，请先在栏目管理中添加" size="small" style="margin-top: 40px" />
            <button
              v-for="d in columnEntries"
              :key="d.dir"
              type="button"
              class="dir-row"
              :class="{ active: !keyword && selectedDir === d.dir }"
              @click="selectDir(d.dir)"
            >
              <span class="dir-name">{{ d.name }}</span>
              <span class="dir-count">{{ d.articles }}</span>
            </button>
          </div>
        </div>
        <!-- 右栏：文件 -->
        <div class="file-pane">
          <div class="pane-title">页面文件</div>
          <NEmpty
            v-if="filesInDir.length === 0"
            :description="keyword ? '没有匹配的页面' : '请选择栏目或搜索页面'"
            style="margin-top: 40px"
          />
          <div v-else class="file-list">
            <button
              v-for="f in filesInDir"
              :key="f.route"
              type="button"
              class="file-row"
              :class="{ active: selectedRoute === f.route }"
              @click="onSelectFile(f.route)"
              @dblclick="selectedRoute = f.route; confirm()"
            >
              <span class="file-title">{{ f.title ?? f.name }}</span>
              <span class="file-route">/{{ f.route }}</span>
            </button>
          </div>
        </div>
      </div>
    </template>

    <div v-else class="url-pane">
      <div class="form-item">
        <label class="form-label">网址</label>
        <NInput
          :value="urlInput"
          size="large"
          placeholder="https://example.com/docs"
          clearable
          @update:value="onUrlInput"
          @keyup.enter="confirm"
        />
        <div class="hint">
          需带协议，如 https://example.com；也支持 //example.com、mailto: 与 tel:。
          站内页面请切回「站内页面」。网址会按填写内容原样写入配置。
        </div>
      </div>
      <NAlert v-if="urlError" type="error" :bordered="false" style="margin-top: 12px">
        {{ urlError }}
      </NAlert>
    </div>

    <div class="modal-actions mt16">
      <NButton @click="emit('update:show', false)">取消</NButton>
      <NButton type="primary" :disabled="!canConfirm" @click="confirm">确定</NButton>
    </div>
  </NModal>
</template>

<style scoped>
.picker-body {
  display: flex;
  gap: 12px;
  height: 380px;
}
.url-pane {
  min-height: 380px;
  padding-top: 4px;
}
.dir-pane {
  width: 240px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.file-pane {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.pane-title {
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text3);
  background: var(--soft);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.dir-list,
.file-list {
  flex: 1;
  overflow: auto;
  padding: 6px;
}
.dir-row {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  border-radius: 4px;
  background: none;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  color: var(--text2);
  text-align: left;
}
.dir-row:hover {
  background: var(--border2);
}
.dir-row.active {
  background: var(--primary-soft);
  color: var(--primary-active);
  font-weight: 600;
}
.dir-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dir-count {
  font-size: 11px;
  color: var(--text4);
}
.file-row {
  box-sizing: border-box;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 4px;
  background: none;
  cursor: pointer;
  font: inherit;
  text-align: left;
}
.file-row:hover {
  background: var(--border2);
}
.file-row.active {
  background: var(--primary-soft);
}
.file-title {
  display: block;
  font-size: 13px;
  color: var(--text);
  font-weight: 500;
}
.file-row.active .file-title {
  color: var(--primary-active);
}
.file-route {
  display: block;
  font-size: 11px;
  color: var(--text4);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
