<script setup lang="ts">
import { NButton } from 'naive-ui'
import { requestConfigDiscard, requestConfigSave, useStudio } from '../store'

/**
 * 表单页底部的配置保存操作（与首页配置的保存按钮同一形态）。
 * 保存/放弃都走 App.vue 注册的全局流程：diff 预览确认 → 落盘。
 * dirtyOnly 用于文章发布等「只有产生待保存配置时才出现」的页面。
 */
withDefaults(defineProps<{ dirtyOnly?: boolean }>(), { dirtyOnly: false })

const studio = useStudio()
</script>

<template>
  <div v-if="!dirtyOnly || studio.dirty" class="row form-actions">
    <NButton size="small" @click="requestConfigDiscard">放弃修改</NButton>
    <NButton type="primary" :loading="studio.saving" @click="requestConfigSave">保存</NButton>
  </div>
</template>

<style scoped>
.form-actions {
  justify-content: flex-end;
  margin-top: 16px;
}
</style>
