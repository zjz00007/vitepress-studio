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

/** 本次发布是否有任何实际变更 */
const hasChange = computed(() => {
  if (!props.preview) return false
  return props.preview.indexCreate || props.preview.sidebar.addedCount > 0
})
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
        确认后将写入以下变更，使新文章出现在栏目页列表与侧边栏中：
      </NAlert>

      <!-- 栏目页文章列表 -->
      <div class="sec">
        <div class="sec-head">
          <NTag size="tiny" :type="preview.indexCreate ? 'success' : 'info'" :bordered="false">
            {{ preview.indexCreate ? '新建文件' : '更新文件' }}
          </NTag>
          <code class="sec-path">{{ preview.indexRel }}</code>
        </div>
        <div class="sec-body">
          <div class="sec-desc">
            {{ preview.indexCreate ? '该目录还没有栏目页，将创建一个包含文章列表的栏目页。' : '更新栏目页的文章列表区块（标记注释之间的内容），区块外的内容不会改动。' }}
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
