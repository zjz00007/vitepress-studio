<script setup lang="ts">
/**
 * 媒体存储设置（工具级，不是站点配置）。
 *
 * 凭证只 POST 给本机 Studio 服务端，写 ~/.vitepress-studio/secrets.json；
 * 浏览器不会拿到明文，也不写进 studio.config.json（不进 git / diff / 备份 / SSE）。
 *
 * 云存储 SDK（cos-nodejs-sdk-v5 / ali-oss）是可选依赖：缺失时在本弹窗内可视化一键安装
 * （服务端子进程执行 + 轮询日志，和初始化向导搭 vitepress 同一套交互），装到 Studio
 * 用户目录 deps/，不修改站点项目的 package.json。
 *
 * 测试连接使用**已保存**的设置：修改表单后要先保存，再测试。
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import {
  NAlert,
  NButton,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NRadio,
  NRadioGroup,
  NSpin,
  createDiscreteApi
} from 'naive-ui'
import { api } from '../api'
import type {
  DependencyStatusResponse,
  MediaProviderId,
  MediaSecretsUpdateRequest,
  MediaSettingsView,
  MediaTestResult,
  OptionalDependencyId
} from '../../../shared/types'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{
  'update:show': [boolean]
  changed: []
}>()

const { message, dialog } = createDiscreteApi(['message', 'dialog'])

const loading = ref(false)
const saving = ref(false)
const testing = ref(false)
const view = ref<MediaSettingsView | null>(null)
const testResult = ref<MediaTestResult | null>(null)

const form = reactive({
  provider: 'local' as MediaProviderId,
  bucket: '',
  region: '',
  domain: ''
})

const secrets = reactive({
  secretId: '',
  secretKey: ''
})

/** 已保存凭证的占位值：输入框里显示 ****，聚焦时清空以便输入新凭证 */
const SECRET_MASK = '****'

const providerFromEnv = computed(() => view.value?.providerSource === 'env')
const isCos = computed(() => form.provider === 'cos')
const isOss = computed(() => form.provider === 'oss')
const isCloud = computed(() => isCos.value || isOss.value)
const providerLabel = computed(() => (isOss.value ? '阿里云 OSS' : '腾讯云 COS'))
const idLabel = computed(() => (isOss.value ? 'AccessKey ID' : 'SecretId'))
const keyLabel = computed(() => (isOss.value ? 'AccessKey Secret' : 'SecretKey'))

/** 当前选中后端的配置 / 凭证状态；不同后端互不串用 */
function providerConfigOf(provider: MediaProviderId) {
  if (provider !== 'cos' && provider !== 'oss') return null
  return view.value?.providers[provider] ?? null
}
function secretStateOf(provider: MediaProviderId) {
  if (provider !== 'cos' && provider !== 'oss') return null
  return view.value?.secrets[provider] ?? null
}
const currentSecretState = computed(() => secretStateOf(form.provider))
const secretFromEnv = computed(() => currentSecretState.value?.source === 'env')
const secretConfigured = computed(() => currentSecretState.value?.configured === true)

/** 用某个后端自己的已保存值回填表单；未配置的后端保持空白 */
function applyProviderForm(provider: MediaProviderId): void {
  const cfg = providerConfigOf(provider)
  form.bucket = cfg?.bucket ?? ''
  form.region = cfg?.region ?? ''
  form.domain = cfg?.domain ?? ''
  const st = secretStateOf(provider)
  secrets.secretId = st?.configured ? SECRET_MASK : ''
  secrets.secretKey = st?.configured ? SECRET_MASK : ''
  testResult.value = null
}

async function load(): Promise<void> {
  loading.value = true
  testResult.value = null
  try {
    const v = await api.getMediaSettings()
    view.value = v
    form.provider = v.provider
    applyProviderForm(v.provider)
  } catch (e) {
    message.error(`读取媒体设置失败：${(e as Error).message}`)
  } finally {
    loading.value = false
  }
}

/** 聚焦已保存的凭证输入框时清空 ****，方便直接输入新值 */
function beginSecretEdit(field: 'secretId' | 'secretKey'): void {
  if (secretConfigured.value && secrets[field] === SECRET_MASK) secrets[field] = ''
}

/** 没输入新值就失焦时恢复 ****，避免看起来像凭证被清空了 */
function endSecretEdit(field: 'secretId' | 'secretKey'): void {
  if (secretConfigured.value && secrets[field].trim() === '') secrets[field] = SECRET_MASK
}


// ---------- 云存储 SDK 状态 + 可视化安装 ----------

const depsStatus = ref<DependencyStatusResponse | null>(null)
const depsLoading = ref(false)
const depLogbox = ref<HTMLElement | null>(null)

const currentDepId = computed<OptionalDependencyId | null>(() =>
  form.provider === 'cos' || form.provider === 'oss' ? form.provider : null
)
const currentDep = computed(() => {
  const id = currentDepId.value
  if (!id || !depsStatus.value) return null
  return depsStatus.value.deps.find((d) => d.id === id) ?? null
})
const activeInstall = computed(() => {
  const id = currentDepId.value
  const st = depsStatus.value?.install
  if (!id || !st || st.id !== id) return null
  return st
})
const depInstalling = computed(() => activeInstall.value?.running === true)

let depPollTimer: ReturnType<typeof setInterval> | null = null
let depTickTimer: ReturnType<typeof setInterval> | null = null
const depElapsedSec = ref(0)
const depElapsedText = computed(() => {
  const s = depElapsedSec.value
  const m = Math.floor(s / 60)
  return m > 0 ? `${m} 分 ${String(s % 60).padStart(2, '0')} 秒` : `${s} 秒`
})

function startDepTick(startedAt?: string | null): void {
  stopDepTick()
  const parsed = startedAt ? Date.parse(startedAt) : NaN
  const origin = Number.isNaN(parsed) ? Date.now() : parsed
  const tick = (): void => {
    depElapsedSec.value = Math.max(0, Math.floor((Date.now() - origin) / 1000))
  }
  tick()
  depTickTimer = setInterval(tick, 1000)
}
function stopDepTick(): void {
  if (depTickTimer) {
    clearInterval(depTickTimer)
    depTickTimer = null
  }
}
function stopDepPolling(): void {
  if (depPollTimer) {
    clearInterval(depPollTimer)
    depPollTimer = null
  }
}

async function scrollDepLogs(): Promise<void> {
  await nextTick()
  if (depLogbox.value) depLogbox.value.scrollTop = depLogbox.value.scrollHeight
}

function syncDepPolling(): void {
  const st = depsStatus.value?.install
  if (st?.running) {
    if (!depPollTimer) depPollTimer = setInterval(() => void refreshDepStatus(), 1500)
    if (!depTickTimer) startDepTick(st.startedAt)
  } else {
    stopDepPolling()
    stopDepTick()
  }
}

async function refreshDepStatus(notifyOnFinish = true): Promise<void> {
  const wasRunning = depsStatus.value?.install.running === true
  try {
    const next = await api.depsStatus()
    depsStatus.value = next
    await scrollDepLogs()
    if (wasRunning && !next.install.running && notifyOnFinish) {
      if (next.install.result) {
        const dep = next.deps.find((d) => d.id === next.install.id)
        message.success(`${dep?.label ?? '存储 SDK'} 安装成功`)
      } else if (next.install.error) {
        message.error(next.install.error)
      }
    }
    syncDepPolling()
  } catch {
    /* 轮询瞬时失败忽略，下次再试 */
  }
}

async function loadDeps(): Promise<void> {
  depsLoading.value = true
  try {
    depsStatus.value = await api.depsStatus()
    syncDepPolling()
  } catch {
    /* 依赖状态读取失败不阻断存储设置表单 */
  } finally {
    depsLoading.value = false
  }
}

async function installDep(): Promise<void> {
  const id = currentDepId.value
  if (!id) return
  const st = depsStatus.value?.install
  if (st?.running && st.id !== id) {
    message.warning('另一个存储依赖正在安装，请等待完成后重试')
    return
  }
  try {
    const next = await api.installDependency({ id })
    depsStatus.value = next
    if (next.install.running) {
      startDepTick(next.install.startedAt)
    } else if (next.install.result) {
      const last = next.install.logs[next.install.logs.length - 1]
      message.success(last || '依赖已就绪')
    } else if (next.install.error) {
      message.error(next.install.error)
    }
    syncDepPolling()
  } catch (e) {
    message.error(`启动安装失败：${(e as Error).message}`)
  }
}

watch(
  () => props.show,
  (show) => {
    if (show) {
      void load()
      void loadDeps()
    } else {
      stopDepPolling()
      stopDepTick()
    }
  }
)

watch(
  () => form.provider,
  (p) => {
    // 用户切换后端：只回填该后端自己的配置；没有配置就留空
    if (!loading.value) applyProviderForm(p)
    if (p === 'cos' || p === 'oss') void loadDeps()
  }
)

onBeforeUnmount(() => {
  stopDepPolling()
  stopDepTick()
})

async function save(): Promise<void> {
  if (isCloud.value && (!form.bucket.trim() || !form.region.trim())) {
    message.warning(`${providerLabel.value} 需要填写 bucket 和 region`)
    return
  }

  const enteringId = secrets.secretId.trim() !== '' && secrets.secretId !== SECRET_MASK
  const enteringKey = secrets.secretKey.trim() !== '' && secrets.secretKey !== SECRET_MASK
  if (!secretConfigured.value && !secretFromEnv.value && (enteringId || enteringKey) && !(enteringId && enteringKey)) {
    message.warning(`首次配置凭证请同时填写 ${idLabel.value} 和 ${keyLabel.value}`)
    return
  }

  saving.value = true
  try {
    await api.saveMediaSettings({
      provider: form.provider,
      bucket: form.bucket.trim(),
      region: form.region.trim(),
      domain: form.domain.trim()
    })

    // 只有云端存储需要凭证；切换回本地时不清除已保存的凭证，方便下次切回
    if (isCloud.value && (enteringId || enteringKey)) {
      // 只提交本次填写的字段：留空表示保持原值，不能把已有密钥意外清掉
      const secretPatch: MediaSecretsUpdateRequest = {}
      if (form.provider === 'cos' || form.provider === 'oss') {
        secretPatch.provider = form.provider
      }
      if (enteringId) secretPatch.secretId = secrets.secretId.trim()
      if (enteringKey) secretPatch.secretKey = secrets.secretKey.trim()
      await api.saveMediaSecrets(secretPatch)
    }

    const v = await api.getMediaSettings()
    view.value = v
    applyProviderForm(v.provider)
    message.success('存储设置已保存')
    emit('changed')
    emit('update:show', false)
  } catch (e) {
    message.error(`保存失败：${(e as Error).message}`)
  } finally {
    saving.value = false
  }
}

async function test(): Promise<void> {
  testing.value = true
  try {
    const r = await api.testMedia()
    testResult.value = r
    if (r.ok) message.success(r.message)
    else message.error(r.message)
  } catch (e) {
    testResult.value = null
    message.error(`测试失败：${(e as Error).message}`)
  } finally {
    testing.value = false
  }
}

function clearSecrets(): void {
  const provider = form.provider === 'cos' || form.provider === 'oss' ? form.provider : undefined
  dialog.warning({
    title: '清除媒体凭证',
    content: `删除已保存的 ${providerLabel.value} 凭证后，该后端将无法上传。`,
    positiveText: '清除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        view.value = await api.clearMediaSecrets(provider)
        leftoversReset()
        message.success('已清除媒体凭证')
      } catch (e) {
        message.error(`清除失败：${(e as Error).message}`)
        return false
      }
    }
  })
}

function leftoversReset(): void {
  secrets.secretId = ''
  secrets.secretKey = ''
  testResult.value = null
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="存储设置"
    :style="{ width: '580px', maxWidth: 'calc(100vw - 32px)' }"
    @update:show="emit('update:show', $event)"
  >
    <NSpin :show="loading">
      <div class="media-settings-body">
        <NAlert v-if="providerFromEnv" type="info" :bordered="false" class="media-alert">
          存储后端由环境变量指定，界面切换不生效
        </NAlert>

        <NForm label-placement="left" :label-width="112" size="small" :show-feedback="false">
          <NFormItem label="存储后端">
            <NRadioGroup
              v-model:value="form.provider"
              :disabled="providerFromEnv"
              class="media-radio-group"
            >
              <NRadio value="local">本地存储</NRadio>
              <NRadio value="cos">腾讯云 COS</NRadio>
              <NRadio value="oss">阿里云 OSS</NRadio>
            </NRadioGroup>
          </NFormItem>

          <template v-if="isCloud">
            <NFormItem label="Bucket">
              <NInput
                v-model:value="form.bucket"
                :placeholder="isOss ? 'my-bucket' : 'name-1250000000'"
              />
            </NFormItem>
            <NFormItem label="Region">
              <div class="media-field">
                <NInput
                  v-model:value="form.region"
                  :placeholder="isOss ? 'oss-cn-hangzhou' : 'ap-guangzhou'"
                />
                <div v-if="isOss" class="media-hint">存储桶地域，如 oss-cn-hangzhou（可省略 oss- 前缀）</div>
              </div>
            </NFormItem>

            <NFormItem label="域名">
              <div class="media-field">
                <NInput
                  v-model:value="form.domain"
                  :placeholder="isOss ? 'cdn.example.com' : 'abc.sssi.cn'"
                />
                <div class="media-hint">如 cdn.example.com，留空用默认域名</div>
              </div>
            </NFormItem>

            <NAlert v-if="secretFromEnv" type="info" :bordered="false" class="media-alert">
              凭证来自环境变量
            </NAlert>

            <NFormItem :label="idLabel">
              <NInput
                v-model:value="secrets.secretId"
                :disabled="secretFromEnv"
                :placeholder="secretConfigured ? '****' : isOss ? 'LTAI...' : 'AKID...'"
                @focus="beginSecretEdit('secretId')"
                @blur="endSecretEdit('secretId')"
              />
            </NFormItem>
            <NFormItem :label="keyLabel">
              <NInput
                v-model:value="secrets.secretKey"
                type="password"
                show-password-on="click"
                :disabled="secretFromEnv"
                :placeholder="secretConfigured ? '****' : isOss ? '输入 AccessKey Secret' : '输入 SecretKey'"
                @focus="beginSecretEdit('secretKey')"
                @blur="endSecretEdit('secretKey')"
              />
            </NFormItem>

            <NButton
              v-if="secretConfigured && !secretFromEnv"
              class="media-clear-secret"
              size="tiny"
              tertiary
              type="error"
              @click="clearSecrets"
            >
              清除凭证
            </NButton>

            <!-- 云存储 SDK 状态 + 可视化一键安装 -->
            <div v-if="currentDepId" class="dep-box">
              <div v-if="depsLoading && !depsStatus" class="media-hint">正在检查 {{ providerLabel }} SDK 安装状态…</div>
              <template v-else-if="currentDep">
                <NAlert
                  v-if="currentDep.installed"
                  type="success"
                  :bordered="false"
                  class="media-alert dep-alert"
                >
                  {{ currentDep.label }}（{{ currentDep.packageName }}<template v-if="currentDep.version"> v{{ currentDep.version }}</template>）已就绪
                </NAlert>
                <template v-else>
                  <NAlert type="warning" :bordered="false" class="media-alert dep-alert">
                    未安装 {{ currentDep.label }}（{{ currentDep.packageName }}），{{ providerLabel }}上传与测试连接需要它。
                  </NAlert>
                  <div class="dep-actions">
                    <NButton
                      size="small"
                      type="primary"
                      :loading="depInstalling"
                      :disabled="depInstalling"
                      @click="installDep"
                    >
                      {{ depInstalling ? '正在安装…' : `一键安装 ${currentDep.label}` }}
                    </NButton>
                  </div>
                </template>

                <template v-if="activeInstall && (activeInstall.running || activeInstall.logs.length > 0)">
                  <div v-if="activeInstall.running" class="run-banner">
                    <span class="run-spinner" aria-hidden="true"></span>
                    <div class="run-banner-text">
                      <div class="run-banner-title">正在安装 {{ currentDep.label }}，已耗时 {{ depElapsedText }}</div>
                      <div class="run-banner-sub">首次安装需要下载依赖包，<b>请勿关闭本页面</b>（关闭设置弹窗不影响后台安装）。</div>
                    </div>
                  </div>
                  <div ref="depLogbox" class="logbox dep-log">{{ activeInstall.logs.join('\n') || '等待输出…' }}</div>
                  <NAlert
                    v-if="!activeInstall.running && activeInstall.result === false"
                    type="error"
                    :bordered="false"
                    class="media-alert dep-alert"
                  >
                    {{ activeInstall.error || '安装失败，请查看上方日志后重试' }}
                  </NAlert>
                </template>
              </template>
            </div>
          </template>
        </NForm>

        <NAlert
          v-if="testResult"
          :type="testResult.ok ? 'success' : 'error'"
          :bordered="false"
          class="media-alert media-test-result"
        >
          {{ testResult.message }}
        </NAlert>
      </div>
    </NSpin>

    <template #footer>
      <div class="media-footer">
        <div class="media-footer-actions">
          <NButton size="small" :loading="testing" :disabled="depInstalling" @click="test">测试连接</NButton>
          <NButton size="small" type="primary" :loading="saving" @click="save">保存</NButton>
        </div>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.media-settings-body {
  max-height: 68vh;
  overflow: auto;
  padding-right: 4px;
}
.media-settings-body :deep(.n-form-item) {
  margin-bottom: 16px;
}
.media-field {
  width: 100%;
}
.media-field .media-hint {
  margin-top: 4px;
}
.media-radio-group {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
}
.media-alert {
  margin-bottom: 14px;
}
.media-hint {
  font-size: 12px;
  color: var(--text3, #8a8f98);
  line-height: 1.5;
}
.media-clear-secret {
  margin-bottom: 12px;
}
.media-test-result {
  margin-top: 14px;
  margin-bottom: 0;
}
.dep-box {
  margin-top: 4px;
  padding-top: 12px;
  border-top: 1px dashed var(--border, #e5e7eb);
}
.dep-alert {
  margin-bottom: 10px;
}
.dep-actions {
  display: flex;
  justify-content: flex-start;
  margin-bottom: 10px;
}
.dep-log {
  min-height: 120px;
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
  margin-top: 8px;
}
.run-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  margin-top: 4px;
  border: 1px solid #b7e4cd;
  background: #e9f7ef;
  border-radius: 8px;
}
.run-spinner {
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  border: 2px solid #18a058;
  border-right-color: transparent;
  border-radius: 50%;
  animation: run-spin 0.8s linear infinite;
}
@keyframes run-spin {
  to {
    transform: rotate(360deg);
  }
}
.run-banner-title {
  font-size: 13px;
  font-weight: 600;
  color: #0c7a43;
}
.run-banner-sub {
  font-size: 12px;
  color: var(--text2, #6b7280);
  margin-top: 2px;
}
.media-footer {
  display: flex;
  justify-content: flex-end;
}
.media-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
</style>
