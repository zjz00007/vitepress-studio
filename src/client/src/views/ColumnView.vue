<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { NButton, NEmpty, NInput, NModal, NSelect, NSwitch, createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import {
  markDirty,
  openContent,
  onSyncEvent,
  refreshFiles,
  refreshPages,
  requestConfigSave,
  useStudio
} from '../store'
import { columnParentOptions, createColumnLabelResolver, groupColumns } from '../lib/columns'
import { applySidebarMerge } from '../composables/publishFlow'
import { COLUMN_SLUG_RE, MAX_COLUMN_DEPTH, columnDepth, joinColumnDir } from '../../../shared/columnPath'
import ColumnSyncModal from '../components/ColumnSyncModal.vue'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'
import type { ColumnEntry, ColumnSyncPreviewResponse } from '../../../shared/types'

const { dialog, message } = createDiscreteApi(['message', 'dialog'])
const studio = useStudio()

// ---------- 栏目列表 ----------

const columns = ref<ColumnEntry[]>([])
const loading = ref(false)

async function loadColumns(): Promise<void> {
  loading.value = true
  try {
    // 服务端只读磁盘配置；把本地待保存的中文名映射叠加回去，
    // 否则「新建栏目 / 行内改名」后列表会显示空名称（保存前生效、保存后一致）。
    const local = studio.config.columns ?? {}
    columns.value = (await api.listColumns()).columns.map((c) => ({
      ...c,
      label: local[c.dir]?.label ?? c.label,
      // 本地显式开关优先，否则用服务端按磁盘配置算出的值（缺省 true）
      autoList: local[c.dir]?.autoList ?? c.autoList
    }))
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    loading.value = false
  }
}

onMounted(() => void loadColumns())

/** 与内容管理共用同一套「最长前缀 → 中文名」解析器；表格里已展示目录路径，回退取末段 */
const labelOf = computed(() => createColumnLabelResolver(studio.config.columns, 'leaf'))

/** 栏目显示名：中文映射名优先，否则末段目录名 */
function displayName(c: ColumnEntry): string {
  return c.label ?? labelOf.value(c.dir)
}

/** 栏目页会收录的总文章数（直属 + 子栏目） */
function totalArticles(c: ColumnEntry): number {
  return c.articles + c.descendantArticles
}

// ---------- 层级展示 ----------
// 栏目按目录天然成树（tech/dev 是 tech 的子栏目）。平铺成一维列表会让子栏目和
// solutions / tools 这些顶级栏目混在同一层，用户无法看出「谁属于谁」。
const rows = computed(() => groupColumns(columns.value))

/** 组头显示名：与栏目名同一解析器（组头都是顶级目录，leaf/full 等价） */
function groupTitle(dir: string): string {
  return labelOf.value(dir)
}

/** 子栏目缩进：顶级 14px，每深一层加 20px */
function indentStyle(depth: number): Record<string, string> {
  return { paddingLeft: `${14 + depth * 20}px` }
}

/** 行内修改中文名：写入 config.columns 映射，经底部「保存」diff 确认落盘 */
const labelDrafts = ref<Record<string, string>>({})

function draftOf(c: ColumnEntry): string {
  // 不在读取时填充草稿：否则服务端 label 为 null 时会永久缓存空串，
  // 保存成功 / 放弃修改后输入框仍显示空名称。
  return labelDrafts.value[c.dir] ?? c.label ?? ''
}

function onLabelInput(c: ColumnEntry, v: string): void {
  labelDrafts.value[c.dir] = v
}

function applyLabel(c: ColumnEntry): void {
  const v = (labelDrafts.value[c.dir] ?? '').trim()
  const original = c.label ?? ''
  if (v === original) return
  if (!v) {
    message.warning('栏目名不能为空（若要移除中文绑定，请直接填目录名或到配置中删除映射）')
    labelDrafts.value[c.dir] = original
    return
  }
  if (!studio.config.columns) studio.config.columns = {}
  studio.config.columns[c.dir] = { ...(studio.config.columns[c.dir] ?? {}), label: v }
  c.label = v
  markDirty()
  message.info('栏目名已修改，点击底部「保存」确认写入')
}

/** 切换「自动生成栏目页列表」：默认开启，关闭后发布文章不再写该栏目 index.md */
function toggleAutoList(c: ColumnEntry, enabled: boolean): void {
  const cols = studio.config.columns ?? (studio.config.columns = {})
  const current = cols[c.dir]
  if (enabled) {
    // 已经是默认值：不留空壳，也不产生无意义的待保存变更
    if (!current || current.autoList === undefined) {
      c.autoList = true
      return
    }
    delete current.autoList
    if (!current.label) delete cols[c.dir]
  } else {
    if (current?.autoList === false) {
      c.autoList = false
      return
    }
    cols[c.dir] = { ...(current ?? {}), autoList: false }
  }
  c.autoList = enabled
  markDirty()
}

// 保存 / 放弃后配置已回到磁盘状态：清掉行内草稿并重新拉取，避免显示旧值
watch(
  () => studio.dirty,
  (dirty) => {
    if (!dirty) {
      labelDrafts.value = {}
      void loadColumns()
    }
  }
)

// 外部文件变动 / 配置变动时刷新（文章数、栏目页状态、中文名）；服务端栏目结构已缓存，重取很轻
let refreshTimer: ReturnType<typeof setTimeout> | null = null
const offSync = onSyncEvent((type) => {
  if (type !== 'file-changed' && type !== 'config-changed') return
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => void loadColumns(), 800)
})
onUnmounted(() => {
  offSync()
  if (refreshTimer) clearTimeout(refreshTimer)
})

// ---------- 新建栏目（弹窗） ----------

const createVisible = ref(false)
const createForm = ref({ label: '', slug: '', parentDir: '' })
const creating = ref(false)

/** 上级栏目选项：根目录 + 栏目树（组头与子栏目带层级深度，与侧边栏列表一致） */
const parentOptions = computed(() => columnParentOptions(columns.value, studio.config.columns))

function openCreate(): void {
  createForm.value = { label: '', slug: '', parentDir: '' }
  createVisible.value = true
}

async function createColumn(): Promise<void> {
  const label = createForm.value.label.trim()
  if (!label) return void message.warning('请填写栏目名')
  const slug = createForm.value.slug.trim().toLowerCase()
  if (!slug) return void message.warning('请填写目录名')
  if (!COLUMN_SLUG_RE.test(slug)) {
    return void message.warning('目录名只能使用小写字母、数字和连字符，且不能以连字符开头或结尾')
  }
  // 重复判断用完整路径：允许不同上级下存在同名目录（tech/guide 与 guide 是两回事）
  const parentDir = createForm.value.parentDir
  const dir = joinColumnDir(parentDir, slug)
  if (columnDepth(dir) > MAX_COLUMN_DEPTH) {
    return void message.warning(`最多支持 ${MAX_COLUMN_DEPTH} 级栏目`)
  }
  if (columns.value.some((c) => c.dir === dir)) return void message.warning(`目录 ${dir} 已存在`)
  creating.value = true
  try {
    const res = await api.createColumn({ label, slug, parentDir: parentDir || undefined })
    // 中文名同时写入待保存配置映射（下拉/侧边栏新分组显示中文名的前提）
    if (!studio.config.columns) studio.config.columns = {}
    studio.config.columns[res.dir] = { label }
    markDirty()
    await Promise.all([refreshPages(), refreshFiles(), loadColumns()])
    createVisible.value = false
    // 中文名属于配置写入，必须走 diff 预览确认。创建后直接拉起保存流程：
    // 否则用户容易以为「创建完成」就刷新页面，而磁盘里还没有这条映射，名称会丢。
    message.success(`已创建栏目 ${res.dir}，确认保存中文名后全局生效`)
    requestConfigSave()
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    creating.value = false
  }
}

// ---------- 同步本栏目（补齐外部新增文章） ----------

const syncState = ref<{
  show: boolean
  preview: ColumnSyncPreviewResponse | null
  syncing: boolean
  column: ColumnEntry | null
}>({ show: false, preview: null, syncing: false, column: null })

async function syncColumn(c: ColumnEntry): Promise<void> {
  if (totalArticles(c) === 0) {
    message.info('本栏目及子栏目都没有文章，无需同步')
    return
  }
  try {
    // 传入客户端完整侧边栏，保留尚未保存的侧边栏修改
    const preview = await api.columnSyncPreview({
      dir: c.dir,
      sidebar: studio.config.themeConfig?.sidebar,
      columns: studio.config.columns
    })
    if (preview.unchanged && !preview.requiresMarker) {
      message.info('该栏目已是最新状态，无需同步')
      return
    }
    syncState.value = { show: true, preview, syncing: false, column: c }
  } catch (e) {
    message.error((e as Error).message)
  }
}

async function confirmSync(): Promise<void> {
  const st = syncState.value
  const pv = st.preview
  if (!pv || pv.requiresMarker) return
  st.syncing = true
  try {
    // 1. 栏目页文章列表（目标页 + 父栏目聚合页；服务端自动备份 + 多文件乐观锁）
    const indexBaseHashes = Object.fromEntries(
      (pv.indexWrites ?? []).map((w) => [w.relPath, w.hash])
    )
    const res = await api.columnSyncApply({
      dir: pv.dir,
      indexBaseHash: pv.indexHash,
      indexBaseHashes,
      columns: studio.config.columns
    })

    // 2. 侧边栏收录（走配置保存流；栏目页已写入，侧边栏失败只作告警，避免重试时 index hash 失效）
    let sidebarNote = ''
    let warning: string | undefined
    if (pv.sidebar.addedCount > 0) {
      try {
        sidebarNote = await applySidebarMerge(pv.sidebar.prefix, pv.sidebar.mergedItems)
      } catch (e) {
        warning = `栏目页已更新，但侧边栏自动保存失败：${(e as Error).message}；请在页面底部「保存」重试`
      }
    }

    syncState.value = { show: false, preview: null, syncing: false, column: null }
    const indexNote =
      res.indexWrites.length === 0
        ? pv.autoList
          ? ''
          : '（已关闭自动列表，未修改栏目页）'
        : res.created
          ? '（已创建栏目页）'
          : `（已更新 ${res.indexWrites.length} 个栏目页）`
    message.success(`已同步栏目${indexNote}${sidebarNote}`, { duration: 6000 })
    if (warning) message.warning(warning, { duration: 8000 })
    await Promise.all([refreshPages(), refreshFiles(), loadColumns()])
  } catch (e) {
    st.syncing = false
    message.error((e as Error).message)
  }
}

// ---------- 删除栏目 ----------

function deleteColumn(c: ColumnEntry): void {
  dialog.warning({
    title: '删除栏目确认',
    content: `将删除栏目目录 ${c.dir}/ 及其栏目页 index.md。栏目内还有文章时无法删除；工具内不提供回收站。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await api.deleteColumn(c.dir)
        await Promise.all([refreshPages(), refreshFiles(), loadColumns()])
        message.success(`已删除栏目 ${c.dir}`)
      } catch (e) {
        message.error((e as Error).message)
      }
    }
  })
}
</script>

<template>
  <div>
    <div class="card list-card">
      <div class="toolbar">
        <span class="small muted">栏目即文档目录，目录名保持英文以确保路由稳定</span>
        <div class="spacer" />
        <span class="small muted">共 {{ columns.length }} 个栏目 · 列表可逐栏目选择自动 / 手动</span>
        <NButton size="small" :loading="loading" @click="loadColumns">刷新</NButton>
        <NButton size="small" type="primary" @click="openCreate">新建栏目</NButton>
      </div>

      <NEmpty
        v-if="columns.length === 0 && !loading"
        description="还没有栏目：可先「新建栏目」，或在文章创建时选择目录"
        class="empty-block"
      />
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>栏目名称</th>
              <th style="width: 140px">目录</th>
              <th style="width: 120px">文章数</th>
              <th style="width: 150px">栏目页</th>
              <th style="width: 110px">自动列表</th>
              <th style="width: 132px; text-align: right">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="row in rows" :key="row.kind === 'group' ? row.key : row.col.dir">
              <tr v-if="row.kind === 'group'" class="group-row">
                <td colspan="6">
                  <span class="group-head">
                    <span class="group-icon" aria-hidden="true">📁</span>
                    <span class="group-name">{{ groupTitle(row.title) }}</span>
                    <span class="group-meta">/{{ row.title }}/ · {{ row.count }} 个子栏目</span>
                  </span>
                </td>
              </tr>
              <tr v-else :class="{ 'is-child': row.depth > 0 }">
                <td :style="indentStyle(row.depth)">
                  <span v-if="row.depth > 0" class="tree-branch" aria-hidden="true">└</span>
                  <NInput
                    :value="draftOf(row.col)"
                    size="small"
                    :placeholder="displayName(row.col)"
                    style="width: 180px; max-width: 100%"
                    @update:value="(v: string) => onLabelInput(row.col, v)"
                    @blur="applyLabel(row.col)"
                    @keyup.enter="applyLabel(row.col)"
                  />
                </td>
                <td class="cell-path">/{{ row.col.dir }}/</td>
                <td :title="`直属 ${row.col.articles} 篇 · 子栏目 ${row.col.descendantArticles} 篇`">
                  {{ row.col.articles
                  }}<span v-if="row.col.descendantArticles > 0" class="muted">
                    + {{ row.col.descendantArticles }}</span>
                </td>
                <td>
                  <div class="tag-row">
                    <span v-if="row.col.aggregate" class="tag blue">聚合栏目</span>
                    <span class="tag" :class="row.col.hasIndex ? 'green' : 'orange'">
                      {{ row.col.hasIndex ? '已有栏目页' : '无栏目页' }}
                    </span>
                  </div>
                </td>
                <td>
                  <div class="auto-cell" :title="row.col.autoList
                    ? '发布文章时自动重建该栏目页的列表'
                    : '不自动修改该栏目页，适合手动维护列表'">
                    <NSwitch
                      :value="row.col.autoList"
                      size="small"
                      @update:value="(v: boolean) => toggleAutoList(row.col, v)"
                    />
                    <span class="auto-hint">{{ row.col.autoList ? '自动' : '手动' }}</span>
                  </div>
                </td>
                <td>
                  <div class="ops">
                    <button
                      type="button"
                      class="link"
                      :disabled="totalArticles(row.col) === 0"
                      :title="
                        totalArticles(row.col) === 0
                          ? '本栏目及子栏目都没有文章，无需同步'
                          : row.col.descendantArticles > 0
                            ? '扫描本栏目直属文章和子栏目文章，补齐栏目页列表与侧边栏'
                            : '扫描本栏目目录，补齐栏目页列表与侧边栏'
                      "
                      @click="syncColumn(row.col)"
                    >
                      同步
                    </button>
                    <button type="button" class="link" @click="openContent(c.dir)">查看</button>
                    <button type="button" class="link danger" @click="deleteColumn(row.col)">删除</button>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <div class="table-foot">
        <div class="hint">栏目名（中文）修改后点底部「保存」确认写入；目录名与路由绑定，不可重命名。</div>
      </div>
    </div>

    <ColumnSyncModal
      v-model:show="syncState.show"
      :preview="syncState.preview"
      :syncing="syncState.syncing"
      :column-label="syncState.column ? displayName(syncState.column) : ''"
      @confirm="confirmSync"
    />

    <ConfigSaveBar />

    <!-- 新建栏目弹窗 -->
    <NModal
      v-model:show="createVisible"
      preset="card"
      title="新建栏目"
      style="width: 480px"
      :bordered="false"
    >
      <div class="form-item">
        <label class="form-label">上级栏目</label>
        <NSelect
          v-model:value="createForm.parentDir"
          :options="parentOptions"
          filterable
          placeholder="（根目录，创建顶级栏目）"
        />
        <div class="hint">
          留空即顶级栏目；选择某个栏目后，新栏目将作为它的子栏目（目录/路由为「上级/目录名」）。
          最多支持 {{ MAX_COLUMN_DEPTH }} 级，已是第三级的栏目不会再出现在上级列表中。
        </div>
      </div>
      <div class="form-item">
        <label class="form-label"><span style="color: var(--error); margin-right: 3px">*</span>栏目名（中文）</label>
        <NInput
          v-model:value="createForm.label"
          placeholder="如：产品动态"
          maxlength="30"
          @keyup.enter="createColumn"
        />
      </div>
      <div class="form-item" style="margin-bottom: 0">
        <label class="form-label"><span style="color: var(--error); margin-right: 3px">*</span>目录名</label>
        <NInput
          v-model:value="createForm.slug"
          placeholder="如 news（小写字母、数字、连字符）"
          maxlength="60"
          @keyup.enter="createColumn"
        />
        <div class="hint">
          目录名与路由绑定，创建后不可重命名。将生成栏目目录与栏目页；创建后会拉起保存确认，确认后中文名生效。
        </div>
      </div>
      <template #footer>
        <div class="modal-actions">
          <NButton size="small" @click="createVisible = false">取消</NButton>
          <NButton size="small" type="primary" :loading="creating" @click="createColumn">创建栏目</NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
/* 分组目录（没有 index.md 的纯父目录）：补一行组头，子栏目缩进在它下面 */
.group-row td {
  background: var(--soft);
  padding: 8px 14px;
}
.link:disabled {
  color: var(--text4);
  cursor: not-allowed;
  text-decoration: none;
}
.tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.auto-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}
.auto-hint {
  font-size: 12px;
  color: var(--text3);
}
.group-head {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text2);
}
.group-icon {
  font-size: 13px;
  line-height: 1;
}
.group-name {
  font-weight: 600;
  color: var(--text1);
}
.group-meta {
  color: var(--text4);
}
.tree-branch {
  display: inline-block;
  width: 16px;
  margin-left: -16px;
  color: var(--text4);
  font-size: 12px;
  text-align: center;
}
/* 子栏目行的目录路径弱化一级，突出层级归属 */
.is-child .cell-path {
  color: var(--text3);
}

</style>
