<script setup lang="ts">
import { computed } from 'vue'
import { NAlert, NButton, NModal, NTag } from 'naive-ui'
import type { ColumnSyncPreviewResponse } from '../../../shared/types'

const props = defineProps<{
  show: boolean
  preview: ColumnSyncPreviewResponse | null
  syncing: boolean
  columnLabel: string
}>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
  (e: 'confirm'): void
}>()

/** 栏目页与侧边栏是否完全没有变化 */
const unchanged = computed(() => props.preview?.unchanged === true)
const requiresMarker = computed(() => props.preview?.requiresMarker === true)
const autoList = computed(() => props.preview?.autoList !== false)
const markerSkips = computed(() =>
  (props.preview?.skipped ?? []).filter((s) => s.reason === 'no-marker' && s.kind === 'ancestor')
)
const ownPrefix = computed(() => (props.preview ? `/${props.preview.dir}/` : ''))
const descendantArticles = computed(() => props.preview?.descendantArticles ?? 0)
const directArticles = computed(() =>
  props.preview ? props.preview.articles.length - descendantArticles.value : 0
)

const MARKER_START = '<!-- studio:article-list:start -->'
const MARKER_END = '<!-- studio:article-list:end -->'
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="columnLabel ? `同步栏目：${columnLabel}` : '同步栏目'"
    style="width: 640px"
    :bordered="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <template v-if="preview">
      <NAlert v-if="unchanged" type="success" style="margin-bottom: 12px">
        该栏目已经是最新状态，栏目页列表与侧边栏都无需修改。
      </NAlert>
      <NAlert v-else type="info" style="margin-bottom: 12px">
        将扫描 <code>{{ preview.dir }}/</code> 下的{{
          descendantArticles > 0 ? '直属文章和子栏目文章，按子栏目分组' : '直属文章'
        }}，补齐栏目页列表与侧边栏。栏目页只改列表标记区块，侧边栏只增加缺失项。
      </NAlert>
      <NAlert v-if="!autoList" type="warning" style="margin-bottom: 12px">
        该栏目已关闭「自动生成栏目页列表」，本次不会修改本栏目 index.md（父栏目聚合页仍按自己的开关更新），
        并照常同步侧边栏。
      </NAlert>
      <NAlert v-if="markerSkips.length" type="warning" style="margin-bottom: 12px">
        以下父栏目页没有完整的 Studio 列表标记，本次不会自动更新：
        <code>{{ markerSkips.map((s) => s.relPath).join('、') }}</code>
      </NAlert>

      <div class="sec">
        <div class="sec-head">
          <NTag
            size="tiny"
            :type="
              requiresMarker
                ? 'warning'
                : preview.indexWrites.length === 0
                  ? 'default'
                  : 'info'
            "
            :bordered="false"
          >
            {{
              requiresMarker
                ? '需先加标记'
                : preview.indexWrites.length === 0
                  ? '无变化'
                  : `写入 ${preview.indexWrites.length} 个文件`
            }}
          </NTag>
          <code class="sec-path">index.md</code>
        </div>
        <div class="sec-body">
          <div v-if="preview.indexWrites.length === 0 && !requiresMarker" class="sec-desc">
            {{
              autoList
                ? '本次不需要修改栏目页。'
                : '该栏目已关闭自动列表，本次不修改栏目页。'
            }}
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
            更新栏目页的文章列表区块（标记注释之间的内容），区块外的内容不会改动。
            <template v-if="descendantArticles > 0">
              父栏目按子栏目分组收录：直属 {{ directArticles }} 篇，子栏目 {{ descendantArticles }} 篇，共
              {{ preview.articles.length }} 篇；摘要取自 description。
            </template>
          </div>
          <template v-if="requiresMarker">
            <div class="warn-tip">
              当前栏目页已有内容，但没有 Studio 列表标记。为避免重复追加，本次同步不会写入任何内容。
              请用源码模式在文章列表前后插入下面两行，再重新打开同步预览：
            </div>
            <pre class="marker-snippet">{{ MARKER_START }}
... 文章列表 ...
{{ MARKER_END }}</pre>
          </template>
          <div class="article-list">
            <template v-if="descendantArticles > 0">
              <div v-for="g in preview.groups" :key="g.dir" class="article-group">
                <div class="article-group-head">
                  <span class="article-group-name">{{ g.label }}</span>
                  <code class="article-url">/{{ g.dir }}/</code>
                  <span class="muted">{{ g.articles.length }} 篇</span>
                </div>
                <div v-for="a in g.articles" :key="a.url" class="article-row">
                  <span class="dot">•</span>
                  <span class="article-title">{{ a.title }}</span>
                  <code class="article-url">{{ a.url }}</code>
                  <NTag v-if="!a.dated" size="tiny" :bordered="false" style="flex-shrink: 0">
                    无 date，按修改时间
                  </NTag>
                </div>
              </div>
            </template>
            <template v-else>
              <div v-for="a in preview.articles" :key="a.url" class="article-row">
                <span class="dot">•</span>
                <span class="article-title">{{ a.title }}</span>
                <code class="article-url">{{ a.url }}</code>
                <NTag v-if="!a.dated" size="tiny" :bordered="false" style="flex-shrink: 0">
                  无 date，按修改时间
                </NTag>
              </div>
            </template>
            <div v-if="preview.articles.length === 0" class="empty-tip">该目录下暂无文章</div>
          </div>
        </div>
      </div>

      <div class="sec">
        <div class="sec-head">
          <NTag size="tiny" :type="preview.sidebar.addedCount > 0 ? 'success' : 'default'" :bordered="false">
            {{ preview.sidebar.addedCount > 0 ? `新增 ${preview.sidebar.addedCount} 条` : '无变化' }}
          </NTag>
          <code class="sec-path">themeConfig.sidebar[{{ preview.sidebar.prefix }}]</code>
        </div>
        <div class="sec-body">
          <div class="sec-desc">
            {{
              preview.sidebar.addedCount > 0
                ? `将把本栏目尚未收录的页面追加到侧边栏 ${preview.sidebar.prefix}（只增不删，已有条目不动）。`
                : '侧边栏已包含本栏目全部页面，无需变更。'
            }}
          </div>
          <div v-if="preview.sidebar.prefix !== ownPrefix" class="hint">
            子栏目会并入已有父级侧边栏（{{ preview.sidebar.prefix }}），不会另建一个平铺侧边栏。
          </div>
          <div v-else-if="descendantArticles > 0" class="hint">
            子栏目文章会并入 {{ preview.sidebar.prefix }} 下已有的子栏目分组，不会平铺到父级。
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="modal-actions">
        <NButton @click="emit('update:show', false)">取消</NButton>
        <NButton
          type="primary"
          :disabled="unchanged || requiresMarker || !preview"
          :loading="syncing"
          @click="emit('confirm')"
        >
          {{ requiresMarker ? '需先添加标记' : unchanged ? '已是最新' : '确认同步' }}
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
.warn-tip {
  font-size: 12px;
  color: var(--warning);
  line-height: 1.6;
  margin-bottom: 8px;
  padding: 6px 8px;
  background: var(--warning-soft, rgba(245, 158, 11, 0.1));
  border-radius: 4px;
}
.marker-snippet {
  margin: 0 0 10px;
  padding: 8px 10px;
  background: var(--soft);
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 12px;
  line-height: 1.6;
  overflow: auto;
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
  max-height: 240px;
  overflow: auto;
}
.article-group + .article-group {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}
.article-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  font-size: 12px;
  font-weight: 600;
}
.article-group-name {
  color: var(--text1);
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
