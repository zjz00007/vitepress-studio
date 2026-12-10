<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NButton, createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import { navigate } from '../store'
import type { BuildStatusResponse } from '../../../shared/types'

const { message } = createDiscreteApi(['message', 'dialog'])

const status = ref<BuildStatusResponse | null>(null)
const building = ref(false)
const zipping = ref(false)
let timer: ReturnType<typeof setInterval> | null = null

async function refresh(): Promise<void> {
  try {
    status.value = await api.buildStatus()
    if (status.value.running && timer === null) timer = setInterval(refresh, 2000)
    if (!status.value.running && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  } catch { /* ignore */ }
}

async function startBuild(): Promise<void> {
  building.value = true
  try {
    status.value = await api.buildStart()
    message.info('构建已启动，完成后展示产物统计')
    if (timer === null) timer = setInterval(refresh, 2000)
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    building.value = false
  }
}

/** 下载结果：zipPath 是服务端副本路径（FTP 工具上传用） */
const zipResult = ref<{ name: string; bytes: number; zipPath: string } | null>(null)

async function zip(): Promise<void> {
  zipping.value = true
  try {
    const res = await api.buildZip()
    zipResult.value = res
    message.success(`已下载 ${res.name}（${fmtBytes(res.bytes)}）`)
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    zipping.value = false
  }
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

const running = computed(() => status.value?.running === true)
const ok = computed(() => status.value?.lastResult === true)
const failed = computed(() => status.value?.lastResult === false)

/** 顶部统计卡数据 */
const totalFiles = computed(() =>
  (status.value?.stats?.byExt ?? []).reduce((s, e) => s + e.files, 0)
)
const statusText = computed(() =>
  running.value ? '构建中…' : ok.value ? '构建成功' : failed.value ? '构建失败' : '从未构建'
)
const statusColor = computed(() =>
  running.value ? 'var(--info)' : ok.value ? 'var(--primary)' : failed.value ? 'var(--error)' : 'var(--text3)'
)

/** 产物构成配色（与原型一致的主色序列） */
const extColors = ['#18a058', '#2080f0', '#d97706', '#8b5cf6', '#e11d48', '#0ea5e9']
function extColor(i: number): string {
  return extColors[i % extColors.length]
}

onMounted(refresh)
onUnmounted(() => {
  if (timer !== null) clearInterval(timer)
})
</script>

<template>
  <div>
    <!-- 统计卡 -->
    <div class="grid g4">
      <div class="stat">
        <div class="stat-label">构建状态</div>
        <div class="stat-value" style="font-size: 20px" :style="{ color: statusColor }">{{ statusText }}</div>
        <div class="stat-foot">{{ failed ? `退出码 ${status?.exitCode} · 成败仅看退出码` : 'docs/.vitepress/dist' }}</div>
      </div>
      <div class="stat">
        <div class="stat-label">页面</div>
        <div class="stat-value">{{ ok && status?.stats ? status.stats.pages : '—' }}</div>
        <div class="stat-foot">HTML 页面数</div>
      </div>
      <div class="stat">
        <div class="stat-label">产物大小</div>
        <div class="stat-value">{{ ok && status?.stats ? fmtBytes(status.stats.totalBytes) : '—' }}</div>
        <div class="stat-foot">含全部静态资源</div>
      </div>
      <div class="stat">
        <div class="stat-label">产物文件</div>
        <div class="stat-value">{{ ok && status?.stats ? totalFiles : '—' }}</div>
        <div class="stat-foot">按扩展名统计见下方构成</div>
      </div>
    </div>

    <!-- 构建进度 + 产物构成 -->
    <div class="grid g2 mt16">
      <div class="card" style="margin-bottom: 0">
        <div class="card-title">构建进度</div>
        <div class="row" style="justify-content: space-between; margin-bottom: 8px">
          <span class="small muted">vitepress build</span>
          <span class="small" :style="{ color: statusColor, fontWeight: 600 }">
            {{ running ? '进行中' : ok ? '100%' : failed ? '已退出' : '待构建' }}
          </span>
        </div>
        <div class="progress">
          <i :style="{ width: running ? '60%' : ok ? '100%' : failed ? '100%' : '0%', background: failed ? 'var(--error)' : undefined }" />
        </div>
        <div class="hint">退出码 {{ status?.exitCode ?? '—' }}</div>
        <div v-if="failed" class="hint" style="color: var(--error)">
          构建失败：请查看下方日志，常见原因是失效链接、Frontmatter 语法或主题配置错误。
        </div>
        <div class="row mt16 row-wrap">
          <NButton size="small" type="primary" :loading="building" :disabled="running" @click="startBuild">
            {{ running ? '构建中…' : ok ? '重新构建' : '开始构建' }}
          </NButton>
          <NButton size="small" :disabled="running || !ok" :loading="zipping" @click="zip">下载 zip</NButton>
          <NButton size="small" @click="navigate('deploy')">配置部署</NButton>
        </div>
        <div v-if="zipResult" class="hint" style="color: var(--success); word-break: break-all">
          已下载 {{ zipResult.name }}（{{ fmtBytes(zipResult.bytes) }}），服务端副本：{{ zipResult.zipPath }}
        </div>
      </div>

      <div class="card" style="margin-bottom: 0">
        <div class="card-title">产物构成 <span class="card-sub">按扩展名占比</span></div>
        <template v-if="ok && status?.stats && status.stats.byExt.length > 0">
          <div v-for="(item, i) in status.stats.byExt.slice(0, 8)" :key="item.ext" style="margin-bottom: 12px">
            <div class="row small" style="justify-content: space-between">
              <span>{{ item.ext }}</span>
              <span class="muted">{{ item.files }} 文件 · {{ fmtBytes(item.bytes) }}</span>
            </div>
            <div class="progress mt8">
              <i :style="{ width: Math.round((item.bytes / Math.max(1, status!.stats!.totalBytes)) * 100) + '%', background: extColor(i) }" />
            </div>
          </div>
        </template>
        <div v-else class="hint">还没有构建产物：点击「开始构建」生成静态站点</div>
      </div>
    </div>

    <!-- 构建日志 -->
    <div class="card mt16">
      <div class="card-title">构建日志</div>
      <pre class="logbox">{{ status?.logs.join('\n') || '（暂无日志，点击「开始构建」后此处实时输出）' }}</pre>
    </div>
  </div>
</template>
