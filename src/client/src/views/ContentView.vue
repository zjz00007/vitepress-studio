<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  NButton,
  NDropdown,
  NEmpty,
  NInput,
  NModal,
  NPagination,
  NSelect,
  NTag,
  createDiscreteApi
} from 'naive-ui'
import CreatePostModal from '../components/CreatePostModal.vue'
import PublishModal from '../components/PublishModal.vue'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'
import { api, ApiError } from '../api'
import { onSyncEvent, useStudio, refreshFiles, refreshPages, openPostEditor } from '../store'
import { columnOptions, createColumnLabelResolver } from '../lib/columns'
import { applyPublishPreview, hasPublishChanges, previewPublish } from '../composables/publishFlow'
import type { PostSummary, PublishPreviewResponse } from '../../../shared/types'

const { dialog, message } = createDiscreteApi(['dialog', 'message'])
const studio = useStudio()

// ---------- 文章列表（CMS） ----------

const posts = ref<PostSummary[]>([])
const postsLoading = ref(false)
const keyword = ref('')
const dirFilter = ref<string | null>(studio.contentDirFilter)
const showCreate = ref(false)

async function loadPosts(): Promise<void> {
  postsLoading.value = true
  try {
    posts.value = (await api.listPosts()).posts
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    postsLoading.value = false
  }
}

onMounted(() => void loadPosts())

/** 文章所属栏目显示名：最长前缀命中中文名，否则回退完整目录路径（与栏目管理同一套解析器） */
const columnLabelOf = computed(() => createColumnLabelResolver(studio.config.columns, 'full'))

// 目录筛选：与新增文章「所属栏目」共用统一栏目逻辑；「全部文章」覆盖根目录与所有栏目
const dirOptions = computed(() => {
  const opts = [
    { label: '全部文章', value: '' },
    ...columnOptions(studio.pages, studio.config.columns).filter((o) => o.value !== '')
  ]
  // 纯聚合目录（自身无 md，只有子栏目文章）不在 pages 的「文件节点」判定里，
  // 但栏目管理会列出来；「查看」带入时补一个选项，避免下拉显示空白。
  const known = new Set(opts.map((o) => o.value))
  for (const dir of Object.keys(studio.config.columns ?? {})) {
    if (known.has(dir)) continue
    known.add(dir)
    opts.push({
      label: columnLabelOf.value(dir),
      value: dir,
      depth: dir.split('/').length - 1
    })
  }
  // 未配置中文名的聚合目录：从文章路径补祖先目录（有子文章但自身没有 md）
  for (const p of posts.value) {
    const parts = p.relPath.split('/')
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (known.has(dir)) continue
      known.add(dir)
      opts.push({ label: columnLabelOf.value(dir), value: dir, depth: i - 1 })
    }
  }
  return opts
})

function columnLabel(p: PostSummary): string {
  const dir = p.relPath.includes('/') ? p.relPath.slice(0, p.relPath.lastIndexOf('/')) : ''
  return columnLabelOf.value(dir)
}

/** 列表里的路由展示：栏目页显示成 /dir/（VitePress 的实际路由），普通文章 /xxxx */
function displayRoute(p: PostSummary): string {
  if (!p.isColumnPage) return `/${p.route}`
  return `/${p.relPath.slice(0, p.relPath.lastIndexOf('/'))}/`
}

const filteredPosts = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const dir = dirFilter.value ?? ''
  return posts.value.filter(
    (p) =>
      (!dir || p.relPath.startsWith(dir + '/')) &&
      (!kw || p.title.toLowerCase().includes(kw) || p.relPath.toLowerCase().includes(kw))
  )
})

// ---------- 前端分页（列表数据全量加载，本地工具数据量有限） ----------

const PAGE_SIZE = 20
const page = ref(1)

const pagedPosts = computed(() =>
  filteredPosts.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE)
)

// 搜索 / 栏目筛选变化时回到第一页
watch([keyword, dirFilter], () => {
  page.value = 1
})

// 记住当前筛选：离开编辑页返回列表时保持；从菜单进入会由 navigate() 清空
watch(dirFilter, (dir) => {
  studio.contentDirFilter = dir || null
})

// 结果变少导致当前页越界时收敛到最后一页（computed 内不写状态）
watch(
  () => filteredPosts.value.length,
  (total) => {
    const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
    if (page.value > maxPage) page.value = maxPage
  }
)

function formatTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 点开文章 → 独立编辑页 */
function openPost(relPath: string): void {
  openPostEditor(relPath)
}

// 文章创建成功：CreatePostModal 已刷新 files/pages，直接进入编辑页
// （列表组件会随视图切换卸载，这里再拉一次 /api/posts 是白费请求）
function onPostCreated(relPath: string): void {
  openPost(relPath)
}

// ---------- 行内「更多」菜单（主操作 + 更多菜单，与原型一致） ----------

const menuOptions = [
  { label: '发布到栏目', key: 'publish' },
  { label: '重命名 / 移动', key: 'rename' },
  { label: '删除', key: 'delete', props: { style: 'color: var(--error)' } }
]

function onMenu(key: string | number, p: PostSummary): void {
  if (key === 'publish') void tryPublish(p)
  else if (key === 'rename') openRename(p)
  else if (key === 'delete') doDelete(p)
}

// ---------- 列表内重命名 / 删除 ----------

const renameModal = ref<{ visible: boolean; from: string; value: string }>({
  visible: false,
  from: '',
  value: ''
})

function openRename(p: PostSummary): void {
  renameModal.value = { visible: true, from: p.relPath, value: p.relPath }
}

function doRename(): void {
  const m = renameModal.value
  const target = m.value.trim().replace(/^\/+|\/+$/g, '')
  if (!target) return
  if (!/\.(md|markdown)$/i.test(target)) {
    return void message.warning('文档名需以 .md 结尾')
  }
  if (target === m.from) {
    renameModal.value.visible = false
    return
  }
  dialog.warning({
    title: '确认重命名 / 移动',
    content: `将把 ${m.from} 移动到 ${target}，文档内的相对引用会自动修正。`,
    positiveText: '执行',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        const res = await api.renameFile({ from: m.from, to: target })
        renameModal.value.visible = false
        // 移动可能新建/清空目录，筛选下拉依赖 pages，必须一起刷新
        await Promise.all([refreshFiles(), refreshPages(), loadPosts()])
        message.success(`已移动${res.linksFixed > 0 ? `，并修正 ${res.linksFixed} 处内部链接` : ''}`)
      } catch (e) {
        message.error((e as Error).message)
      }
    }
  })
}

function doDelete(p: PostSummary): void {
  dialog.warning({
    title: '删除确认',
    content: `确定删除文章 ${p.relPath}？此操作可在外部文件系统手动恢复，但工具不做回收站。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await api.deleteFile(p.relPath)
        await Promise.all([refreshFiles(), refreshPages(), loadPosts()])
        message.success('已删除')
      } catch (e) {
        message.error((e as Error).message)
      }
    }
  })
}

// ---------- 发布到栏目（与 PostEditorView 同一套流程） ----------

const publishState = ref<{
  show: boolean
  relPath: string
  preview: PublishPreviewResponse | null
  publishing: boolean
}>({ show: false, relPath: '', preview: null, publishing: false })

async function tryPublish(p: PostSummary): Promise<void> {
  try {
    // 只调一次 preview（此前先 check 再 preview，服务端会把同一批文件扫两遍）
    const preview = await previewPublish(p.relPath)
    if (!hasPublishChanges(preview)) {
      message.info('该文章已收录到栏目页与侧边栏，无需重复发布')
      return
    }
    publishState.value = { show: true, relPath: p.relPath, preview, publishing: false }
  } catch (e) {
    // 根目录文章 / index.md 等不适用场景由服务端以 400 说明
    if (e instanceof ApiError && e.status === 400) {
      message.info(e.message)
      return
    }
    message.error((e as Error).message)
  }
}

async function confirmPublish(): Promise<void> {
  const pv = publishState.value.preview
  if (!pv) return
  publishState.value.publishing = true
  try {
    const result = await applyPublishPreview(publishState.value.relPath, pv)
    publishState.value = { show: false, relPath: '', preview: null, publishing: false }
    message.success(result.message, { duration: 6000 })
    if (result.warning) message.warning(result.warning, { duration: 8000 })
    await Promise.all([refreshFiles(), loadPosts()])
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    publishState.value.publishing = false
  }
}

// ---------- SSE：文件变化时防抖刷新列表 ----------

let postsTimer: ReturnType<typeof setTimeout> | null = null

const offSync = onSyncEvent((type) => {
  if (type === 'file-changed') {
    if (postsTimer) clearTimeout(postsTimer)
    postsTimer = setTimeout(() => void loadPosts(), 800)
  }
})
onUnmounted(() => {
  offSync()
  if (postsTimer) clearTimeout(postsTimer)
})
</script>

<template>
  <div>
    <div class="card list-card">
      <!-- 工具栏 -->
      <div class="toolbar">
        <NInput
          v-model:value="keyword"
          clearable
          size="small"
          placeholder="搜索标题或路径"
          style="width: 240px"
        />
        <NSelect
          :value="dirFilter"
          :options="dirOptions"
          size="small"
          style="width: 200px"
          @update:value="(v: string | null) => (dirFilter = v)"
        />
        <div class="spacer" />
        <span v-if="postsLoading" class="small muted">加载中…</span>
        <span class="small muted">共 {{ filteredPosts.length }} 项</span>
        <NButton size="small" type="primary" @click="showCreate = true">新增文章</NButton>
      </div>

      <!-- 列表 -->
      <NEmpty
        v-if="!postsLoading && filteredPosts.length === 0"
        :description="posts.length === 0 ? '还没有文章，点击右上角「新增文章」创建第一篇' : '没有匹配的文章'"
        class="empty-block"
      />
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>标题</th>
              <th style="width: 120px">栏目</th>
              <th style="width: 84px">状态</th>
              <th style="width: 140px">更新时间</th>
              <th style="width: 110px; text-align: right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in pagedPosts" :key="p.relPath">
              <td>
                <button type="button" class="cell-main link" @click="openPost(p.relPath)">
                  {{ p.title }}
                  <NTag
                    v-if="p.isColumnPage"
                    size="tiny"
                    type="info"
                    :bordered="false"
                    style="margin-left: 6px"
                  >栏目页</NTag>
                  <NTag v-else-if="p.draft" size="tiny" type="warning" :bordered="false" style="margin-left: 6px">草稿</NTag>
                </button>
                <div class="cell-sub cell-path">{{ displayRoute(p) }}</div>
                <div v-if="p.description" class="cell-sub" style="max-width: 480px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  {{ p.description }}
                </div>
              </td>
              <td>{{ columnLabel(p) }}</td>
              <td>
                <span
                  class="tag"
                  :class="p.isColumnPage ? 'blue' : p.draft ? 'orange' : 'green'"
                >{{ p.isColumnPage ? '栏目页' : p.draft ? '草稿' : '已发布' }}</span>
              </td>
              <td class="small">{{ formatTime(p.mtime) }}</td>
              <td>
                <div class="ops">
                  <button type="button" class="link" @click="openPost(p.relPath)">编辑</button>
                  <NDropdown
                    v-if="!p.isColumnPage"
                    trigger="click"
                    :options="menuOptions"
                    @select="(k: string | number) => onMenu(k, p)"
                  >
                    <NButton size="tiny" quaternary title="更多操作">⋯</NButton>
                  </NDropdown>
                  <!--
                    栏目页没有「更多」菜单，但操作列是右对齐的：少了 ⋯ 会让「编辑」右移一个按钮宽度，
                    和其它行错开。这里留一个同尺寸的隐藏占位（.ops-placeholder 只设 visibility: hidden，
                    保留占位宽高，也不可点击 / 不进无障碍树）。
                  -->
                  <NButton v-else size="tiny" quaternary class="ops-placeholder" aria-hidden="true">⋯</NButton>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 分页 -->
      <div v-if="filteredPosts.length > PAGE_SIZE" class="table-foot">
        <div class="pagination">
          <NPagination
            :page="page"
            :item-count="filteredPosts.length"
            :page-size="PAGE_SIZE"
            show-quick-jump
            @update:page="(p: number) => (page = p)"
          />
        </div>
      </div>
    </div>

    <!-- 新增文章弹窗 -->
    <CreatePostModal v-model:show="showCreate" @created="onPostCreated" />

    <!-- 重命名 / 移动弹窗 -->
    <NModal
      v-model:show="renameModal.visible"
      preset="card"
      title="重命名 / 移动（可输入新路径）"
      style="width: 480px"
      :bordered="false"
    >
      <NInput
        v-model:value="renameModal.value"
        placeholder="相对文档根目录的路径，如 guide/basics/intro.md"
        @keyup.enter="doRename"
      />
      <div class="modal-actions mt16">
        <NButton @click="renameModal.visible = false">取消</NButton>
        <NButton type="primary" @click="doRename">确定</NButton>
      </div>
    </NModal>

    <!-- 发布到栏目弹窗 -->
    <PublishModal
      v-model:show="publishState.show"
      :preview="publishState.preview"
      :publishing="publishState.publishing"
      @confirm="confirmPublish"
    />

    <!-- 发布流程产生的待保存侧边栏配置（不常驻，避免和普通文章保存混淆） -->
    <ConfigSaveBar dirty-only />
  </div>
</template>
