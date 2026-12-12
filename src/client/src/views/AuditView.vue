<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, NEmpty, NInput, NSelect, NTag, createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import { useStudio } from '../store'
import ServerOnlyGate from '../components/ServerOnlyGate.vue'
import type { AuditEntry } from '../../../shared/auth'

const { message } = createDiscreteApi(['message'])
const studio = useStudio()

const entries = ref<AuditEntry[]>([])
const loading = ref(false)
const limit = ref(100)
const keyword = ref('')

const limitOptions = [
  { label: '加载最近 50 条', value: 50 },
  { label: '加载最近 100 条', value: 100 },
  { label: '加载最近 200 条', value: 200 },
  { label: '加载最近 500 条', value: 500 }
]

/** 审计动作 → 中文说明；未登记的动作直接显示原始 code */
const ACTION_LABELS: Record<string, string> = {
  'auth.login.success': '登录成功',
  'auth.login.failure': '登录失败',
  'auth.login.rate_limited': '登录限流',
  'auth.logout': '退出登录',
  'auth.password.change': '修改密码',
  'user.create': '创建账号',
  'user.update': '更新账号',
  'user.password.reset': '重置密码',
  'user.delete': '删除账号'
}

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action
}

function fmtTime(ts: string | null): string {
  if (!ts) return '—'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString('zh-CN', { hour12: false })
}

function statusType(status: number | null): 'success' | 'warning' | 'error' | 'default' {
  if (status === null) return 'default'
  if (status >= 500) return 'error'
  if (status >= 400) return 'warning'
  if (status >= 200 && status < 300) return 'success'
  return 'default'
}

const adminCount = computed(() => entries.value.filter((e) => e.action.startsWith('user.')).length)
const exceptionCount = computed(
  () => entries.value.filter((e) => (e.status ?? 0) >= 400).length
)
const userCount = computed(
  () => new Set(entries.value.map((e) => e.username).filter(Boolean)).size
)

/** 只在已加载的记录内筛选（不回到服务端查全量，避免误以为筛选了全部历史） */
const visibleEntries = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return entries.value
  return entries.value.filter((e) =>
    [
      e.action,
      actionLabel(e.action),
      e.username,
      e.ip,
      e.method,
      e.path,
      e.detail
    ]
      .filter((v): v is string => typeof v === 'string' && v.length > 0)
      .some((v) => v.toLowerCase().includes(kw))
  )
})

let loadSeq = 0

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  try {
    const res = await api.listAudit(limit.value)
    // 连续切换条数时只采用最后一次请求的结果，避免旧响应覆盖新结果
    if (seq === loadSeq) entries.value = res.entries
  } catch (e) {
    if (seq === loadSeq) message.error((e as Error).message)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

// 本地模式没有 /api/audit：不发请求，直接渲染说明页（见 ServerOnlyGate）
onMounted(() => {
  if (studio.authEnabled) void load()
})
</script>

<template>
  <ServerOnlyGate
    v-if="!studio.authEnabled"
    feature="审计管理"
    summary="查看登录、账号变更与关键操作记录"
  />
  <div v-else>
    <div class="grid g3">
      <div class="stat">
        <div class="stat-label">最近记录</div>
        <div class="stat-value">{{ entries.length }}</div>
        <div class="stat-foot">本次加载最近 {{ limit }} 条</div>
      </div>
      <div class="stat">
        <div class="stat-label">账号变更</div>
        <div class="stat-value">{{ adminCount }}</div>
        <div class="stat-foot">创建 / 更新 / 重置 / 删除</div>
      </div>
      <div class="stat">
        <div class="stat-label">异常请求</div>
        <div class="stat-value">{{ exceptionCount }}</div>
        <div class="stat-foot">状态码 ≥ 400，涉及 {{ userCount }} 个账号</div>
      </div>
    </div>

    <div class="card list-card mt16">
      <div class="toolbar">
        <span class="small muted">操作记录</span>
        <div class="spacer" />
        <NInput
          v-model:value="keyword"
          size="small"
          clearable
          placeholder="在当前记录中筛选账号 / 动作 / 路径"
          class="audit-search"
        />
        <NSelect v-model:value="limit" size="small" :options="limitOptions" style="width: 150px" @update:value="load" />
        <NButton size="small" :loading="loading" @click="load">刷新</NButton>
      </div>

      <NEmpty v-if="!loading && entries.length === 0" description="暂无审计记录" class="empty-block" />
      <NEmpty
        v-else-if="visibleEntries.length === 0"
        description="没有匹配的审计记录"
        class="empty-block"
      />
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width: 160px">时间</th>
              <th style="width: 110px">用户</th>
              <th style="width: 120px">IP</th>
              <th style="width: 200px">动作</th>
              <th>请求</th>
              <th style="width: 70px">状态</th>
              <th style="width: 200px">详情</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in visibleEntries" :key="a.id">
              <td class="small muted">{{ fmtTime(a.createdAt) }}</td>
              <td class="small">{{ a.username ?? '—' }}</td>
              <td class="small muted">{{ a.ip ?? '—' }}</td>
              <td>
                <div class="cell-main">{{ actionLabel(a.action) }}</div>
                <div class="cell-path">{{ a.action }}</div>
              </td>
              <td class="cell-path">{{ a.method ?? '' }} {{ a.path ?? '' }}</td>
              <td>
                <NTag size="small" :bordered="false" :type="statusType(a.status)">
                  {{ a.status ?? '—' }}
                </NTag>
              </td>
              <td class="small muted detail-cell" :title="a.detail ?? ''">
                {{ a.detail ?? '—' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-foot">
        <div class="hint">
          右侧「最近 N 条」只决定本次加载多少记录，不是保留上限；数据库按时间保留 90 天，不按条数截断。
          审计只记录请求元数据（不记录请求体、密码与 Cookie），账号删除后历史记录仍会保留。
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.audit-search {
  width: 260px;
}
.detail-cell {
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
