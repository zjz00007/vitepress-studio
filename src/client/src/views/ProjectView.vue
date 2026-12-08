<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NAlert, NButton, NCode, NCollapse, NCollapseItem, NModal, createDiscreteApi } from 'naive-ui'
import { api, ApiError } from '../api'
import { loadAll, navigate, useStudio } from '../store'
import { columnOptions } from '../lib/columns'
import { reportSmoke } from '../lib/smoke'
import MigrateWizardModal from '../components/MigrateWizardModal.vue'
import {
  ATTACH_PROMPT_DEFAULT,
  defaultPromptStorage,
  dismissAttachPrompt,
  needsAttachPrompt,
  readAttachPrompt,
  writeAttachPrompt,
  type AttachPromptState
} from '../lib/onboarding'
import type { DiffEntry, ManagedPreviewResponse, ShadowPreviewResponse } from '../../../shared/types'

const studio = useStudio()
const { message, dialog } = createDiscreteApi(['message', 'dialog'])

/** 构建期注入的版本号（vite.config.client.ts define → package.json version） */
const studioVersion = __STUDIO_VERSION__
const copyrightYear = new Date().getFullYear()

// ---------- 图标（与原型 icon sprite 同源） ----------
const icons: Record<string, string> = {
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z"/>',
  columns: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="8" y1="13" x2="16" y2="13"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  layout: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="9" x2="9" y2="21"/>',
  hammer: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>'
}

// ---------- 概览统计（best-effort，失败时显示占位） ----------
const postCount = ref<number | null>(null)
const imageCount = ref<number | null>(null)
const imageSizeBytes = ref(0)
const backupCount = ref<number | null>(null)
const build = ref<{ lastResult: boolean | null; finishedAt: string | null; running: boolean } | null>(null)

const columnCount = computed(() => columnOptions(studio.pages, studio.config.columns).length)

const buildLabel = computed(() => {
  if (!build.value) return '—'
  if (build.value.running) return '构建中…'
  if (build.value.lastResult === true) return '构建成功'
  if (build.value.lastResult === false) return '构建失败'
  return '从未构建'
})

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

function fmtTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

onMounted(async () => {
  void api.listPosts().then((r) => (postCount.value = r.posts.length)).catch(() => {})
  void api
    .listImages()
    .then((r) => {
      imageCount.value = r.images.length
      imageSizeBytes.value = r.images.reduce((s, i) => s + i.size, 0)
    })
    .catch(() => {})
  void api.listBackups().then((r) => (backupCount.value = (r.records as unknown[]).length)).catch(() => {})
  void api.buildStatus().then((r) => (build.value = r)).catch(() => {})

  // 老项目首次进入：自动弹一次迁移接管向导（已提示过 / 已接入则只展示卡片）
  loadPromptState()
  if (needsPrompt.value && !promptState.value.migratePrompted) {
    showMigrateModal.value = true
  }
})

/** 快捷入口（与原型一致：动宾短语 + 图标） */
const entries = [
  { key: 'content', icon: icons.edit, title: '写文章', desc: '新增并编辑文档' },
  { key: 'columns', icon: icons.columns, title: '管栏目', desc: '创建栏目与栏目页' },
  { key: 'media', icon: icons.image, title: '传图片', desc: '媒体库统一管理' },
  { key: 'theme', icon: icons.layout, title: '配主题', desc: '配色 / 首页 / 页脚' },
  { key: 'build', icon: icons.hammer, title: '构建站点', desc: '生成静态产物' },
  { key: 'backup', icon: icons.database, title: '备份回滚', desc: '查看历史并恢复' }
]

// ---------- 接入方式（托管 / 注入 / 未接入） ----------
const showManagedModal = ref(false)
const managedPreview = ref<ManagedPreviewResponse | null>(null)
const managedBusy = ref(false)

async function openManagedFlow(): Promise<void> {
  managedBusy.value = true
  try {
    const p = await api.managedPreview()
    if (!p.canManage) {
      message.warning(p.reason ?? '当前项目不适用托管模式')
      return
    }
    managedPreview.value = p
    showManagedModal.value = true
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    managedBusy.value = false
  }
}

async function confirmManagedEnable(): Promise<void> {
  if (!managedPreview.value) return
  managedBusy.value = true
  try {
    await api.managedEnable(managedPreview.value.revertContent ? { revertContent: managedPreview.value.revertContent } : {})
    message.success('托管模式已启用，之后所有配置只写入 studio.config.json')
    showManagedModal.value = false
    await loadAll()
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    managedBusy.value = false
  }
}

function exitManaged(): void {
  dialog.warning({
    title: '退出托管模式？',
    content: '将删除自动生成的 .vitepress/config 包装配置（删除前自动备份），站点将不再加载 Studio 的可视化配置。可随时重新接入。',
    positiveText: '退出托管',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await api.managedDisable()
        message.success('已退出托管模式')
        await loadAll()
      } catch (e) {
        message.error((e as Error).message)
      }
    }
  })
}

// ---------- 迁移接管向导（求值快照 + 混合接管） ----------
const showMigrateModal = ref(false)

// ---------- 老项目首次接入引导 ----------
// 判定与「记住是否提示过」都是纯函数（lib/onboarding.ts），此处只做接线。
// 自动弹一次的前提是 needsAttachPrompt —— 新项目由 setupTakeover 播种过
// studio.config.json，天然不满足，不会被误弹。
const promptRoot = computed(() => studio.project?.root ?? '')
const needsPrompt = computed(() =>
  needsAttachPrompt({
    setupRequired: studio.setupRequired,
    attachMode: studio.attachMode,
    configRelPath: studio.project?.configRelPath ?? null,
    studioConfigExists: studio.studioConfigExists
  })
)
const promptState = ref<AttachPromptState>({ ...ATTACH_PROMPT_DEFAULT })

function loadPromptState(): void {
  promptState.value = readAttachPrompt(defaultPromptStorage(), promptRoot.value)
}

/**
 * 卡片上的「不再提示」：语义在 lib/dismissAttachPrompt（两个标记一起置位，
 * 否则下次刷新仍会自动弹向导）。向导仍可从快捷入口手动打开。
 */
function dismissPromptCard(): void {
  promptState.value = dismissAttachPrompt(defaultPromptStorage(), promptRoot.value)
}

/** 向导弹窗被任何方式关闭（取消 / Esc / 应用成功）都记为已提示过，之后不再自动弹 */
function onMigrateShowUpdate(v: boolean): void {
  showMigrateModal.value = v
  if (!v) {
    promptState.value = writeAttachPrompt(defaultPromptStorage(), promptRoot.value, {
      migratePrompted: true
    })
  }
}

// ---------- 遮蔽键接管：把 config.mts 的字面量键交给 Studio 管理 ----------
const showShadowModal = ref(false)
const shadowPreview = ref<ShadowPreviewResponse | null>(null)
const shadowBusy = ref(false)

async function openShadowFlow(): Promise<void> {
  shadowBusy.value = true
  try {
    shadowPreview.value = await api.shadowPreview()
    showShadowModal.value = true
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    shadowBusy.value = false
  }
}

async function confirmShadowApply(): Promise<void> {
  const p = shadowPreview.value
  if (!p) return
  shadowBusy.value = true
  try {
    const res = await api.shadowApply({
      keys: p.keys,
      after: p.after,
      proposed: p.proposed,
      configHash: p.configHash
    })
    const sr = reportSmoke(res.smoke)
    message.success(
      `已接管 ${p.keys.length} 个字段并写入 studio.config.json（备份 ${res.backupId}）` + sr.note
    )
    if (sr.alert) dialog.error(sr.alert)
    showShadowModal.value = false
    shadowPreview.value = null
    await loadAll()
  } catch (e) {
    message.error((e as Error).message)
    // 预览已过期（配置文件被外部改动），关掉让用户重新预览
    if (e instanceof ApiError && e.status === 409) showShadowModal.value = false
  } finally {
    shadowBusy.value = false
  }
}

function diffLabel(d: DiffEntry): string {
  if (d.type === 'add') return '新增'
  if (d.type === 'remove') return '删除'
  return '变更'
}

function diffValue(v: unknown): string {
  if (v === undefined) return '（无）'
  if (typeof v === 'string') return v
  try {
    const s = JSON.stringify(v)
    return s.length > 120 ? s.slice(0, 120) + '…' : s
  } catch {
    return String(v)
  }
}
</script>

<template>
  <div>
    <!-- 老项目接入引导：自动弹过向导后（或已点「不再提示」）降级为这张卡片。
         判定 needsAttachPrompt 已排除已接入 / 新项目，所以不会对正常项目常驻。 -->
    <NAlert
      v-if="needsPrompt && !promptState.cardDismissed"
      type="warning"
      title="这个项目还没接入 Studio"
      style="margin-bottom: 16px"
    >
      <div style="font-size: 13px; line-height: 1.7">
        当前是<b>未接入</b>状态：你在 Studio 里改的配置不会生效（会被
        <span class="mono">{{ studio.project?.configRelPath }}</span> 里的手写配置盖住）。
        建议先运行<b>迁移接管向导</b>——它会把你现有的配置吸收进 Studio 并自动接入，全程 diff 预览 + 备份，可回滚。
      </div>
      <div style="margin-top: 10px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
        <NButton size="small" type="primary" @click="showMigrateModal = true">
          运行迁移接管向导
        </NButton>
        <NButton size="small" :loading="managedBusy" @click="openManagedFlow">仅接入，不吸收配置</NButton>
        <NButton size="small" quaternary @click="dismissPromptCard">不再提示</NButton>
        <span style="font-size: 12px; color: var(--text3)">两者都先展示 diff、自动备份，可随时回滚</span>
      </div>
    </NAlert>

    <NAlert v-if="studio.project && studio.project.shadowedKeys.length > 0" type="warning" title="配置被 config.mts 遮蔽" style="margin-bottom: 16px">
      <div style="font-size: 13px; line-height: 1.7">
        {{ studio.project.configRelPath }} 中仍存在字面量配置（{{ studio.project.shadowedKeys.join('、') }}），
        会整体覆盖 Studio 的可视化配置——在 Studio 里改了不会生效。
      </div>
      <div style="margin-top: 10px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
        <NButton size="small" type="primary" :loading="shadowBusy" @click="openShadowFlow">
          把这些字段交给 Studio 管理
        </NButton>
        <NButton v-if="studio.project?.configRelPath" size="small" quaternary @click="showMigrateModal = true">
          改用迁移接管向导一次吸收全部
        </NButton>
        <span style="font-size: 12px; color: var(--text3)">两者都先展示 diff、自动备份，可随时回滚</span>
      </div>
    </NAlert>

    <NModal v-model:show="showShadowModal" preset="card" title="把这些字段交给 Studio 管理" style="width: 760px">
      <template v-if="shadowPreview">
        <NAlert type="info" style="margin-bottom: 12px">
          将从 <b>{{ shadowPreview.configRelPath }}</b> 中移除字面量字段
          <b>{{ shadowPreview.keys.join('、') }}</b>，它们的当前生效值会并入
          <b>studio.config.json</b>（一律以站点当前生效值写入，接管前后站点表现不变）。
          移除后 Studio 的可视化配置即可真正生效；写入前自动备份，可在「备份回滚」恢复。
        </NAlert>
        <NAlert v-if="shadowPreview.manual.length > 0" type="warning" style="margin-bottom: 12px">
          以下字段的值包含函数等无法序列化的内容，会保留在 {{ shadowPreview.configRelPath }}，需手动处理：
          {{ shadowPreview.manual.join('、') }}
        </NAlert>
        <NAlert v-if="shadowPreview.valueChanges.length > 0" type="warning" style="margin-bottom: 12px">
          以下字段 Studio 侧存有不同值。该值一直被 {{ shadowPreview.configRelPath }} 遮蔽、从未生效，
          接管后会被站点当前生效值覆盖：
          <div v-for="c in shadowPreview.valueChanges" :key="c.key" style="margin-top: 4px">
            <b>{{ c.key }}</b>：Studio 侧「{{ diffValue(c.studio) }}」（未生效）→ 写入「{{ diffValue(c.live) }}」
          </div>
        </NAlert>

        <div class="card-sub" style="margin-bottom: 6px">studio.config.json 变更</div>
        <div v-if="shadowPreview.diff.length === 0" style="font-size: 13px; color: var(--text3); margin-bottom: 12px">
          无变更（这些字段 Studio 侧已存放的值与站点当前生效值一致）
        </div>
        <div v-else class="shadow-diff">
          <div v-for="d in shadowPreview.diff" :key="d.path" class="shadow-diff-row">
            <span class="tag" :class="d.type === 'add' ? 'green' : d.type === 'remove' ? 'red' : ''">{{ diffLabel(d) }}</span>
            <span class="mono shadow-diff-path">{{ d.path }}</span>
            <span class="shadow-diff-val">{{ diffValue(d.before) }}</span>
            <span>→</span>
            <span class="shadow-diff-val">{{ diffValue(d.after) }}</span>
          </div>
        </div>

        <NCollapse style="margin-top: 12px">
          <NCollapseItem title="查看改写后的配置文件" name="file">
            <NCode :code="shadowPreview.after" language="ts" word-wrap show-line-numbers />
          </NCollapseItem>
        </NCollapse>
      </template>

      <template #footer>
        <div style="display: flex; justify-content: flex-end; gap: 8px">
          <NButton :disabled="shadowBusy || !shadowPreview" @click="showShadowModal = false">取消</NButton>
          <NButton type="primary" :loading="shadowBusy" :disabled="!shadowPreview" @click="confirmShadowApply">
            确认并写入
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 统计卡 -->
    <div class="grid g4">
      <div class="stat">
        <div class="stat-label">文章总数</div>
        <div class="stat-value">{{ postCount ?? '—' }}</div>
        <div class="stat-foot">分布于 {{ columnCount }} 个栏目</div>
      </div>
      <div class="stat">
        <div class="stat-label">栏目数</div>
        <div class="stat-value">{{ columnCount }}</div>
        <div class="stat-foot">来自 {{ studio.project?.srcDir ?? 'docs' }}/ 目录</div>
      </div>
      <div class="stat">
        <div class="stat-label">最近构建</div>
        <div
          class="stat-value"
          :style="`font-size:20px;color:${build?.running ? 'var(--info)' : build?.lastResult === true ? 'var(--primary)' : build?.lastResult === false ? 'var(--error)' : 'var(--text3)'}`"
        >
          {{ buildLabel }}
        </div>
        <div class="stat-foot">{{ build?.finishedAt ? `${fmtTime(build.finishedAt)} 完成` : '前往「构建发布」开始' }}</div>
      </div>
      <div class="stat">
        <div class="stat-label">媒体资源</div>
        <div class="stat-value">{{ imageCount ?? '—' }}</div>
        <div class="stat-foot">占用 {{ fmtBytes(imageSizeBytes) }}</div>
      </div>
    </div>

    <div class="grid g2 mt16">
      <!-- 项目信息 -->
      <div class="card" style="margin-bottom: 0">
        <div class="card-title">项目信息 <span class="card-sub">来自 config.mts 与 package.json</span></div>
        <table class="kv" v-if="studio.project">
          <tbody>
            <tr><td>项目路径</td><td class="mono">{{ studio.project.root }}</td></tr>
            <tr><td>文档目录</td><td class="mono">{{ studio.project.srcDir }}/</td></tr>
            <tr>
              <td>VitePress</td>
              <td>{{ studio.project.vitepressVersion ?? '未知' }} <span class="tag green">受支持</span></td>
            </tr>
            <tr><td>包管理器</td><td>{{ studio.project.packageManager }}</td></tr>
            <tr><td>配置文件</td><td class="mono">{{ studio.project.configRelPath ?? '未找到' }}</td></tr>
            <tr>
              <td>studio.config.json</td>
              <td>
                <span class="tag" :class="studio.studioConfigExists ? 'green' : 'gray'">
                  {{ studio.studioConfigExists ? '已生成' : '未生成' }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
        <div class="status-line">
          <span v-if="studio.managed" class="tag green">托管模式 · 零文件修改（删除 config/index.* 即脱离）</span>
          <span v-else-if="studio.injected" class="tag blue">注入模式 · config.mts 已含合并入口</span>
          <span v-else class="tag orange">未接入 —— 保存配置时将引导完成一次性接入</span>
          <template v-if="studio.managed">
            <NButton size="tiny" quaternary @click="exitManaged">退出托管</NButton>
          </template>
          <template v-else-if="studio.injected && studio.canManage">
            <NButton size="tiny" type="primary" secondary :loading="managedBusy" @click="openManagedFlow">切换到托管</NButton>
          </template>
          <template v-else-if="!studio.injected && studio.canManage">
            <NButton size="tiny" type="primary" :loading="managedBusy" @click="openManagedFlow">立即接入</NButton>
          </template>
          <span class="small muted">备份 {{ backupCount ?? '—' }} 份</span>
        </div>
      </div>

      <!-- 快捷入口 -->
      <div class="card" style="margin-bottom: 0">
        <div class="card-title">
          快捷入口
          <!--
            迁移向导原先挤在上面那条 status-line 里（tiny + secondary，夹在「立即接入」和
            「备份 N 份」之间），接管已有站点的用户根本找不到它。挪到卡片标题栏：
            标题栏是 flex space-between，按钮固定在右侧，且与其它入口并列。
          -->
          <NButton
            v-if="studio.project?.configRelPath"
            size="small"
            type="primary"
            secondary
            @click="showMigrateModal = true"
          >
            迁移接管向导
          </NButton>
        </div>
        <div class="grid g2">
          <button v-for="e in entries" :key="e.key" type="button" class="entry" @click="navigate(e.key)">
            <span class="entry-icon">
              <svg class="icon" viewBox="0 0 24 24" v-html="e.icon" />
            </span>
            <span>
              <span class="entry-title">{{ e.title }}</span>
              <span class="entry-desc">{{ e.desc }}</span>
            </span>
          </button>
        </div>
      </div>
    </div>

    <div class="row mt16" style="justify-content: flex-end">
      <NButton size="small" @click="navigate('diagnostics')">
        <svg class="icon" viewBox="0 0 24 24" style="width: 14px; height: 14px; margin-right: 4px" v-html="icons.activity" />
        项目诊断
      </NButton>
    </div>

    <!-- 版权 / 版本：打开后台即可确认当前跑的是哪个版本 -->
    <div class="ov-foot">
      <span>© {{ copyrightYear }} VitePress Studio</span>
      <span class="ov-foot-ver mono">v{{ studioVersion }}</span>
    </div>

    <!-- 托管模式接入/切换确认（变更预览硬绑定：展示将生成的完整文件） -->
    <NModal
      :show="showManagedModal"
      preset="card"
      title="启用托管模式"
      style="width: 680px"
      :bordered="false"
      @update:show="(v: boolean) => (showManagedModal = v)"
    >
      <NAlert type="info" style="margin-bottom: 12px" title="将生成一个包装配置文件（仅此一个，不修改你的任何文件）">
        <div style="font-size: 13px; line-height: 1.7">
          Studio 将在 <b class="mono">{{ managedPreview?.targetPath }}</b> 生成如下内容：利用 VitePress 优先解析
          config/index.* 的规则合并 studio.config.json 与你的配置（你的字面量键优先）。此操作仅一次，
          之后所有可视化配置只写入 studio.config.json；删除该文件即可完全脱离工具。
        </div>
      </NAlert>
      <NAlert v-if="managedPreview?.revertContent" type="warning" style="margin-bottom: 12px" title="同时还原 config.mts">
        检测到 config.mts 中的 Studio 注入，切换后将移除注入的两行（写入前自动备份，可回滚）。
      </NAlert>
      <div style="max-height: 300px; overflow: auto; margin-bottom: 12px">
        <NCode :code="managedPreview?.wrapperContent ?? ''" language="ts" style="font-size: 12px" />
      </div>
      <div class="modal-actions">
        <NButton @click="showManagedModal = false">取消</NButton>
        <NButton type="primary" :loading="managedBusy" @click="confirmManagedEnable">确认启用托管</NButton>
      </div>
    </NModal>

    <!-- :show + @update:show 而非 v-model：关闭时要落「已提示过」标记（见 onMigrateShowUpdate） -->
    <MigrateWizardModal :show="showMigrateModal" @update:show="onMigrateShowUpdate" />
  </div>
</template>

<style scoped>
.ov-foot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 28px;
  padding-top: 14px;
  font-size: 12px;
  color: var(--text3);
}
.ov-foot-ver { color: var(--text3); }
.shadow-diff {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  max-height: 240px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.8;
}
.shadow-diff-row {
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
}
.shadow-diff-path {
  color: var(--text2);
  min-width: 140px;
}
.shadow-diff-val {
  color: var(--text3);
  word-break: break-all;
}
</style>
