<script setup lang="ts">
/**
 * 顶栏「后台验证」状态条。
 *
 * 保存接口现在只负责写盘，构建验证在后台跑。这个组件负责：
 * - 让用户随时看到最近一次保存的验证状态（排队 / 构建中 / 通过 / 失败）；
 * - 失败时给出日志尾部与「回滚本次保存」入口；
 * - 刷新页面 / SSE 断线后从 store 恢复状态（不依赖一次性 toast）。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createDiscreteApi, NButton, NModal } from 'naive-ui'
import { api } from '../api'
import { loadAll, refreshVerification, useStudio } from '../store'
import type { VerificationRecord, VerificationState } from '../../../shared/types'

const { message, dialog } = createDiscreteApi(['message', 'dialog'])
const studio = useStudio()

const open = ref(false)
const retrying = ref(false)
const rollingBack = ref(false)
const now = ref(Date.now())
const selectedId = ref<string | null>(null)
let ticker: ReturnType<typeof setInterval> | null = null
let lastAlertedId: string | null = null

const latest = computed(() => studio.verification)

const selected = computed<VerificationRecord | null>(() => {
  const id = selectedId.value
  if (id) {
    const hit = studio.verificationHistory.find((it) => it.id === id)
    if (hit) return hit
  }
  return studio.verification ?? studio.verificationHistory[0] ?? null
})

/** 顶栏 chip 只展示最近一次「有结果/正在跑」的状态；没有记录时不占位置 */
const visible = computed(() => {
  if (studio.verificationRunning || studio.verificationPending) return true
  return Boolean(latest.value)
})

const phase = computed<'queued' | 'running' | 'passed' | 'failed' | 'muted'>(() => {
  const rec = latest.value
  if (studio.verificationPending && (!rec || rec.state === 'queued')) return 'queued'
  if (studio.verificationRunning && (!rec || rec.state === 'running')) return 'running'
  if (!rec) return studio.verificationRunning ? 'running' : 'muted'
  switch (rec.state) {
    case 'queued':
      return 'queued'
    case 'running':
      return 'running'
    case 'passed':
      return studio.verificationRunning ? 'running' : 'passed'
    case 'failed':
    case 'timeout':
    case 'interrupted':
      return 'failed'
    default:
      return 'muted'
  }
})

const label = computed(() => {
  switch (phase.value) {
    case 'queued':
      return '等待验证'
    case 'running':
      return studio.verificationRunning && latest.value?.state === 'passed' ? '构建中' : '验证中'
    case 'passed':
      return '已验证'
    case 'failed':
      return labelForState(latest.value?.state)
    default:
      return '未验证'
  }
})

const tooltip = computed(() => {
  const rec = latest.value
  if (!rec) return '最近一次保存尚未验证'
  if (rec.state === 'interrupted') {
    return '上次验证被中断（服务重启或进程退出），点击查看详情并重新验证'
  }
  if (rec.state === 'failed' || rec.state === 'timeout') {
    return '后台构建验证失败，点击查看日志并回滚'
  }
  if (rec.state === 'passed') return `最近一次保存已验证通过（${formatTime(rec.finishedAt)}）`
  return '后台正在验证最近一次保存的配置'
})

const elapsed = computed(() => {
  const rec = selected.value
  if (!rec) return ''
  if (rec.state === 'running') {
    const start = rec.startedAt ? Date.parse(rec.startedAt) : now.value
    return formatDuration(now.value - start)
  }
  if (rec.durationMs != null) return formatDuration(rec.durationMs)
  return ''
})

const modalTitle = computed(() => {
  const rec = selected.value
  if (!rec) return '后台验证'
  return `后台验证 · 第 ${rec.revision} 次提交`
})

watch(
  () => studio.verification?.state,
  (state, prev) => {
    if (state === prev) return
    const rec = studio.verification
    if (!rec) return
    if ((state === 'failed' || state === 'timeout' || state === 'interrupted') && lastAlertedId !== rec.id) {
      lastAlertedId = rec.id
      message.error({
        content:
          state === 'interrupted'
            ? '最近一次保存的验证被中断（服务重启或进程退出）。点顶栏「验证中断」可重新验证。'
            : '最近一次保存的构建验证失败。点顶栏「验证失败」查看日志，可回滚到本次保存前。',
        duration: 10000
      })
    }
  }
)

watch(
  () => studio.verification?.id,
  () => {
    selectedId.value = null
  }
)

function openModal(): void {
  selectedId.value = null
  open.value = true
}

function labelForState(state?: VerificationState): string {
  switch (state) {
    case 'queued':
      return '等待验证'
    case 'running':
      return '验证中'
    case 'passed':
      return '已验证'
    case 'failed':
      return '验证失败'
    case 'timeout':
      return '验证超时'
    case 'interrupted':
      return '验证中断'
    case 'superseded':
      return '已被取代'
    default:
      return '未验证'
  }
}

function reasonLabel(reason: VerificationRecord['reason']): string {
  switch (reason) {
    case 'config':
      return '保存配置'
    case 'shadow':
      return '遮蔽键接管'
    case 'migrate':
      return '迁移接管'
    case 'manual':
      return '手动构建'
    case 'retry':
      return '重试验证'
  }
}

function stateClass(state?: VerificationState): string {
  if (state === 'passed') return 'ok'
  if (state === 'failed' || state === 'timeout' || state === 'interrupted') return 'bad'
  if (state === 'running') return 'running'
  return 'queued'
}

function formatTime(value: string | null): string {
  if (!value) return '—'
  try {
    return new Date(value).toLocaleString()
  } catch {
    return value
  }
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
}

async function retry(): Promise<void> {
  if (retrying.value) return
  retrying.value = true
  try {
    await api.verifyRetry()
    await refreshVerification()
    message.info('已重新排队验证，后台构建马上开始')
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    retrying.value = false
  }
}

function rollback(): void {
  const rec = selected.value
  if (!rec?.backupId) return
  if (studio.dirty) {
    message.warning('当前有未保存的修改，请先保存或放弃后再回滚，避免丢失本地编辑')
    return
  }
  dialog.warning({
    title: '回滚本次保存？',
    content:
      `将把文件恢复到第 ${rec.revision} 次提交之前的状态（备份 ${rec.backupId}）。` +
      '本次保存写入的配置、主题文件与注入内容都会一并还原。',
    positiveText: '回滚',
    negativeText: '取消',
    onPositiveClick: async () => {
      if (rollingBack.value) return
      rollingBack.value = true
      try {
        const res = await api.restoreBackup(rec.backupId as string)
        message.success(`已回滚 ${res.files.length} 个文件`)
        open.value = false
        await loadAll()
        // 回滚后重新验证恢复后的磁盘状态：如果指纹命中历史通过结果会直接复用，不额外跑构建
        try {
          await api.verifyRetry()
        } catch {
          /* 回滚已经成功；验证入队失败不改变回滚结果 */
        }
        await refreshVerification()
      } catch (e) {
        message.error((e as Error).message)
      } finally {
        rollingBack.value = false
      }
    }
  })
}

onMounted(() => {
  void refreshVerification()
  ticker = setInterval(() => {
    now.value = Date.now()
  }, 1000)
})

onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker)
})
</script>

<template>
  <button
    v-if="visible"
    type="button"
    class="verify-chip"
    :class="phase"
    :title="tooltip"
    @click="openModal"
  >
    <span class="dot" />
    <span>{{ label }}</span>
    <span v-if="elapsed && (phase === 'running' || phase === 'failed')" class="elapsed">{{ elapsed }}</span>
  </button>

  <NModal
    v-model:show="open"
    preset="card"
    :title="modalTitle"
    style="width: 760px; max-width: calc(100vw - 32px)"
  >
    <div v-if="selected" class="verify-body">
      <div class="verify-summary">
        <span class="state-pill" :class="stateClass(selected.state)">
          {{ labelForState(selected.state) }}
        </span>
        <span class="meta">来源：{{ reasonLabel(selected.reason) }}</span>
        <span class="meta">排队：{{ formatTime(selected.queuedAt) }}</span>
        <span class="meta">开始：{{ formatTime(selected.startedAt) }}</span>
        <span class="meta">结束：{{ formatTime(selected.finishedAt) }}</span>
        <span v-if="selected.durationMs != null" class="meta">耗时：{{ formatDuration(selected.durationMs) }}</span>
        <span v-if="selected.state === 'passed' && !selected.buildRan" class="meta">
          构建输入未变化，复用上次通过结果
        </span>
        <span v-if="selected.state === 'interrupted'" class="meta">
          服务重启或进程退出，本次验证未完成（未执行构建）
        </span>
        <span v-if="selected.supersededBy" class="meta">已被第 {{ selected.supersededBy }} 次提交取代</span>
      </div>

      <div v-if="selected.warnings?.length" class="warn-box">
        <div class="warn-title">保存前检查提示（不会阻断写入）</div>
        <div v-for="(w, i) in selected.warnings" :key="i" class="warn-line">{{ w }}</div>
      </div>

      <div v-if="selected.logTail.length" class="log-title">构建日志（最后 {{ selected.logTail.length }} 行）</div>
      <pre v-if="selected.logTail.length" class="verify-log">{{ selected.logTail.join('\n') }}</pre>
      <div v-else class="empty-log">
        {{
          selected.state === 'passed'
            ? selected.buildRan
              ? '构建通过，没有错误日志。'
              : '构建输入与上次通过时一致，本次未重新运行构建。'
            : selected.state === 'interrupted'
              ? '验证被中断（服务重启或进程退出），没有构建日志。可点击「重新验证」。'
              : '暂无日志。'
        }}
      </div>

      <div v-if="studio.verificationHistory.length > 1" class="history">
        <div class="log-title">最近验证记录</div>
        <button
          v-for="rec in studio.verificationHistory"
          :key="rec.id"
          type="button"
          class="history-row"
          :class="{ active: rec.id === selected.id }"
          @click="selectedId = rec.id"
        >
          <span class="state-pill small" :class="stateClass(rec.state)">{{ labelForState(rec.state) }}</span>
          <span class="history-rev">#{{ rec.revision }}</span>
          <span class="history-reason">{{ reasonLabel(rec.reason) }}</span>
          <span class="history-time">{{ formatTime(rec.finishedAt ?? rec.queuedAt) }}</span>
        </button>
      </div>
    </div>

    <template #footer>
      <div class="verify-actions">
        <NButton
          v-if="selected && selected.state !== 'running' && selected.state !== 'queued'"
          :loading="retrying"
          @click="retry"
        >
          重新验证
        </NButton>
        <NButton
          v-if="selected?.backupId && (selected.state === 'failed' || selected.state === 'timeout' || selected.state === 'interrupted' || selected.state === 'superseded')"
          type="error"
          ghost
          :loading="rollingBack"
          @click="rollback"
        >
          回滚本次保存
        </NButton>
        <NButton type="primary" @click="open = false">关闭</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.verify-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid #d9dde3;
  border-radius: 999px;
  background: #fff;
  color: #4b5563;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.verify-chip:hover {
  border-color: #18a058;
}
.verify-chip .dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #c9ced6;
}
.verify-chip.queued .dot {
  background: #f0a020;
}
.verify-chip.running {
  border-color: #f3d19e;
  background: #fffaf0;
  color: #a46600;
}
.verify-chip.running .dot {
  background: #f0a020;
  animation: verify-pulse 1.2s ease-in-out infinite;
}
.verify-chip.passed .dot {
  background: #18a058;
}
.verify-chip.failed {
  border-color: #f0b4b4;
  background: #fff7f7;
  color: #c0392b;
}
.verify-chip.failed .dot {
  background: #d03050;
}
.verify-chip.muted {
  color: #8a94a6;
}
.elapsed {
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
@keyframes verify-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.8);
  }
}
.verify-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.verify-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  font-size: 12px;
  color: #606a7b;
}
.state-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  background: #eef1f5;
  color: #4b5563;
  font-size: 12px;
  font-weight: 600;
}
.state-pill.small {
  height: 20px;
  font-size: 11px;
}
.state-pill.ok {
  background: #e8f7ef;
  color: #12804a;
}
.state-pill.bad {
  background: #fdecec;
  color: #c0392b;
}
.state-pill.running {
  background: #fff4e0;
  color: #a46600;
}
.state-pill.queued {
  background: #eef1f5;
  color: #606a7b;
}
.warn-box {
  padding: 10px 12px;
  border: 1px solid #f3d19e;
  border-radius: 8px;
  background: #fffaf0;
  color: #8a5a00;
  font-size: 12px;
  line-height: 1.7;
}
.warn-title {
  font-weight: 600;
  margin-bottom: 2px;
}
.warn-line {
  word-break: break-word;
}
.log-title {
  font-size: 12px;
  font-weight: 600;
  color: #4b5563;
}
.verify-log {
  max-height: 280px;
  margin: 0;
  padding: 12px;
  overflow: auto;
  border-radius: 8px;
  background: #1f2430;
  color: #d7dde8;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.empty-log {
  padding: 14px;
  border-radius: 8px;
  background: #f7f8fa;
  color: #8a94a6;
  font-size: 12px;
}
.history {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid #eef1f5;
}
.history-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: #4b5563;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.history-row:hover {
  background: #f7f8fa;
}
.history-row.active {
  border-color: #cfe8da;
  background: #f2fbf6;
}
.history-rev {
  font-variant-numeric: tabular-nums;
  color: #8a94a6;
}
.history-reason {
  flex: 1;
}
.history-time {
  color: #8a94a6;
}
.verify-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
