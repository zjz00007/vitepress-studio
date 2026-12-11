<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import draggable from 'vuedraggable'
import {
  NButton,
  NCheckbox,
  NDropdown,
  NEmpty,
  NInput,
  NModal,
  createDiscreteApi,
  type DropdownOption
} from 'naive-ui'
import PageSelectorModal from '../components/PageSelectorModal.vue'
import { markDirty, themeConfig, useStudio } from '../store'
import { createPageLabelResolver, initNavUids } from '../lib/nav'
import type { NavLink } from '../../../shared/types'

const tc = themeConfig
const { dialog } = createDiscreteApi(['dialog'])
const studio = useStudio()

function ensureNav(): NavLink[] {
  if (!tc().nav) tc().nav = []
  for (const item of tc().nav!) initNavUids(item)
  return tc().nav!
}

const nav = ref<NavLink[]>(ensureNav())

// 「放弃修改」会 loadAll() 整体替换 studio.config，而视图不会重建；
// 跟随配置对象身份换新引用，避免继续编辑已被丢弃的旧数组。
watch(
  () => studio.config,
  () => {
    nav.value = ensureNav()
  }
)

/** 页面选择器返回的是路由，界面上统一显示用户认识的页面标题 */
const labelOf = computed(() => createPageLabelResolver(studio.pages))

// ---------- 页面选择器 ----------

const pickerVisible = ref(false)
const pickerTarget = ref<{ obj: Record<string, unknown>; key: string } | null>(null)

function openPicker(obj: Record<string, unknown>, key: string): void {
  pickerTarget.value = { obj, key }
  pickerVisible.value = true
}

/** 选择器返回最终链接（站内 /xxx 或自定义 URL），直接写入，不再补前缀 */
function onPicked(link: string): void {
  const target = pickerTarget.value
  if (target) {
    target.obj[target.key] = link
    markDirty()
  }
}

// ---------- 增删 ----------

function newLink(): NavLink {
  return { text: '', link: '' }
}

function addLink(): void {
  const item = newLink()
  initNavUids(item)
  nav.value.push(item)
  markDirty()
}

function addDropdown(): void {
  const item: NavLink = { text: '', items: [] }
  initNavUids(item)
  nav.value.push(item)
  markDirty()
}

function addChild(group: NavLink): void {
  if (!group.items) group.items = []
  const child = newLink()
  initNavUids(child)
  group.items.push(child)
  markDirty()
}

function confirmRemove(list: NavLink[], index: number, item: NavLink): void {
  dialog.warning({
    title: '删除菜单项',
    content: `确定删除「${item.text || '未命名菜单'}」吗？删除后需点页面底部「保存」才会生效。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => {
      list.splice(index, 1)
      markDirty()
    }
  })
}

function onDrop(): void {
  markDirty()
}

// ---------- 更多菜单：高级设置收进弹窗，不再铺在页面上 ----------

function moreOptions(item: NavLink): DropdownOption[] {
  return [
    { label: '更换链接', key: 'page', disabled: !!item.items },
    { label: '高级设置', key: 'advanced' },
    { type: 'divider', key: 'divider' },
    { label: '删除', key: 'delete', props: { style: 'color: var(--error)' } }
  ]
}

function onMoreSelect(key: string | number, item: NavLink, list: NavLink[], index: number): void {
  if (key === 'page') openPicker(item as unknown as Record<string, unknown>, 'link')
  else if (key === 'advanced') openAdvanced(item)
  else if (key === 'delete') confirmRemove(list, index, item)
}

const advancedVisible = ref(false)
const advancedTarget = ref<NavLink | null>(null)

function openAdvanced(item: NavLink): void {
  advancedTarget.value = item
  advancedVisible.value = true
}

const newTab = computed<boolean>({
  get: () => advancedTarget.value?.target === '_blank',
  set: (v: boolean) => {
    const target = advancedTarget.value
    if (!target) return
    target.target = v ? '_blank' : undefined
    if (v && !target.rel) target.rel = 'noopener'
    if (!v) target.rel = undefined
    markDirty()
  }
})

const activeMatch = computed<string>({
  get: () => advancedTarget.value?.activeMatch ?? '',
  set: (v: string) => {
    if (!advancedTarget.value) return
    advancedTarget.value.activeMatch = v || undefined
    markDirty()
  }
})

const noIcon = computed<boolean>({
  get: () => advancedTarget.value?.noIcon === true,
  set: (v: boolean) => {
    if (!advancedTarget.value) return
    advancedTarget.value.noIcon = v || undefined
    markDirty()
  }
})

// ---------- 图标 ----------

const dragIcon =
  '<circle cx="9" cy="5" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="19" r="1"/>'
const folderIcon = '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>'
const pageIcon = '<path d="M7 3h7l5 5v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M14 3v5h5"/>'
</script>

<template>
  <div class="card">
    <div class="card-title">
      <div class="row">
        <span>顶部导航</span>
        <span class="card-sub">共 {{ nav.length }} 个菜单 · 拖拽可调整顺序</span>
      </div>
    </div>

    <NEmpty v-if="nav.length === 0" description="还没有导航菜单" size="small" style="margin: 28px 0">
      <template #extra>
        <NButton type="primary" size="small" @click="addLink">添加第一个菜单项</NButton>
      </template>
    </NEmpty>

    <draggable
      v-else
      v-model="nav"
      item-key="__uid"
      handle=".menu-drag"
      animation="200"
      @end="onDrop"
    >
      <template #item="{ element, index }">
        <div class="menu-card">
          <div class="menu-card-head">
            <span class="menu-drag drag" title="拖拽调整顺序">
              <svg class="icon" viewBox="0 0 24 24" v-html="dragIcon" />
            </span>
            <span class="menu-icon" :class="{ 'is-group': !!element.items }">
              <svg class="icon" viewBox="0 0 24 24" v-html="element.items ? folderIcon : pageIcon" />
            </span>
            <NInput
              v-model:value="element.text"
              size="small"
              class="menu-title"
              placeholder="菜单名称，如「使用指南」"
              @update:value="markDirty"
            />
            <div class="spacer" />
            <NDropdown
              trigger="click"
              :options="moreOptions(element)"
              @select="(k: string | number) => onMoreSelect(k, element, nav, index)"
            >
              <NButton size="tiny" quaternary class="menu-more" title="更多操作">⋯</NButton>
            </NDropdown>
          </div>

          <!-- 普通菜单：直接选一个页面 -->
          <div v-if="!element.items" class="menu-line">
            <span class="menu-line-label">链接</span>
            <button
              type="button"
              class="page-chip"
              :class="{ 'is-empty': !element.link }"
              @click="openPicker(element as unknown as Record<string, unknown>, 'link')"
            >
              <span class="chip-text">{{ labelOf(element.link) }}</span>
              <span class="chip-action">{{ element.link ? '更换链接' : '选择链接' }}</span>
            </button>
          </div>

          <!-- 下拉菜单：展开后是页面列表 -->
          <div v-else class="menu-children">
            <draggable
              v-model="element.items"
              item-key="__uid"
              handle=".menu-drag"
              animation="200"
              @end="onDrop"
            >
              <template #item="{ element: child, index: ci }">
                <div class="child-row">
                  <span class="menu-drag drag" title="拖拽调整顺序">
                    <svg class="icon" viewBox="0 0 24 24" v-html="dragIcon" />
                  </span>
                  <NInput
                    v-model:value="child.text"
                    size="small"
                    class="child-title"
                    placeholder="子菜单名称"
                    @update:value="markDirty"
                  />
                  <button
                    type="button"
                    class="page-chip compact"
                    :class="{ 'is-empty': !child.link }"
                    @click="openPicker(child as unknown as Record<string, unknown>, 'link')"
                  >
                    <span class="chip-text">{{ labelOf(child.link) }}</span>
                    <span class="chip-action">{{ child.link ? '更换' : '选择' }}</span>
                  </button>
                  <NDropdown
                    trigger="click"
                    :options="moreOptions(child)"
                    @select="(k: string | number) => onMoreSelect(k, child, element.items!, ci)"
                  >
                    <NButton size="tiny" quaternary class="menu-more" title="更多操作">⋯</NButton>
                  </NDropdown>
                </div>
              </template>
            </draggable>
            <button type="button" class="add-mini" @click="addChild(element)">＋ 添加页面</button>
          </div>
        </div>
      </template>
    </draggable>

    <div v-if="nav.length > 0" class="add-row">
      <NButton size="small" dashed @click="addLink">＋ 添加菜单项</NButton>
      <NButton size="small" dashed @click="addDropdown">＋ 添加下拉菜单</NButton>
    </div>

    <PageSelectorModal v-model:show="pickerVisible" @select="onPicked" />

    <NModal
      v-model:show="advancedVisible"
      preset="card"
      title="高级设置"
      style="width: 460px; max-width: 92vw"
    >
      <div class="switch-row">
        <div>
          <div class="switch-title">在新窗口打开</div>
          <div class="hint">默认在当前窗口打开</div>
        </div>
        <NCheckbox :checked="newTab" @update:checked="(v: boolean) => (newTab = v)" />
      </div>
      <div class="switch-row mt16">
        <div>
          <div class="switch-title">隐藏外链图标</div>
          <div class="hint">仅对外部链接生效</div>
        </div>
        <NCheckbox :checked="noIcon" @update:checked="(v: boolean) => (noIcon = v)" />
      </div>
      <div class="form-item mt16">
        <label class="form-label">高亮匹配路径</label>
        <NInput
          :value="activeMatch"
          size="small"
          placeholder="一般留空即可"
          @update:value="(v: string) => (activeMatch = v)"
        />
        <div class="hint">
          一般留空。仅当菜单指向栏目目录、需要在栏目内所有页面保持高亮时填写，如 /guide/。
        </div>
      </div>
    </NModal>
  </div>
</template>
