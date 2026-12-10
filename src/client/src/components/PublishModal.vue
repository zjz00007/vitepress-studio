<script setup lang="ts">
import { computed } from 'vue'
import { NAlert, NButton, NModal, NTag } from 'naive-ui'
import type { PublishPreviewResponse } from '../../../shared/types'

const props = defineProps<{
  show: boolean
  preview: PublishPreviewResponse | null
  publishing: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
  (e: 'confirm'): void
}>()

/** 本次发布是否有任何实际变更（栏目页目标页 / 父栏目聚合页 / 侧边栏） */
const hasChange = computed(() => {
  if (!props.preview) return false
  return (props.preview.indexWrites?.length ?? 0) > 0 || props.preview.sidebar.addedCount > 0
})

/** 有内容但没标记、会被安全跳过的父栏目页 */
const markerSkips = computed(() =>
  (props.preview?.skipped ?? []).filter((s) => s.reason === 'no-marker' && s.kind === 'ancestor')
)
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="发布到栏目"
    style="width: 640px"
    :bordered="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <template v-if="preview">
      <NAlert type="info" style="margin-bottom: 12px">
        确认后将更新栏目页列表与侧边栏（只增不删，手写内容不会被覆盖）：
      </NAlert>

      <NAlert v-if="preview.autoList === false" type="warning" style="margin-bottom: 12px">
        本栏目已关闭「自动生成栏目页列表」，本次不会修改本栏目 index.md（父栏目聚合页仍按自己的开关更新），
        并照常同步侧边栏。如需恢复自动列表，可在「栏目管理」中打开该栏目的开关。
      </NAlert>
      <NAlert v-else-if="preview.requiresMarker" type="warning" style="margin-bottom: 12px">
        该栏目页已有内容但没有 Studio 列表标记，发布会在文末追加一个列表区块。
        如果你在手动维护栏目页，请先在「栏目管理」关闭该栏目的自动列表，避免重复。
      </NAlert>
      <NAlert v-if="markerSkips.length" type="warning" style="margin-bottom: 12px">
        以下父栏目页没有完整的 Studio 列表标记，本次不会自动更新：
        <code>{{ markerSkips.map((s) => s.relPath).join('、') }}</code>
      </NAlert>

      <!-- 栏目页文章列表（目标栏目页 + 父栏目聚合页） -->
      <div class="sec">
        <div class="sec-head">
          <NTag size="tiny" :type="preview.indexWrites.length > 0 ? 'info' : 'default'" :bordered="false">
            {{ preview.indexWrites.length > 0 ? `写入 ${preview.indexWrites.length} 个文件` : '无变化' }}
          </NTag>
          <code class="sec-path">index.md</code>
        </div>
        <div class="sec-body">
          <div v-if="preview.indexWrites.length === 0" class="sec-desc">
            本次不需要修改栏目页。
          </div>
          <div
            v-for="w in preview.indexWrites"
            :key="w.relPath"
            class="write-row"
          >
            <NTag size="tiny" :bordered="false" :type="w.kind === 'ancestor' ? 'warning' : 'default'">
              {{ w.kind === 'ancestor' ? '父栏目聚合页' : '本栏目页' }}
            </NTag>
            <code class="write-path">{{ w.relPath }}</code>
            <NTag size="tiny" :type="w.created ? 'success' : 'info'" :bordered="false">
              {{ w.created ? '新建' : '更新' }}
            </NTag>
          </div>
          <div v-if="preview.indexWrites.length > 0" class="sec-desc" style="margin-top: 8px">
            更新文章列表区块（标记注释之间的内容），区块外的内容不会改动。
          </div>
          <div class="article-list">
            <div v-for="a in preview.articles" :key="a.url" class="article-row">
              <span class="dot">•</span>
              <span class="article-title">{{ a.title }}</span>
              <code class="article-url">{{ a.url }}</code>
              <NTag v-if="!a.dated" size="tiny" :bordered="false" style="flex-shrink: 0">无 date，按修改时间</NTag>
            </div>
            <div v-if="preview.articles.length === 0" class="empty-tip">该目录下暂无其他文章</div>
          </div>
        </div>
      </div>

      <!-- 侧边栏收录 -->
      <div class="sec">
        <div class="sec-head">
          <NTag size="tiny" :type="preview.sidebar.addedCount > 0 ? 'success' : 'default'" :bordered="false">
            {{ preview.sidebar.addedCount > 0 ? `新增 ${preview.sidebar.addedCount} 条` : '无变化' }}
          </NTag>
          <code class="sec-path">studio.config.json · themeConfig.sidebar[{{ preview.sidebar.prefix }}]</code>
        </div>
        <div class="sec-body">
          <div class="sec-desc">
            {{
              preview.sidebar.addedCount > 0
                ? `将把本栏目尚未收录的页面追加到侧边栏 ${preview.sidebar.prefix} 分组（只增不删，已有条目不动）。`
                : '侧边栏已包含本栏目全部页面，无需变更。'
            }}
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="modal-actions">
        <NButton @click="emit('update:show', false)">取消</NButton>
        <NButton type="primary" :disabled="!hasChange" :loading="publishing" @click="emit('confirm')">
          确认发布
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.sec {
  border: 1px solid var(--border);
  border-radius: 6px;
  margin-bottom: 12px;
  overflow: hidden;
}
.sec-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--soft);
  border-bottom: 1px solid var(--border);
}
.sec-path {
  font-size: 12px;
  color: var(--text2);
}
.sec-body {
  padding: 10px 12px;
}
.sec-desc {
  font-size: 12px;
  color: var(--text3);
  line-height: 1.6;
  margin-bottom: 8px;
}
.write-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  font-size: 13px;
}
.write-path {
  font-size: 12px;
  color: var(--text2);
}
.article-list {
  max-height: 200px;
  overflow: auto;
}
.article-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  font-size: 13px;
}
.dot {
  color: var(--primary);
}
.article-title {
  font-weight: 500;
}
.article-url {
  font-size: 12px;
  color: var(--text4);
}
.empty-tip {
  font-size: 12px;
  color: var(--text4);
  padding: 6px 0;
}
</style>
