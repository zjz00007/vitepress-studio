<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import draggable from 'vuedraggable'
import {
  NAlert,
  NButton,
  NDropdown,
  NEmpty,
  NInput,
  NModal,
  NSpace,
  createDiscreteApi,
  type DropdownOption
} from 'naive-ui'
import PageSelectorModal from '../components/PageSelectorModal.vue'
import SidebarItemCard from '../components/SidebarItemCard.vue'
import { markDirty, themeConfig, useStudio } from '../store'
import { api } from '../api'
import { groupColumns } from '../lib/columns'
import { countSidebarLinks, initNavUids, readSidebarMap } from '../lib/nav'
import type {
  SidebarItem,
  SidebarSortRule,
  BrokenLink,
  ColumnEntry
} from '../../../shared/types'

const tc = themeConfig
const studio = useStudio()
const { message, dialog } = createDiscreteApi(['message', 'dialog'])

const emit = defineEmits<{
  (e: 'dirty'): void
  (e: 'sidebar-prefix', prefix: string | null): void
}>()

// ---------- 侧边栏读写（展示不落盘、修改才规范化） ----------

/** 只读形态：数组与对象前缀统一视为 { 前缀: 条目[] }，不改动配置 */
function readSidebar(): Record<string, SidebarItem[]> {
  return readSidebarMap(tc().sidebar)
}

/** 修改前规范化为对象形态（副作用仅发生在用户主动修改时） */
function ensureRec(): Record<string, SidebarItem[]> {
  const sb = tc().sidebar
  let rec: Record<string, SidebarItem[]>
  if (Array.isArray(sb)) rec = { '/': sb }
  else if (!sb || typeof sb !== 'object') rec = {}
  else rec = sb as Record<string, SidebarItem[]>
  tc().sidebar = rec
  return rec
}

/** 取某前缀的条目数组（不存在则创建空数组），并为所有条目补齐拖拽 uid */
function ensureEntry(prefix: string): SidebarItem[] {
  const rec = ensureRec()
  if (!rec[prefix]) rec[prefix] = []
  for (const item of rec[prefix]) initNavUids(item)
  return rec[prefix]
}

/**
 * 已有条目补齐 __uid：拖拽的 item-key 不能是 undefined（否则重复 key、拖拽不可靠）。
 * 与 ensureEntry 的区别是「只补已存在的组」，不会因为渲染就创建空配置。
 */
function ensureUidsFor(prefix: string): void {
  const list = readSidebar()[prefix]
  if (list) for (const item of list) initNavUids(item)
}

/** 各前缀的页面数：一次遍历算出，模板里每行只做 O(1) 查询（原先每行算 3 次） */
const sidebarCounts = computed(() => {
  const out: Record<string, number> = {}
  for (const [prefix, list] of Object.entries(readSidebar())) {
    out[prefix] = countSidebarLinks(list)
  }
  return out
})

/** 某前缀下的页面链接总数（左侧列表角标用） */
function entryCount(prefix: string): number {
  return sidebarCounts.value[prefix] ?? 0
}

// ---------- 栏目列表 ----------

const columns = ref<ColumnEntry[]>([])
const columnsLoading = ref(false)

async function loadColumns(): Promise<void> {
  columnsLoading.value = true
  try {
    columns.value = (await api.listColumns()).columns
    if (!selected.value) initSelection()
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    columnsLoading.value = false
  }
}

onMounted(() => void loadColumns())

/** 与页面选择器一致：叠加本地待保存的中文名，并按顶级目录分组、子栏目缩进 */
const labeledColumns = computed(() => {
  const labels = studio.config.columns ?? {}
  return columns.value.map((c) => ({ ...c, label: labels[c.dir]?.label ?? c.label }))
})
const columnRows = computed(() => groupColumns(labeledColumns.value))

function columnName(c: ColumnEntry): string {
  return c.label ?? c.dir.split('/').pop() ?? c.dir
}

/** 纯分组目录（本身不是栏目）的组头显示名 */
function groupTitle(dir: string): string {
  return studio.config.columns?.[dir]?.label ?? dir
}

function dirIndent(depth: number): Record<string, string> {
  return { paddingLeft: `${10 + depth * 18}px` }
}

// ---------- 选中态 ----------

type Selection = { type: 'column'; dir: string } | { type: 'other'; prefix: string }

const selected = ref<Selection | null>(null)

const columnPrefixes = computed(() => new Set(columns.value.map((c) => `/${c.dir}/`)))

/** 未关联任何栏目的前缀（如全站 /、目录已删掉的旧前缀） */
const otherPrefixes = computed(() =>
  Object.keys(readSidebar()).filter((key) => !columnPrefixes.value.has(key))
)

function initSelection(): void {
  if (columns.value.length > 0) selected.value = { type: 'column', dir: columns.value[0].dir }
  else if (otherPrefixes.value.length > 0)
    selected.value = { type: 'other', prefix: otherPrefixes.value[0] }
}

function selectColumn(c: ColumnEntry): void {
  selected.value = { type: 'column', dir: c.dir }
}

function selectOther(prefix: string): void {
  selected.value = { type: 'other', prefix }
}

const selectedPrefix = computed<string | null>(() => {
  const sel = selected.value
  if (!sel) return null
  return sel.type === 'column' ? `/${sel.dir}/` : sel.prefix
})

/** 把当前前缀同步给上方的实时预览条 */
watch(
  selectedPrefix,
  (prefix) => {
    if (prefix) ensureUidsFor(prefix)
    emit('sidebar-prefix', prefix)
  },
  { immediate: true }
)

const selectedTitle = computed(() => {
  const sel = selected.value
  if (!sel) return ''
  if (sel.type === 'other') return sel.prefix === '/' ? '全站侧边栏' : '其他页面组'
  const col = labeledColumns.value.find((c) => c.dir === sel.dir)
  return col ? columnName(col) : sel.dir
})

const selectedDesc = computed(() => {
  const sel = selected.value
  if (!sel || sel.type !== 'other') return ''
  return '该路径不对应现有栏目，可能是全站配置或历史遗留'
})

/** 当前选中前缀的条目数组（未配置时为 null，展示空态而不是静默创建） */
const currentList = computed<SidebarItem[] | null>({
  get() {
    const prefix = selectedPrefix.value
    if (!prefix) return null
    const list = readSidebar()[prefix]
    return Array.isArray(list) ? list : null
  },
  set(val) {
    const prefix = selectedPrefix.value
    if (!prefix) return
    ensureRec()[prefix] = val
    markDirty()
  }
})

// ---------- 增删 ----------

function addItem(asGroup: boolean): void {
  const prefix = selectedPrefix.value
  if (!prefix) return
  const item: SidebarItem = asGroup ? { text: '', items: [] } : { text: '', link: '' }
  initNavUids(item)
  ensureEntry(prefix).push(item)
  markDirty()
}

/** 删除当前选中前缀的整组配置（需底部保存确认落盘） */
function removeCurrent(): void {
  const sel = selected.value
  const prefix = selectedPrefix.value
  if (!sel || !prefix) return
  const isColumn = sel.type === 'column'
  const name = isColumn
    ? (labeledColumns.value.find((c) => c.dir === sel.dir)?.label ?? sel.dir)
    : prefix
  dialog.warning({
    title: '删除侧边栏配置',
    content: isColumn
      ? `将移除栏目「${name}」侧边栏里的全部 ${entryCount(prefix)} 个页面，点底部「保存」后生效。`
      : `将移除路径 ${prefix} 下的 ${entryCount(prefix)} 个侧边栏页面，点底部「保存」后生效。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => {
      delete ensureRec()[prefix]
      markDirty()
      message.success('已移除该组配置，点底部「保存」确认写入')
    }
  })
}

/** 重命名未关联前缀（仅「其他」可用，栏目前缀与目录绑定不可改） */
function renameOther(oldKey: string, newKey: string): void {
  newKey = newKey.trim()
  if (!newKey || newKey === oldKey) return
  if (!newKey.startsWith('/')) newKey = '/' + newKey
  if (!newKey.endsWith('/')) newKey += '/'
  const rec = ensureRec()
  if (rec[newKey]) {
    message.warning(`路径 ${newKey} 已存在`)
    return
  }
  rec[newKey] = rec[oldKey]
  delete rec[oldKey]
  selected.value = { type: 'other', prefix: newKey }
  markDirty()
}

// ---------- 选中项「更多」菜单 ----------

function headerOptions(): DropdownOption[] {
  const options: DropdownOption[] = []
  if (selected.value?.type === 'column') {
    options.push({ label: '自动添加本栏目页面', key: 'scan', disabled: generating.value })
  }
  if (selected.value?.type === 'other') options.push({ label: '重命名路径', key: 'rename' })
  options.push({ type: 'divider', key: 'divider' })
  options.push({ label: '删除此侧边栏配置', key: 'remove', props: { style: 'color: var(--error)' } })
  return options
}

function onHeaderSelect(key: string | number): void {
  if (key === 'scan') void runScan()
  else if (key === 'rename') {
    renameDraft.value = selectedPrefix.value ?? ''
    renameVisible.value = true
  } else if (key === 'remove') {
    removeCurrent()
  }
}

const renameVisible = ref(false)
const renameDraft = ref('')

function submitRename(): void {
  const oldKey = selectedPrefix.value
  if (oldKey) renameOther(oldKey, renameDraft.value)
  renameVisible.value = false
}

// ---------- 页面选择器 ----------

const pickerVisible = ref(false)
const pickerTarget = ref<{ obj: Record<string, unknown>; key: string } | null>(null)

function openPicker(obj: Record<string, unknown>, key: string): void {
  pickerTarget.value = { obj, key }
  pickerVisible.value = true
}

function openPickedItem(item: SidebarItem): void {
  openPicker(item as unknown as Record<string, unknown>, 'link')
}

/** 选择器返回最终链接（站内 /xxx 或自定义 URL），直接写入，不再补前缀 */
function onPicked(link: string): void {
  const target = pickerTarget.value
  if (target) {
    target.obj[target.key] = link
    markDirty()
  }
}

// ---------- 自动收录（栏目详情内的兜底入口） ----------

/** 自动添加的排序方式固定为文件名升序，界面不再暴露排序选项 */
const autoSort: SidebarSortRule = 'filename'
const generating = ref(false)

async function runScan(): Promise<void> {
  const sel = selected.value
  if (!sel || sel.type !== 'column') return
  const prefix = `/${sel.dir}/`
  generating.value = true
  try {
    const res = await api.generateSidebar({
      prefix,
      scopeDir: sel.dir,
      sortRule: autoSort
    })
    // 写入待保存配置，最终由页面底部「保存」diff 预览确认落盘
    for (const item of res.mergedItems) initNavUids(item)
    ensureRec()[res.prefix] = res.mergedItems
    // 子栏目会并入已有父级：把选中项同步到实际写入的前缀，否则右侧仍停在空态
    const hit = columns.value.find((c) => `/${c.dir}/` === res.prefix)
    if (hit) selected.value = { type: 'column', dir: hit.dir }
    else if (res.prefix !== prefix) selected.value = { type: 'other', prefix: res.prefix }
    markDirty()
    if (res.addedCount === 0) {
      message.info('本栏目页面都已收录，无需添加')
    } else {
      message.success(`已添加 ${res.addedCount} 个新页面，点底部「保存」后生效`)
    }
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    generating.value = false
  }
}

// ---------- 失效链接检测 ----------

const scanning = ref(false)
const brokenLinks = ref<BrokenLink[]>([])
const scanDone = ref(false)

async function runLinkScan(): Promise<void> {
  scanning.value = true
  try {
    const res = await api.scanLinks()
    brokenLinks.value = res.broken
    scanDone.value = true
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    scanning.value = false
  }
}
</script>

<template>
  <div class="two-pane">
    <!-- 左：栏目 -->
    <div class="pane-side">
      <div class="pane-head sb-side-head">
        <span>栏目</span>
        <NButton size="tiny" quaternary :loading="columnsLoading" @click="loadColumns">刷新</NButton>
      </div>
      <div class="side-hint">选择一个栏目，管理它侧边栏里显示哪些页面</div>

      <div v-if="columnsLoading" class="side-hint">加载中…</div>
      <template v-else>
        <NEmpty
          v-if="columnRows.length === 0"
          description="还没有栏目，可在「栏目管理」中创建"
          size="small"
          style="padding: 8px 0"
        />
        <template v-for="row in columnRows" :key="row.kind === 'group' ? row.key : row.col.dir">
          <div v-if="row.kind === 'group'" class="side-group" :title="`/${row.title}/`">
            <span class="side-group-icon" aria-hidden="true">📁</span>
            <span class="side-group-name">{{ groupTitle(row.title) }}</span>
            <span class="side-group-count">{{ row.count }}</span>
          </div>
          <button
            v-else
            type="button"
            class="side-item"
            :class="{ active: selected?.type === 'column' && selected.dir === row.col.dir }"
            :style="dirIndent(row.depth)"
            @click="selectColumn(row.col)"
          >
            <span class="side-item-main">
              <span v-if="row.depth > 0" class="side-branch" aria-hidden="true">└</span>
              <span class="side-name">{{ columnName(row.col) }}</span>
            </span>
            <span class="side-sub">
              <span class="cell-path">/{{ row.col.dir }}/</span>
              <span class="tag" :class="entryCount(`/${row.col.dir}/`) > 0 ? 'green' : 'gray'">
                {{ entryCount(`/${row.col.dir}/`) > 0 ? `${entryCount(`/${row.col.dir}/`)} 个页面` : '未添加' }}
              </span>
            </span>
          </button>
        </template>
      </template>

      <template v-if="otherPrefixes.length > 0">
        <div class="pane-head mt16">其他页面组</div>
        <button
          v-for="key in otherPrefixes"
          :key="key"
          type="button"
          class="side-item"
          :class="{ active: selected?.type === 'other' && selected.prefix === key }"
          @click="selectOther(key)"
        >
          <span class="side-name">{{ key === '/' ? '全站' : key }}</span>
          <span class="side-sub">
            <span class="cell-path">{{ key }}</span>
            <span class="small muted">{{ entryCount(key) }} 个页面</span>
          </span>
        </button>
      </template>

      <div class="sb-side-tip">
        发布文章时会自动加入所属栏目；已删除目录的路径会归入「其他页面组」。
      </div>
    </div>

    <!-- 右：编辑区 -->
    <div class="pane-main">
      <template v-if="selectedPrefix">
        <div class="sb-head">
          <div style="min-width: 0">
            <div class="sb-title">{{ selectedTitle }}</div>
            <div class="cell-path mt8">
              {{ selectedPrefix }}
              <span v-if="selectedDesc" style="font-family: inherit; color: var(--text4); margin-left: 8px">
                · {{ selectedDesc }}
              </span>
            </div>
          </div>
          <div class="row" style="flex-shrink: 0">
            <NButton size="small" quaternary :loading="scanning" @click="runLinkScan">检查失效链接</NButton>
            <NDropdown trigger="click" :options="headerOptions()" @select="onHeaderSelect">
              <NButton size="small" quaternary title="更多操作">⋯</NButton>
            </NDropdown>
          </div>
        </div>

        <NAlert
          v-if="scanDone"
          :type="brokenLinks.length === 0 ? 'success' : 'warning'"
          style="margin-top: 12px"
          :title="
            brokenLinks.length === 0
              ? '未发现失效链接'
              : `发现 ${brokenLinks.length} 个失效链接，建议手动修复或移除`
          "
        >
          <div v-for="(broken, i) in brokenLinks" :key="i" style="font-size: 12px; margin-top: 4px">
            <code>{{ broken.link }}</code>
            <span style="opacity: 0.6"> — {{ broken.text }} @ {{ broken.where }}</span>
          </div>
        </NAlert>

        <!-- 未配置：展示空态，不静默创建 -->
        <NEmpty
          v-if="!currentList"
          :description="
            selected?.type === 'column'
              ? '这个栏目还没有侧边栏页面，可以一键添加，也可以自己挑几个页面'
              : '这个路径下还没有侧边栏页面'
          "
          style="margin: 36px 0"
        >
          <template #extra>
            <NSpace>
              <NButton
                v-if="selected?.type === 'column'"
                size="small"
                type="primary"
                ghost
                :loading="generating"
                @click="runScan"
              >
                自动添加本栏目页面
              </NButton>
              <NButton size="small" dashed @click="addItem(false)">手动添加页面</NButton>
            </NSpace>
          </template>
        </NEmpty>

        <template v-else-if="currentList.length === 0">
          <NEmpty description="还没有页面，可以一键添加或自己挑几个" size="small" style="margin: 24px 0" />
          <div class="add-row">
            <NButton size="small" dashed @click="addItem(false)">＋ 添加页面</NButton>
            <NButton size="small" dashed @click="addItem(true)">＋ 添加分组</NButton>
          </div>
        </template>

        <template v-else>
          <draggable
            v-model="currentList"
            item-key="__uid"
            handle=".menu-drag"
            animation="200"
            @end="markDirty"
          >
            <template #item="{ element, index }">
              <SidebarItemCard
                :item="element"
                :list="currentList!"
                :index="index"
                @pick="openPickedItem"
              />
            </template>
          </draggable>

          <div class="add-row">
            <NButton size="small" dashed @click="addItem(false)">＋ 添加页面</NButton>
            <NButton size="small" dashed @click="addItem(true)">＋ 添加分组</NButton>
          </div>
        </template>
      </template>

      <NEmpty v-else description="从左侧选择一个栏目开始管理" style="margin-top: 80px" />
    </div>

    <PageSelectorModal v-model:show="pickerVisible" @select="onPicked" />

    <NModal
      v-model:show="renameVisible"
      preset="card"
      title="重命名路径"
      style="width: 420px; max-width: 92vw"
    >
      <div class="form-item">
        <label class="form-label">路径名称</label>
        <NInput v-model:value="renameDraft" size="small" placeholder="/guide/" />
        <div class="hint">需以 / 开头和结尾，例如 /guide/。栏目路径与目录绑定，不能在这里修改。</div>
      </div>
      <div class="modal-actions">
        <NButton size="small" @click="renameVisible = false">取消</NButton>
        <NButton size="small" type="primary" @click="submitRename">确定</NButton>
      </div>
    </NModal>
  </div>
</template>

<style scoped>
.sb-side-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.side-hint {
  font-size: 11px;
  color: var(--text4);
  padding: 0 8px 8px;
}
/* 与页面选择器左侧栏目列表一致：分组头 + 子栏目缩进 */
.side-item-main { display: flex; align-items: center; gap: 4px; min-width: 0; }
.side-item-main .side-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-branch { flex-shrink: 0; color: var(--text4); font-size: 12px; }
.side-group {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px 2px 12px;
  font-size: 12px;
  color: var(--text3);
}
.side-group-icon { flex-shrink: 0; font-size: 12px; line-height: 1; }
.side-group-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: var(--text2); }
.side-group-count { font-size: 11px; color: var(--text4); }
.sb-side-tip {
  font-size: 12px;
  color: var(--text4);
  line-height: 1.7;
  padding: 8px 6px 2px;
  border-top: 1px dashed var(--border);
  margin-top: 10px;
}
.sb-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--border2);
  padding-bottom: 14px;
}
.sb-title {
  font-size: 16px;
  font-weight: 600;
}
</style>
