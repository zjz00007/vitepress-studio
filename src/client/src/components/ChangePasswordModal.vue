<script setup lang="ts">
import { ref, watch } from 'vue'
import { NAlert, NButton, NForm, NFormItem, NInput, NModal, createDiscreteApi } from 'naive-ui'
import { api } from '../api'

const { message } = createDiscreteApi(['message'])

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ (e: 'update:show', value: boolean): void }>()

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const loading = ref(false)
const error = ref('')

function close(): void {
  emit('update:show', false)
}

function onShowChange(value: boolean): void {
  emit('update:show', value)
}

watch(
  () => props.show,
  (show) => {
    if (!show) return
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    error.value = ''
    loading.value = false
  }
)

async function submit(): Promise<void> {
  if (loading.value) return
  error.value = ''
  if (!currentPassword.value || !newPassword.value) {
    error.value = '请填写当前密码和新密码'
    return
  }
  if (newPassword.value !== confirmPassword.value) {
    error.value = '两次输入的新密码不一致'
    return
  }
  loading.value = true
  try {
    await api.changePassword({
      currentPassword: currentPassword.value,
      newPassword: newPassword.value
    })
    message.success('密码已修改，其他设备的登录会话已失效')
    close()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="修改密码"
    style="width: 420px; max-width: calc(100vw - 32px)"
    :mask-closable="!loading"
    @update:show="onShowChange"
  >
    <NAlert v-if="error" type="error" :bordered="false" style="margin-bottom: 14px">
      {{ error }}
    </NAlert>

    <NForm label-placement="top" :show-feedback="false" @submit.prevent="submit">
      <NFormItem label="当前密码">
        <NInput
          v-model:value="currentPassword"
          type="password"
          show-password-on="click"
          autocomplete="current-password"
        />
      </NFormItem>
      <NFormItem label="新密码">
        <NInput
          v-model:value="newPassword"
          type="password"
          show-password-on="click"
          placeholder="至少 6 位"
          autocomplete="new-password"
        />
      </NFormItem>
      <NFormItem label="确认新密码">
        <NInput
          v-model:value="confirmPassword"
          type="password"
          show-password-on="click"
          autocomplete="new-password"
          @keydown.enter="submit"
        />
      </NFormItem>
      <div class="modal-actions" style="margin-top: 16px">
        <NButton :disabled="loading" @click="close">取消</NButton>
        <NButton attr-type="submit" type="primary" :loading="loading">保存</NButton>
      </div>
    </NForm>
  </NModal>
</template>
