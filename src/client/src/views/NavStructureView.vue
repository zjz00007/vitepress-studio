<script setup lang="ts">
import { ref, watch } from 'vue'
import NavEditorView from './NavEditorView.vue'
import SidebarEditorView from './SidebarEditorView.vue'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'

/**
 * 导航结构：顶部导航 + 侧边栏合并为一个视图。
 * 用 v-show（而非 v-if）保持已挂载的子视图状态，切换 Tab 不丢失编辑状态；
 * 侧边栏首次切过去才挂载，避免「只看顶部导航」时白跑一次 /api/columns。
 * 页头由 App.vue 统一渲染，这里不再重复。
 */
const activeTab = ref<'nav' | 'sidebar'>('nav')
const sidebarMounted = ref(false)
watch(activeTab, (tab) => {
  if (tab === 'sidebar') sidebarMounted.value = true
}, { immediate: true })

defineEmits<{ (e: 'dirty'): void }>()
</script>

<template>
  <div>
    <div class="page-tabs">
      <button type="button" class="tab" :class="{ active: activeTab === 'nav' }" @click="activeTab = 'nav'">
        顶部导航
      </button>
      <button type="button" class="tab" :class="{ active: activeTab === 'sidebar' }" @click="activeTab = 'sidebar'">
        侧边栏
      </button>
    </div>

    <div v-show="activeTab === 'nav'">
      <NavEditorView @dirty="$emit('dirty')" />
    </div>
    <div v-if="sidebarMounted" v-show="activeTab === 'sidebar'">
      <SidebarEditorView @dirty="$emit('dirty')" />
    </div>

    <ConfigSaveBar />
  </div>
</template>
