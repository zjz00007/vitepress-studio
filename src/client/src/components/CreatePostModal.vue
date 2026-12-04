<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  NButton,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NRadio,
  NRadioGroup,
  NSelect,
  createDiscreteApi
} from 'naive-ui'
import { api } from '../api'
import { refreshFiles, refreshPages, useStudio } from '../store'
import { columnOptions } from '../lib/columns'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
  (e: 'created', relPath: string): void
}>()

const { message } = createDiscreteApi(['message'])
const studio = useStudio()

const form = ref({
  title: '',
  dir: '',
  slugMode: 'auto' as 'auto' | 'custom',
  slug: '',
  description: ''
})
const submitting = ref(false)

watch(
  () => props.show,
  (v) => {
    if (v) {
      form.value = { title: '', dir: '', slugMode: 'auto', slug: '', description: '' }
      submitting.value = false
    }
  }
)

// 所属栏目下拉：与列表筛选共用统一栏目逻辑（lib/columns.ts）；
// 保留可输入模式，允许直接键入新目录名（创建文章时自动建目录）
const dirOptions = computed(() => columnOptions(studio.pages, studio.config.columns))

function onDirUpdate(v: string | null): void {
  form.value.dir = v ?? ''
}

const slugPreview = computed(() => {
  const d = new Date()
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  return `post-${ymd}-xxxxxx.md`
})

/** 自定义文件名只允许 ASCII 安全字符，避免中文文件名导致路由编码问题 */
const slugPattern = /^[A-Za-z0-9._-]+$/
const slugError = computed(() => {
  if (form.value.slugMode !== 'custom') return ''
  const s = form.value.slug.trim()
  if (!s) return ''
  return slugPattern.test(s) ? '' : '只能使用字母、数字、点、下划线和连字符，不能包含中文'
})

async function submit(): Promise<void> {
  if (!form.value.title.trim()) return void message.warning('请填写文章标题')
  if (form.value.slugMode === 'custom') {
    const slug = form.value.slug.trim()
    if (!slug) return void message.warning('请填写文件名')
    if (slugError.value) return void message.warning(slugError.value)
  }
  submitting.value = true
  try {
    const res = await api.createPost({
      title: form.value.title.trim(),
      dir: form.value.dir || undefined,
      slug: form.value.slugMode === 'custom' ? form.value.slug.trim() : undefined,
      description: form.value.description.trim() || undefined
    })
    await refreshFiles()
    await refreshPages()
    emit('update:show', false)
    emit('created', res.relPath)
    message.success(`已创建文章：${res.relPath}`)
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="新增文章"
    style="width: 520px; max-width: 92vw"
    :bordered="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NForm label-placement="top">
      <NFormItem label="标题" required>
        <NInput v-model:value="form.title" placeholder="文章标题（写入 frontmatter title）" maxlength="100" />
      </NFormItem>
      <NFormItem label="所属栏目">
        <NSelect
          :value="form.dir"
          :options="dirOptions"
          filterable
          tag
          placeholder="选择文章栏目，或输入名称新建目录"
          @update:value="onDirUpdate"
        />
      </NFormItem>
      <NFormItem label="文件名">
        <NRadioGroup v-model:value="form.slugMode">
          <NRadio value="auto">自动生成 ID</NRadio>
          <NRadio value="custom">自定义名称</NRadio>
        </NRadioGroup>
      </NFormItem>
      <NFormItem v-if="form.slugMode === 'custom'" label="文件名（不含 .md）">
        <NInput v-model:value="form.slug" :status="slugError ? 'error' : undefined" placeholder="如 getting-started，仅支持字母、数字、-、_、." />
        <div v-if="slugError" class="slug-error">{{ slugError }}</div>
      </NFormItem>
      <NFormItem v-else label=" ">
        <div class="slug-hint">系统自动生成唯一文件名（CMS ID 风格），如 {{ slugPreview }}</div>
      </NFormItem>
      <NFormItem label="描述（可选）">
        <NInput v-model:value="form.description" type="textarea" :rows="2" placeholder="文章摘要，写入 frontmatter description" />
      </NFormItem>
    </NForm>
    <div class="modal-actions mt8">
      <NButton @click="emit('update:show', false)">取消</NButton>
      <NButton type="primary" :loading="submitting" @click="submit">创建文章</NButton>
    </div>
  </NModal>
</template>

<style scoped>
.slug-hint {
  font-size: 12px;
  color: var(--text4);
}
.slug-error {
  margin-top: 4px;
  font-size: 12px;
  color: var(--error);
}
</style>
