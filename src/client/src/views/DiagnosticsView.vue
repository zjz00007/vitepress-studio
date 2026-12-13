<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NEmpty, createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import type { DiagnosticItem, DiagnosticReport } from '../../../shared/types'

const { dialog, message } = createDiscreteApi(['message', 'dialog'])

const scanning = ref(false)
const report = ref<DiagnosticReport | null>(null)
const fixing = ref(false)

async function runScan(): Promise<void> {
  scanning.value = true
  try {
    report.value = await api.diagnosticsScan()
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    scanning.value = false
  }
}

const items = computed(() => report.value?.items ?? [])
const fixableItems = computed(() => items.value.filter((i) => i.fixable))
// 一次 reduce 算完三档计数：items 可能上千条（每篇缺描述、缺标题各一条），不值得扫三遍
const counts = computed(() =>
  items.value.reduce(
    (acc, item) => {
      acc[item.severity]++
      return acc
    },
    { error: 0, warning: 0, info: 0 }
  )
)

/** 表格只渲染前 50 条，超出部分在表尾明确告知，避免「总数 120、只看到 50」 */
const DISPLAY_LIMIT = 50
const visibleItems = computed(() => items.value.slice(0, DISPLAY_LIMIT))
const hiddenCount = computed(() => Math.max(0, items.value.length - DISPLAY_LIMIT))

function confirmFix(targets: DiagnosticItem[], title: string, content: string): void {
  if (targets.length === 0) return
  dialog.info({
    title,
    content,
    positiveText: '执行修复',
    negativeText: '取消',
    onPositiveClick: async () => {
      fixing.value = true
      try {
        const res = await api.diagnosticsFix(targets)
        message.success(`已修复 ${res.fixed} 项，跳过 ${res.skipped} 项（需人工处理）`)
        await runScan()
      } catch (e) {
        message.error((e as Error).message)
      } finally {
        fixing.value = false
      }
    }
  })
}

async function runFix(): Promise<void> {
  confirmFix(
    fixableItems.value,
    '一键修复',
    `将自动处理 ${fixableItems.value.length} 个可修复项（补全缺失标题 / 清理首页误写的文件名标题），其余问题仅提示。继续？`
  )
}

function fixOne(item: DiagnosticItem): void {
  const hint =
    item.kind === 'home-title'
      ? `将清除 ${item.file ?? '首页'} 中与文件名相同的 title，让浏览器标题回退到站点名称`
      : `将按一级标题/文件名补全 ${item.file ?? '该页面'} 的 Frontmatter title`
  confirmFix([item], '自动修复', `${hint}，修复前自动备份。继续？`)
}

const severityClass = (s: DiagnosticItem['severity']): string =>
  s === 'error' ? 'red' : s === 'warning' ? 'orange' : 'blue'
const severityText = (s: DiagnosticItem['severity']): string =>
  s === 'error' ? '错误' : s === 'warning' ? '警告' : '建议'
</script>

<template>
  <div>
    <!-- 汇总卡 -->
    <div class="card summary-card" style="margin-bottom: 16px">
      <div class="summary-item">
        <div class="summary-label">问题总数</div>
        <div class="summary-value" :style="{ color: items.length === 0 ? 'var(--primary)' : 'var(--error)' }">
          {{ report ? items.length : '—' }}
        </div>
      </div>
      <div class="summary-item"><div class="summary-label">错误</div><div class="summary-value">{{ report ? counts.error : '—' }}</div></div>
      <div class="summary-item"><div class="summary-label">警告</div><div class="summary-value">{{ report ? counts.warning : '—' }}</div></div>
      <div class="summary-item"><div class="summary-label">建议</div><div class="summary-value">{{ report ? counts.info : '—' }}</div></div>
      <div class="spacer" />
      <span v-if="report" class="tag" :class="items.length === 0 ? 'green' : 'orange'">
        {{ items.length === 0 ? '未发现问题' : `共扫描 ${report.pageCount} 个页面` }}
      </span>
    </div>

    <!-- 问题列表 -->
    <div class="card list-card">
      <div class="toolbar">
        <span class="small muted"></span>
        <div class="spacer" />
        <span v-if="report" class="small muted">共 {{ items.length }} 项</span>
        <NButton size="small" :loading="scanning" @click="runScan">重新扫描</NButton>
        <NButton v-if="fixableItems.length > 0" size="small" type="primary" :loading="fixing" @click="runFix">
          一键修复（{{ fixableItems.length }}）
        </NButton>
      </div>
      <NEmpty v-if="!report" class="empty-block" description="点击「重新扫描」检查站点问题" />
      <NEmpty v-else-if="items.length === 0" class="empty-block" description="未发现问题，站点状态良好" />
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width: 90px">级别</th>
              <th style="width: 240px">文件</th>
              <th>问题描述</th>
              <th style="width: 110px; text-align: right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in visibleItems" :key="`${item.kind}|${item.file ?? ''}|${item.message}`">
              <td><span class="tag" :class="severityClass(item.severity)">{{ severityText(item.severity) }}</span></td>
              <td class="cell-path">{{ item.file || '—' }}</td>
              <td>{{ item.message }}</td>
              <td>
                <div class="ops">
                  <button v-if="item.fixable" type="button" class="link" @click="fixOne(item)">自动修复</button>
                  <span v-else class="link muted" style="cursor: default">需手动处理</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-foot">
        <div class="hint">
          「一键修复」仅自动补全缺失的 title，修复前自动备份。
          <span v-if="hiddenCount > 0">当前仅显示前 {{ DISPLAY_LIMIT }} 项，另有 {{ hiddenCount }} 项未展示。</span>
        </div>
      </div>
    </div>
  </div>
</template>
