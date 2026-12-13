<script setup lang="ts">
import { computed } from 'vue'
import {
  NAlert,
  NButton,
  NCollapse,
  NCollapseItem,
  NModal,
  NTag,
  createDiscreteApi
} from 'naive-ui'
import type { DiffEntry } from '../../../shared/types'

type AttachChoice = 'none' | 'inject' | 'managed'

const props = defineProps<{
  show: boolean
  diff: DiffEntry[]
  files: string[]
  conflict: boolean
  /** 已启用但当前不会生效的功能 / 主题文件 skipped 原因 */
  warnings?: string[]
  /** 本次保存附带的接入方式 */
  attachMode: AttachChoice
  injectReason: string | null
  managedTarget: string | null
  /** 切换/接入托管时是否同时还原 config.mts 的既有注入 */
  managedRevert: boolean
  /** 保存请求进行中（落盘 + 备份，通常几十到几百毫秒）：锁住确认按钮，避免重复提交 */
  busy?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
  (e: 'confirm', attach: AttachChoice): void
  (e: 'force-overwrite'): void
}>()

// 托管接入区默认展开（首次接入的关键步骤，不能藏在折叠里）；注入区保持折叠
const activeNames = computed(() => (props.attachMode === 'managed' ? ['attach'] : []))

const { dialog } = createDiscreteApi(['dialog'])

const typeTagType = (t: DiffEntry['type']): 'success' | 'error' | 'warning' =>
  t === 'add' ? 'success' : t === 'remove' ? 'error' : 'warning'

const typeText = (t: DiffEntry['type']): string =>
  t === 'add' ? '新增' : t === 'remove' ? '删除' : '修改'

function fmt(v: unknown): string {
  if (v === undefined) return '—'
  if (typeof v === 'string') return JSON.stringify(v)
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

const diffText = computed(() =>
  props.diff.length > 40
    ? `${props.diff.length} 处变更（仅展示前 40 处）`
    : `${props.diff.length} 处变更`
)

function onConfirm(attach: AttachChoice): void {
  if (props.busy) return
  if (props.conflict) {
    dialog.warning({
      title: '配置已被外部修改',
      content: '磁盘上的 studio.config.json 与加载时不一致。继续保存会覆盖外部改动（可回滚），或放弃本次保存并重新加载。',
      positiveText: '仍然保存（覆盖外部改动）',
      negativeText: '放弃本次保存',
      onPositiveClick: () => emit('force-overwrite')
    })
    return
  }
  emit('confirm', attach)
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="变更预览"
    style="width: 720px"
    :bordered="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NAlert v-if="conflict" type="warning" style="margin-bottom: 12px" title="检测到外部修改">
      磁盘上的配置已被外部修改（例如在 IDE 中手动编辑过）。请选择覆盖或放弃。
    </NAlert>

    <NAlert v-else type="info" style="margin-bottom: 12px" :title="`本次写入将修改 ${diffText}`">
      <div v-for="f in files" :key="f" style="font-size: 12px; opacity: 0.8">{{ f }}</div>
    </NAlert>

    <NAlert
      v-if="warnings && warnings.length"
      type="warning"
      style="margin-bottom: 12px"
      title="以下功能已启用，但当前不会生效"
    >
      <div v-for="(w, i) in warnings" :key="i" style="font-size: 12px; line-height: 1.7">{{ w }}</div>
    </NAlert>

    <div style="max-height: 320px; overflow: auto; margin-bottom: 12px">
      <div
        v-for="(d, i) in diff.slice(0, 40)"
        :key="i"
        style="display: flex; gap: 8px; align-items: flex-start; padding: 6px 8px; border-bottom: 1px dashed #eee; font-size: 13px"
      >
        <NTag size="tiny" :type="typeTagType(d.type)" :bordered="false">{{ typeText(d.type) }}</NTag>
        <div style="flex: 1; min-width: 0">
          <div style="font-family: monospace; font-size: 12px; color: #555">{{ d.path }}</div>
          <div v-if="d.type === 'change'" style="font-family: monospace; font-size: 12px">
            <span style="color: #d03050; text-decoration: line-through">{{ fmt(d.before) }}</span>
            <span style="margin: 0 6px">→</span>
            <span style="color: #18a058">{{ fmt(d.after) }}</span>
          </div>
          <div v-else style="font-family: monospace; font-size: 12px; color: #18a058">{{ fmt(d.after ?? d.before) }}</div>
        </div>
      </div>
    </div>

    <NCollapse :default-expanded-names="activeNames" style="margin-bottom: 12px">
      <!-- 托管接入（推荐）：生成包装配置，不修改任何用户文件 -->
      <NCollapseItem v-if="attachMode === 'managed'" name="attach" title="首次接入：生成托管包装配置（推荐）">
        <NAlert type="info" style="margin-bottom: 8px">
          本次保存将在 <b class="mono">{{ managedTarget }}</b> 生成包装配置，合并 studio.config.json
          与你的配置（你的字面量键优先）。之后只写入 studio.config.json，不修改你的文件；删除包装即可脱离。
        </NAlert>
        <NAlert v-if="managedRevert" type="warning" style="margin-bottom: 8px" title="同时还原 config.mts">
          检测到 config.mts 中的 Studio 注入，本次将一并移除（写入前自动备份）。
        </NAlert>
        <div class="row" style="gap: 8px; margin-top: 12px">
          <NButton type="primary" @click="onConfirm('managed')">保存并启用托管</NButton>
          <NButton @click="onConfirm('none')">仅保存 studio.config.json</NButton>
        </div>
      </NCollapseItem>

      <!-- 注入接入（托管不可行时的降级路径） -->
      <NCollapseItem v-else-if="attachMode === 'inject'" name="attach" title="首次接入：在 config.mts 注入合并入口">
        <NAlert type="info" style="margin-bottom: 8px">
          本次保存会修改 <b>config.mts</b>，加入 Studio 配置的合并入口。之后只写入 studio.config.json。
        </NAlert>
        <div class="row" style="gap: 8px; margin-top: 12px">
          <NButton type="primary" :loading="busy" :disabled="busy" @click="onConfirm('inject')">
            保存并注入 config.mts
          </NButton>
          <NButton :disabled="busy" @click="onConfirm('none')">仅保存 studio.config.json</NButton>
        </div>
      </NCollapseItem>

      <!-- 无法自动接入：给出手动指引 -->
      <NCollapseItem v-else-if="injectReason" name="attach" title="首次接入">
        <NAlert type="warning" title="无法自动接入 config.mts">
          <div style="white-space: pre-wrap; font-size: 12px">{{ injectReason }}</div>
        </NAlert>
        <NButton
          style="margin-top: 12px"
          type="primary"
          :loading="busy"
          :disabled="busy"
          @click="onConfirm('none')"
        >
          仅保存 studio.config.json
        </NButton>
      </NCollapseItem>
    </NCollapse>

    <div v-if="attachMode === 'none' && !injectReason" class="modal-actions">
      <NButton :disabled="busy" @click="emit('update:show', false)">取消</NButton>
      <NButton type="primary" :loading="busy" :disabled="busy" @click="onConfirm('none')">确认保存</NButton>
    </div>
  </NModal>
</template>
