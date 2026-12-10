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
import {
  onSyncEvent,
  useStudio,
  refreshFiles,
  openPostEditor,
  cleanConfig,
  markDirty,
  onSaved
} from '../store'
import { columnOptions } from '../lib/columns'
import type { PostSummary, PublishPreviewResponse, SidebarItem } from '../../../shared/types'

const { dialog, message } = createDiscreteApi(['dialog', 'message'])
const studio = useStudio()

// ---------- 文章列表（CMS） ----------

const posts = ref<PostSummary[]>([])
const postsLoading = ref(false)
const keyword = ref('')
const dirFilter = ref<string | null>(null)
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

// 目录筛选：与新增文章「所属栏目」共用统一栏目逻辑；「全部文章」覆盖根目录与所有栏目
const dirOptions = computed(() => [
  { label: '全部文章', value: '' },
  ...columnOptions(studio.pages, studio.config.columns).filter((o) => o.value !== '')
])

/** 文章所属栏目显示名：优先命中已配置中文名的栏目路由 */
function columnLabel(p: PostSummary): string {
  const dir = p.relPath.includes('/') ? p.relPath.slice(0, p.relPath.lastIndexOf('/')) : ''
  if (dir) {
    const routes = Object.keys(studio.config.columns ?? {}).sort((a, b) => b.length - a.length)
    const hit = routes.find((r) => dir === r || dir.startsWith(r + '/'))
    if (hit) return studio.config.columns?.[hit]?.label ?? hit
    return dir.split('/')[0]
  }
  return '（根目录）'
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

const pagedPosts = computed(() => {
  const total = filteredPosts.value.length
  const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
  if (page.value > maxPage) page.value = maxPage
  return filteredPosts.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE)
})

// 搜索 / 栏目筛选变化时回到第一页
watch([keyword, dirFilter], () => {
  page.value = 1
})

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

// 文章创建成功：刷新列表并直接进入编辑页
async function onPostCreated(relPath: string): Promise<void> {
  await loadPosts()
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
        await refreshFiles()
        await loadPosts()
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
        await refreshFiles()
        await loadPosts()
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

/** 读取客户端当前侧边栏中某前缀的条目（不改动 store，可能含未保存修改） */
function clientSidebarFor(prefix: string): SidebarItem[] {
  const sb = studio.config.themeConfig?.sidebar
  const rec = (
    Array.isArray(sb) ? { '/': sb } : sb && typeof sb === 'object' ? sb : {}
  ) as Record<string, SidebarItem[]>
  return rec[prefix] ?? []
}

async function tryPublish(p: PostSummary): Promise<void> {
  try {
    const check = await api.publishCheck({ relPath: p.relPath, columns: studio.config.columns })
    if (!check.applicable) {
      message.info(check.reason ?? '该文章不适用于栏目发布')
      return
    }
    if (!check.needsPublish && check.sidebar.addedCount === 0) {
      message.info('该文章已收录到栏目页与侧边栏，无需重复发布')
      return
    }
    const preview = await api.publishPreview({
      relPath: p.relPath,
      sidebarExisting: clientSidebarFor(check.sidebar.prefix),
      columns: studio.config.columns
    })
    publishState.value = { show: true, relPath: p.relPath, preview, publishing: false }
  } catch (e) {
    message.error((e as Error).message)
  }
}

async function confirmPublish(): Promise<void> {
  const pv = publishState.value.preview
  if (!pv) return
  publishState.value.publishing = true
  try {
    // 1. 栏目页文章列表（目标页 + 父栏目聚合页；服务端自动备份 + 多文件乐观锁）
    const indexBaseHashes = Object.fromEntries(
      (pv.indexWrites ?? []).map((w) => [w.relPath, w.hash])
    )
    const res = await api.publishApply({
      relPath: publishState.value.relPath,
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
    await loadPosts()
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
        <span class="small muted">共 {{ filteredPosts.length }} 篇</span>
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
                  <NTag v-if="p.draft" size="tiny" type="warning" :bordered="false" style="margin-left: 6px">草稿</NTag>
                </button>
                <div class="cell-sub cell-path">/{{ p.route }}</div>
                <div v-if="p.description" class="cell-sub" style="max-width: 480px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  {{ p.description }}
                </div>
              </td>
              <td>{{ columnLabel(p) }}</td>
              <td>
                <span class="tag" :class="p.draft ? 'orange' : 'green'">{{ p.draft ? '草稿' : '已发布' }}</span>
              </td>
              <td class="small">{{ formatTime(p.mtime) }}</td>
              <td>
                <div class="ops">
                  <button type="button" class="link" @click="openPost(p.relPath)">编辑</button>
                  <NDropdown
                    trigger="click"
                    :options="menuOptions"
                    @select="(k: string | number) => onMenu(k, p)"
                  >
                    <NButton size="tiny" quaternary title="更多操作">⋯</NButton>
                  </NDropdown>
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
