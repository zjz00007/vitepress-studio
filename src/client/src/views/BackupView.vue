<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, NEmpty, createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import { loadAll } from '../store'
import type { BackupRecord } from '../../../shared/types'

const { dialog, message } = createDiscreteApi(['message', 'dialog'])

const backups = ref<BackupRecord[]>([])
const restoringId = ref('')

async function loadBackups(): Promise<void> {
  try {
    const res = await api.listBackups()
    backups.value = res.records
  } catch {
    backups.value = []
  }
}

function fmtTime(ts: string): string {
  const d = new Date(ts)
  return isNaN(d.getTime()) ? ts : d.toLocaleString('zh-CN', { hour12: false })
}

const latest = computed(() => (backups.value.length > 0 ? fmtTime(backups.value[0].timestamp) : '—'))

async function restore(id: string): Promise<void> {
  dialog.warning({
    title: '回滚确认',
    content: '回滚到该备份？当前状态会先自动备份，可再次撤销。',
    positiveText: '回滚',
    negativeText: '取消',
    onPositiveClick: async () => {
      restoringId.value = id
      try {
        const res = await api.restoreBackup(id)
        message.success(`已回滚 ${res.files.length} 个文件`)
        await loadBackups()
        await loadAll()
      } catch (e) {
        message.error((e as Error).message)
      } finally {
        restoringId.value = ''
      }
    }
  })
}

onMounted(loadBackups)
</script>

<template>
  <div>
    <div class="grid g3">
      <div class="stat">
        <div class="stat-label">备份总数</div>
        <div class="stat-value">{{ backups.length }}</div>
        <div class="stat-foot">保留最近 20 次</div>
      </div>
      <div class="stat">
        <div class="stat-label">备份时机</div>
        <div class="stat-value" style="font-size: 20px">写入前自动</div>
        <div class="stat-foot">配置写入 · 文档保存 · 注入前</div>
      </div>
      <div class="stat">
        <div class="stat-label">最近备份</div>
        <div class="stat-value" style="font-size: 20px">{{ latest }}</div>
        <div class="stat-foot">按时间倒序展示</div>
      </div>
    </div>

    <div class="card list-card mt16">
      <div class="toolbar">
        <span class="small muted">每次写入前自动备份</span>
        <div class="spacer" />
        <NButton size="small" @click="loadBackups">刷新</NButton>
      </div>
      <NEmpty
        v-if="backups.length === 0"
        description="暂无备份记录（每次保存配置前会自动生成）"
        class="empty-block"
      />
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width: 170px">备份时间</th>
              <th>涉及文件</th>
              <th style="width: 90px">文件数</th>
              <th style="width: 86px; text-align: right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="b in backups" :key="b.id">
              <td class="small">{{ fmtTime(b.timestamp) }}</td>
              <td>
                <div class="cell-main">{{ b.files.map((f) => f.split(/[\\/]/).slice(-2).join('/')).join('、') }}</div>
                <div class="cell-path">{{ b.id }}</div>
              </td>
              <td>{{ b.files.length }}</td>
              <td>
                <div class="ops">
                  <button
                    type="button"
                    class="link"
                    :class="{ muted: restoringId !== '' }"
                    :disabled="restoringId !== ''"
                    @click="restore(b.id)"
                  >
                    {{ restoringId === b.id ? '回滚中…' : '回滚' }}
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-foot">
        <div class="hint">回滚前会先备份当前状态，因此任何回滚都可撤销。</div>
      </div>
    </div>
  </div>
</template>
