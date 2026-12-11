<script setup lang="ts">
import { computed } from 'vue'
import draggable from 'vuedraggable'
import {
  NButton,
  NDropdown,
  NInput,
  createDiscreteApi,
  type DropdownOption
} from 'naive-ui'
import { countSidebarLinks, createPageLabelResolver, initNavUids } from '../lib/nav'
import { markDirty, useStudio } from '../store'
import type { SidebarItem } from '../../../shared/types'

/**
 * 侧边栏条目卡片（可递归）：
 * 分组内可以继续放页面或子分组，保持与 VitePress sidebar 数据结构一致。
 * 页面选择器由父视图统一持有，这里只负责发出 pick 事件。
 */
const props = defineProps<{
  item: SidebarItem
  /** 该条目所在的数组，删除时从这里移除 */
  list: SidebarItem[]
  index: number
  depth?: number
}>()

const emit = defineEmits<{
  (e: 'pick', item: SidebarItem): void
}>()

const { dialog } = createDiscreteApi(['dialog'])
const studio = useStudio()
const depth = computed(() => props.depth ?? 0)

/** 页面树只在 loadAll 后整体替换；resolver 内部按 pages 身份缓存 Map，逐条目调用是 O(1) */
const labelOf = computed(() => createPageLabelResolver(studio.pages))

function moreOptions(item: SidebarItem): DropdownOption[] {
  const options: DropdownOption[] = []
  if (!item.items) {
    options.push({ label: '更换链接', key: 'page' })
  } else {
    options.push({ label: item.collapsed ? '✓ 默认折叠' : '默认折叠', key: 'fold' })
  }
  options.push({ type: 'divider', key: 'divider' })
  options.push({ label: '删除', key: 'delete', props: { style: 'color: var(--error)' } })
  return options
}

function onSelect(key: string | number): void {
  if (key === 'page') {
    emit('pick', props.item)
  } else if (key === 'fold') {
    props.item.collapsed = !props.item.collapsed
    markDirty()
  } else if (key === 'delete') {
    dialog.warning({
      title: '删除侧边栏内容',
      content: `确定删除「${props.item.text || '未命名'}」吗？其中的页面也会一并移除，需点底部「保存」后生效。`,
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: () => {
        props.list.splice(props.index, 1)
        markDirty()
      }
    })
  }
}

function addChild(group: SidebarItem, asGroup: boolean): void {
  if (!group.items) group.items = []
  const child: SidebarItem = asGroup ? { text: '', items: [] } : { text: '', link: '' }
  initNavUids(child)
  group.items.push(child)
  markDirty()
}

function setOptional(key: 'base' | 'docFooterText' | 'rel' | 'target', v: string): void {
  if (v.trim()) props.item[key] = v
  else delete props.item[key]
  markDirty()
}

const dragIcon =
  '<circle cx="9" cy="5" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="19" r="1"/>'
const folderIcon = '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>'
const pageIcon = '<path d="M7 3h7l5 5v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M14 3v5h5"/>'
</script>

<template>
  <div class="menu-card" :class="{ 'is-child': depth > 0 }">
    <div class="menu-card-head">
      <span class="menu-drag drag" title="拖拽调整顺序">
        <svg class="icon" viewBox="0 0 24 24" v-html="dragIcon" />
      </span>
      <span class="menu-icon" :class="{ 'is-group': !!item.items }">
        <svg class="icon" viewBox="0 0 24 24" v-html="item.items ? folderIcon : pageIcon" />
      </span>
      <NInput
        v-model:value="item.text"
        size="small"
        class="menu-title"
        :placeholder="item.items ? '分组名称，如「入门」' : '页面名称'"
        @update:value="markDirty"
      />
      <span v-if="item.items" class="menu-count">{{ countSidebarLinks(item.items) }} 个页面</span>
      <div class="spacer" />
      <NDropdown trigger="click" :options="moreOptions(item)" @select="onSelect">
        <NButton size="tiny" quaternary class="menu-more" title="更多操作">⋯</NButton>
      </NDropdown>
    </div>

    <div v-if="!item.items" class="menu-line">
      <span class="menu-line-label">链接</span>
      <button type="button" class="page-chip" :class="{ 'is-empty': !item.link }" @click="emit('pick', item)">
        <span class="chip-text">{{ labelOf(item.link) }}</span>
        <span class="chip-action">{{ item.link ? '更换链接' : '选择链接' }}</span>
      </button>
    </div>

    <details v-if="!item.items" class="menu-advanced">
      <summary>更多设置 <span class="menu-advanced-hint">上一篇/下一篇文案、target、rel、base</span></summary>
      <div class="menu-advanced-grid">
        <label class="menu-advanced-field">
          <span>上一篇/下一篇文案</span>
          <NInput
            :value="item.docFooterText ?? ''"
            size="tiny"
            placeholder="留空使用页面标题"
            @update:value="(v: string) => setOptional('docFooterText', v)"
          />
        </label>
        <label class="menu-advanced-field">
          <span>链接基路径 base</span>
          <NInput
            :value="item.base ?? ''"
            size="tiny"
            placeholder="/guide/"
            @update:value="(v: string) => setOptional('base', v)"
          />
        </label>
        <label class="menu-advanced-field">
          <span>target</span>
          <NInput
            :value="item.target ?? ''"
            size="tiny"
            placeholder="_blank"
            @update:value="(v: string) => setOptional('target', v)"
          />
        </label>
        <label class="menu-advanced-field">
          <span>rel</span>
          <NInput
            :value="item.rel ?? ''"
            size="tiny"
            placeholder="noopener noreferrer"
            @update:value="(v: string) => setOptional('rel', v)"
          />
        </label>
      </div>
    </details>

    <div v-else class="menu-children">
      <draggable
        v-model="item.items"
        item-key="__uid"
        handle=".menu-drag"
        animation="200"
        @end="markDirty"
      >
        <template #item="{ element, index: i }">
          <SidebarItemCard
            :item="element"
            :list="item.items!"
            :index="i"
            :depth="depth + 1"
            @pick="(target: SidebarItem) => emit('pick', target)"
          />
        </template>
      </draggable>
      <div class="add-row" style="margin-top: 2px">
        <button type="button" class="add-mini" @click="addChild(item, false)">＋ 添加页面</button>
        <button type="button" class="add-mini" @click="addChild(item, true)">＋ 添加分组</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.is-child .menu-card-head {
  gap: 8px;
}
.is-child .menu-icon {
  width: 20px;
  height: 20px;
}
.is-child .menu-line,
.is-child .menu-children {
  margin-left: 42px;
}
.menu-advanced {
  margin: 6px 0 0 42px;
  font-size: 12px;
  color: var(--text3);
}
.menu-advanced > summary {
  cursor: pointer;
  user-select: none;
}
.menu-advanced-hint {
  color: var(--text4);
  margin-left: 4px;
}
.menu-advanced-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  margin-top: 8px;
}
.menu-advanced-field {
  display: flex;
  align-items: center;
  gap: 8px;
}
.menu-advanced-field > span {
  flex-shrink: 0;
  width: 110px;
  text-align: right;
  font-size: 12px;
  color: var(--text3);
}
.menu-advanced-field :deep(.n-input) {
  flex: 1;
  min-width: 0;
}
</style>
