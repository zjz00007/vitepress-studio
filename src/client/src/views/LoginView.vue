<script setup lang="ts">
import { ref } from 'vue'
import { NAlert, NButton, NForm, NFormItem, NInput } from 'naive-ui'
import { login, useStudio } from '../store'

const studio = useStudio()
const username = ref('')
const password = ref('')
const loading = ref(false)
const localError = ref('')

async function submit(): Promise<void> {
  if (loading.value) return
  localError.value = ''
  studio.authError = null
  if (!username.value.trim() || !password.value) {
    localError.value = '请输入用户名和密码'
    return
  }
  loading.value = true
  try {
    await login(username.value.trim(), password.value)
  } catch (e) {
    localError.value = (e as Error).message || '登录失败'
    password.value = ''
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <div class="login-card">
      <div class="login-brand">
        <div class="login-logo">V</div>
        <div>
          <div class="login-title">VitePress Studio</div>
          <div class="login-sub">登录后管理站点内容与配置</div>
        </div>
      </div>

      <NAlert
        v-if="localError || studio.authError"
        type="error"
        :bordered="false"
        class="login-alert"
      >
        {{ localError || studio.authError }}
      </NAlert>

      <NForm label-placement="top" :show-feedback="false" @submit.prevent="submit">
        <NFormItem label="用户名">
          <NInput
            v-model:value="username"
            placeholder="请输入用户名"
            autocomplete="username"
            autofocus
          />
        </NFormItem>
        <NFormItem label="密码" class="login-password">
          <NInput
            v-model:value="password"
            type="password"
            show-password-on="click"
            placeholder="请输入密码"
            autocomplete="current-password"
          />
        </NFormItem>
        <NButton
          attr-type="submit"
          type="primary"
          size="large"
          block
          :loading="loading"
          :disabled="loading"
        >
          登录
        </NButton>
      </NForm>

      <div class="login-foot">
        服务端模式 · HttpOnly Cookie 会话
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background:
    radial-gradient(1200px 600px at 10% 0%, rgba(24, 160, 88, 0.1), transparent 60%),
    radial-gradient(900px 500px at 100% 100%, rgba(32, 128, 240, 0.08), transparent 55%),
    #f6f7f9;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', Arial, sans-serif;
}
.login-card {
  width: 100%;
  max-width: 380px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 14px;
  box-shadow: 0 18px 48px rgba(16, 24, 40, 0.1);
  padding: 30px 28px 22px;
}
.login-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
}
.login-logo {
  width: 40px;
  height: 40px;
  border-radius: 11px;
  color: #fff;
  font-weight: 800;
  font-size: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #18a058, #36ad6a);
  flex-shrink: 0;
}
.login-title {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: #111827;
}
.login-sub {
  margin-top: 2px;
  font-size: 12px;
  color: #6b7280;
}
.login-alert {
  margin-bottom: 16px;
}
.login-password {
  margin-bottom: 20px;
}
.login-foot {
  margin-top: 20px;
  text-align: center;
  font-size: 11px;
  color: #9ca3af;
}
</style>
