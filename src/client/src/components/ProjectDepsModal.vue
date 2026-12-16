<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NAlert, NButton, NModal, NSpin, createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import type { ProjectDepsStatusResponse } from '../../../shared/types'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{
  'update:show': [boolean]
  installed: []
}>()

const { message } = createDiscreteApi(['message'])

const loading = ref(false)
const starting = ref(false)
const status = ref<ProjectDepsStatusResponse | null>(null)
const logbox = ref<HTMLElement | null>(null)

let pollTimer: ReturnType<typeof setInterval> | null = null
let tickTimer: ReturnType<typeof setInterval> | null = null

const elapsedSec = ref(0)
const elapsedText = computed(() => {
  const s = elapsedSec.value
  const m = Math.floor(s / 60)
  return m > 0 ? `${m} 分 ${String(s % 60).padStart(2, '0')} 秒` : `${s} 秒`
})

function startTick(startedAt?: string | null): void {
  stopTick()
  const parsed = startedAt ? Date.parse(startedAt) : NaN
  const origin = Number.isNaN(parsed) ? Date.now() : parsed
  const tick = (): void => {
    elapsedSec.value = Math.max(0, Math.floor((Date.now() - origin) / 1000))
  }
  tick()
  tickTimer = setInterval(tick, 1000)
}

function stopTick(): void {
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

async function scrollLogs(): Promise<void> {
  await nextTick()
  if (logbox.value) logbox.value.scrollTop = logbox.value.scrollHeight
}

function syncPolling(): void {
  const st = status.value
  if (st?.running) {
    if (!pollTimer) pollTimer = setInterval(() => void refreshStatus(), 1500)
    if (!tickTimer) startTick(st.startedAt)
  } else {
    stopPolling()
    stopTick()
  }
}

async function refreshStatus(): Promise<void> {
  const wasRunning = status.value?.running === true
  try {
    const next = await api.projectDepsStatus()
    status.value = next
    await scrollLogs()
    if (wasRunning && !next.running) {
      if (next.result) {
        message.success('项目依赖安装成功，预览与构建已可用')
        if (next.installed) emit('installed')
      } else if (next.error) {
        message.error(next.error)
      }
    }
    syncPolling()
  } catch {
    /* 轮询瞬时失败忽略，下次再试 */
  }
}

async function loadStatus(): Promise<void> {
  loading.value = true
  try {
    const next = await api.projectDepsStatus()
    status.value = next
    await scrollLogs()
    // 打开弹窗时发现已就绪：通知外壳刷新顶部提示条（可能上次安装完成时弹窗已关闭）
    if (next.installed && !next.running) emit('installed')
    syncPolling()
  } catch (e) {
    message.error(`读取项目依赖状态失败：${(e as Error).message}`)
  } finally {
    loading.value = false
  }
}

async function startInstall(): Promise<void> {
  if (starting.value || status.value?.running) return
  starting.value = true
  try {
    const next = await api.projectDepsInstall()
    status.value = next
    await scrollLogs()
    if (next.running) {
      startTick(next.startedAt)
    } else if (next.result) {
      message.success('项目依赖已就绪')
      if (next.installed) emit('installed')
    } else if (next.error) {
      message.error(next.error)
    }
    syncPolling()
  } catch (e) {
    message.error(`启动安装失败：${(e as Error).message}`)
  } finally {
    starting.value = false
  }
}

watch(
  () => props.show,
  (show) => {
    if (show) {
      void loadStatus()
    } else {
      stopPolling()
      stopTick()
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  stopPolling()
  stopTick()
})
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="安装项目依赖"
    :style="{ width: '640px', maxWidth: 'calc(100vw - 32px)' }"
    @update:show="emit('update:show', $event)"
  >
    <NSpin :show="loading">
      <div class="deps-body">
        <div v-if="loading && !status" class="deps-hint">正在检查项目依赖…</div>

        <template v-else-if="status">
          <NAlert v-if="!status.declared" type="error" :bordered="false" class="deps-alert">
            package.json 中没有找到 vitepress 依赖声明，无法自动安装项目依赖。
            请先确认这是完整的 VitePress 项目，或在 package.json 中补齐 vitepress 依赖后重试。
          </NAlert>

          <template v-else>
            <NAlert v-if="status.installed" type="success" :bordered="false" class="deps-alert">
              项目依赖已就绪（已找到 node_modules/vitepress），可以正常预览与构建。
            </NAlert>
            <NAlert v-else-if="!status.running" type="info" :bordered="false" class="deps-alert">
              将在项目根目录执行 <span class="mono deps-cmd">{{ status.command }}</span>，生成
              <b>node_modules</b> 并可能更新锁文件。只安装 package.json 已声明的依赖，由你手动点击触发，不会自动执行。
            </NAlert>

            <div v-if="status.running" class="run-banner">
              <span class="run-spinner" aria-hidden="true"></span>
              <div class="run-banner-text">
                <div class="run-banner-title">正在安装项目依赖，已耗时 {{ elapsedText }}</div>
                <div class="run-banner-sub">
                  首次安装需要下载依赖包，可能需要一两分钟，<b>请勿关闭或刷新本页面</b>（关闭弹窗不影响后台安装）。
                </div>
              </div>
            </div>

            <div v-if="status.logs.length > 0 || status.running" ref="logbox" class="logbox deps-log">
              {{ status.logs.join('\n') || '等待输出…' }}
            </div>

            <NAlert
              v-if="!status.running && status.result === false"
              type="error"
              :bordered="false"
              class="deps-alert deps-result-alert"
            >
              {{ status.error || '项目依赖安装失败，请查看上方日志后重试' }}
            </NAlert>
          </template>
        </template>

        <div v-else-if="!loading" class="deps-hint">暂未获取到项目依赖状态。</div>
      </div>
    </NSpin>

    <template #footer>
      <div class="deps-footer">
        <NButton size="small" @click="emit('update:show', false)">
          {{ status?.running ? '后台安装' : '关闭' }}
        </NButton>
        <NButton
          v-if="status && status.declared && !status.installed && !status.running"
          size="small"
          type="primary"
          :loading="starting"
          :disabled="starting"
          @click="startInstall"
        >
          {{ status.result === false ? '重试安装' : '开始安装' }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.deps-body {
  min-height: 120px;
}
.deps-hint {
  font-size: 12px;
  color: var(--text3, #8a8f98);
  line-height: 1.6;
}
.deps-alert {
  margin-bottom: 12px;
}
.deps-result-alert {
  margin-top: 12px;
  margin-bottom: 0;
}
.deps-cmd {
  font-family: Consolas, monospace;
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.05);
}
.mono {
  font-family: Consolas, monospace;
}
.deps-log {
  min-height: 120px;
  max-height: 280px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
  margin-top: 10px;
}
.run-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid #b7e4cd;
  background: #e9f7ef;
  border-radius: 8px;
}
.run-spinner {
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  border: 2px solid #18a058;
  border-right-color: transparent;
  border-radius: 50%;
  animation: run-spin 0.8s linear infinite;
}
@keyframes run-spin {
  to {
    transform: rotate(360deg);
  }
}
.run-banner-title {
  font-size: 13px;
  font-weight: 600;
  color: #0c7a43;
}
.run-banner-sub {
  font-size: 12px;
  color: var(--text2, #6b7280);
  margin-top: 2px;
}
.deps-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
