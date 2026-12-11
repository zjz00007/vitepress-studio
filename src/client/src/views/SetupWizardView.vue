<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  NAlert,
  NButton,
  NInput,
  NRadio,
  NRadioGroup,
  NSwitch,
  createDiscreteApi
} from 'naive-ui'
import { api } from '../api'
import { loadAll, useStudio } from '../store'
import type {
  PackageManagerInfo,
  SetupEnvResponse,
  SetupOptions,
  SetupSeedResult,
  SetupStatusResponse
} from '../../../shared/types'

const studio = useStudio()
const { message } = createDiscreteApi(['message'])

type Step = 'env' | 'form' | 'confirm' | 'run' | 'done'
const STEPS: readonly Step[] = ['env', 'form', 'confirm', 'run', 'done']
const STEP_LABELS: Record<Step, string> = {
  env: '环境检查',
  form: '项目信息',
  confirm: '确认命令',
  run: '执行搭建',
  done: '完成'
}
const step = ref<Step>('env')
const currentStepIndex = computed(() => STEPS.indexOf(step.value))
const env = ref<SetupEnvResponse | null>(null)
const envLoading = ref(true)

const form = ref({
  packageManager: 'npm' as SetupOptions['packageManager'],
  siteDir: 'docs',
  title: 'My Awesome Project',
  description: 'A VitePress Site',
  theme: 'default' as SetupOptions['theme'],
  useTs: true,
  injectScripts: true
})

const availableManagers = computed<PackageManagerInfo[]>(
  () => (env.value?.managers ?? []).filter((m) => m.version)
)

// ---------- 步骤 1：环境自检 ----------
async function checkEnv(): Promise<void> {
  envLoading.value = true
  try {
    env.value = await api.setupEnv()
    if (availableManagers.value.length && !availableManagers.value.some((m) => m.name === form.value.packageManager)) {
      form.value.packageManager = availableManagers.value[0].name
    }
  } catch (e) {
    message.error(`环境检测失败: ${(e as Error).message}`)
  } finally {
    envLoading.value = false
  }
}

// ---------- 步骤 3：命令确认 ----------
const plannedCommands = computed(() => {
  const pm = form.value.packageManager
  const cmds: string[] = []
  if (!env.value?.hasPackageJson) cmds.push(`${pm} init -y`)
  if (!env.value?.hasVitePress) cmds.push(`${pm} add -D vitepress`)
  const dir = form.value.siteDir.trim().replace(/^\.?\/+/, '').replace(/\/+$/, '') || '.'
  cmds.push(`npx vitepress init${dir !== '.' ? ' ' + dir : ''}`)
  return cmds
})

function validateForm(): boolean {
  if (!form.value.title.trim()) {
    message.warning('请填写站点标题')
    return false
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(form.value.siteDir.trim())) {
    message.warning('站点目录只能使用字母、数字、点、斜杠和连字符（相对当前目录）')
    return false
  }
  return true
}

// ---------- 步骤 4：执行与日志 ----------
const status = ref<SetupStatusResponse | null>(null)
const running = computed(() => status.value?.running ?? false)
const logbox = ref<HTMLElement | null>(null)
let pollTimer: ReturnType<typeof setInterval> | null = null

// 执行中计时：安装依赖阶段 npm 常常几十秒不吐日志，静止的日志框会让人误以为「装完了/卡死了」
// 而关掉页面。用一个每秒递增的前端计时器 + 运行态横幅，明确告诉用户「还在跑、别关页面」。
const elapsedSec = ref(0)
let tickTimer: ReturnType<typeof setInterval> | null = null
const elapsedText = computed(() => {
  const s = elapsedSec.value
  const m = Math.floor(s / 60)
  return m > 0 ? `${m} 分 ${String(s % 60).padStart(2, '0')} 秒` : `${s} 秒`
})
/** 从服务端 startedAt 起算，刷新页面恢复「执行中」时不至于把计时清零 */
function startTick(startedAt?: string | null): void {
  stopTick()
  const parsed = startedAt ? Date.parse(startedAt) : NaN
  const origin = Number.isNaN(parsed) ? Date.now() : parsed
  const tick = (): void => {
    elapsedSec.value = Math.max(0, Math.floor((Date.now() - origin) / 1000))
  }
  tick()
  tickTimer = setInterval(tick, 1000)
}
function stopTick(): void {
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }
}

const phaseLabel: Record<string, string> = {
  'init-pkg': '初始化 package.json',
  installing: '安装 vitepress（官方命令）',
  scaffolding: '运行官方脚手架 vitepress init',
  done: '搭建完成',
  failed: '搭建失败',
  idle: '准备中'
}

function stopPoll(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

/** 轮询服务端状态；startSetup 与「刷新页面后恢复执行中」共用 */
function startPolling(): void {
  stopPoll()
  pollTimer = setInterval(async () => {
    try {
      status.value = await api.setupStatus()
      await scrollLogs()
      if (!status.value.running) {
        stopPoll()
        stopTick()
        if (status.value.result) await finish()
      }
    } catch { /* 轮询瞬时失败忽略 */ }
  }, 2000)
}

async function startSetup(): Promise<void> {
  step.value = 'run'
  startTick()
  try {
    status.value = await api.setupStart({ ...form.value, siteDir: form.value.siteDir.trim() } as SetupOptions)
    startPolling()
  } catch (e) {
    stopTick()
    message.error((e as Error).message)
    step.value = 'confirm'
  }
}

async function scrollLogs(): Promise<void> {
  await new Promise((r) => setTimeout(r, 50))
  if (logbox.value) logbox.value.scrollTop = logbox.value.scrollHeight
}

// ---------- 步骤 5：完成 / 重新检测 ----------
const recheckOk = ref<boolean | null>(null)
const seeded = ref<SetupSeedResult | null>(null)

async function finish(): Promise<void> {
  step.value = 'done'
  await recheck()
}

async function recheck(): Promise<void> {
  try {
    const res = await api.setupRecheck()
    recheckOk.value = res.ok
    seeded.value = res.seeded ?? null
    if (res.ok) {
      if (res.seeded?.changed) {
        message.success(`配置已自动接管（${res.seeded.keys.join('、')}），可直接可视化修改`)
      } else if (res.seeded?.reason) {
        message.warning(`配置自动接管未完成：${res.seeded.reason}；仍可在项目概览手动接管`)
      } else {
        message.success('项目已识别，正在进入后台…')
      }
      await loadAll()
    }
  } catch (e) {
    recheckOk.value = false
    message.error((e as Error).message)
  }
}

onMounted(async () => {
  void checkEnv()
  // 刷新页面时服务端可能仍在搭建（或已完成）：按真实状态恢复步骤，避免用户重复点「开始执行」
  try {
    const st = await api.setupStatus()
    if (st.running) {
      status.value = st
      step.value = 'run'
      startTick(st.startedAt)
      startPolling()
    } else if (st.phase === 'done' && st.result) {
      status.value = st
      await finish()
    } else if (st.phase === 'failed') {
      status.value = st
      step.value = 'run'
    }
  } catch { /* 没有历史状态时按环境检查开始 */ }
})

onBeforeUnmount(() => {
  stopPoll()
  stopTick()
})
</script>

<template>
  <div class="wizard-wrap">
    <div class="wizard">
      <div class="wizard-brand">
        <div class="wizard-logo">V</div>
        <div>
          <div class="wizard-title">VitePress Studio 初始化向导</div>
          <div class="wizard-sub">未检测到 VitePress 项目，将用官方命令创建</div>
        </div>
      </div>

      <!-- 步骤条 -->
      <div class="wizard-steps">
        <template v-for="(s, i) in STEPS" :key="s">
          <div v-if="i > 0" class="wizard-step-line" :class="{ on: currentStepIndex >= i }" />
          <div class="wizard-step" :class="{ on: currentStepIndex >= i, cur: step === s }">
            {{ i + 1 }} {{ STEP_LABELS[s] }}
          </div>
        </template>
      </div>

      <!-- ① 环境自检 -->
      <div v-if="step === 'env'" class="card">
        <div class="card-title">环境检查 <span class="card-sub">Node.js 与包管理器</span></div>
        <div v-if="envLoading" class="small muted">正在检测…</div>
        <template v-else-if="env">
          <table class="kv">
            <tbody>
              <tr>
                <td>Node.js</td>
                <td>{{ env.nodeVersion }} <span class="tag" :class="env.nodeOk ? 'green' : 'red'">{{ env.nodeOk ? '满足（≥20）' : '需要 ≥ 20' }}</span></td>
              </tr>
              <tr v-for="m in env.managers" :key="m.name">
                <td>{{ m.name }}</td>
                <td>
                  <template v-if="m.version">{{ m.version }} <span class="tag green">可用</span></template>
                  <template v-else><span class="tag gray">未安装</span></template>
                </td>
              </tr>
            </tbody>
          </table>
          <NAlert v-if="!env.nodeOk" type="error" title="Node.js 版本过低" style="margin-top: 12px">
            VitePress 需要 Node.js 20 及以上，请先到 <b>nodejs.org</b> 升级，然后刷新本页。
          </NAlert>
          <NAlert v-else-if="!availableManagers.length" type="error" title="未找到可用的包管理器" style="margin-top: 12px">
            需要 npm / pnpm / yarn / bun 至少其一（随 Node.js 自带的 npm 即可），安装后刷新本页。
          </NAlert>
          <div class="row" style="justify-content: flex-end; margin-top: 16px">
            <NButton size="small" @click="checkEnv">重新检测</NButton>
            <NButton type="primary" :disabled="!env.nodeOk || !availableManagers.length" @click="step = 'form'">下一步</NButton>
          </div>
        </template>
      </div>

      <!-- ② 项目信息表单 -->
      <div v-else-if="step === 'form'" class="card">
        <div class="card-title">项目信息 <span class="card-sub">这些值会写入官方脚手架</span></div>
        <div class="form-item">
          <label>包管理器</label>
          <div class="radio-row">
            <NRadioGroup v-model:value="form.packageManager">
              <NRadio v-for="m in availableManagers" :key="m.name" :value="m.name" :label="`${m.name} (${m.version})`" />
            </NRadioGroup>
          </div>
        </div>
        <div class="form-item">
          <label>站点目录（相对当前目录）</label>
          <NInput v-model:value="form.siteDir" placeholder="docs" />
          <div class="small muted">推荐 docs；填 . 表示直接在当前目录创建</div>
        </div>
        <div class="form-item">
          <label>站点标题</label>
          <NInput v-model:value="form.title" placeholder="My Awesome Project" />
        </div>
        <div class="form-item">
          <label>站点描述</label>
          <NInput v-model:value="form.description" placeholder="A VitePress Site" />
        </div>
        <div class="form-item">
          <label>主题</label>
          <NRadioGroup v-model:value="form.theme">
            <div class="theme-opts">
              <NRadio value="default" label="默认主题（开箱即用）" />
              <NRadio value="default-custom" label="默认主题 + 自定义样式" />
              <NRadio value="custom" label="完全自定义主题" />
            </div>
          </NRadioGroup>
        </div>
        <div class="form-item">
          <label>TypeScript 配置文件</label>
          <NSwitch v-model:value="form.useTs" />
        </div>
        <div class="form-item">
          <label>写入 npm scripts（docs:dev 等）</label>
          <NSwitch v-model:value="form.injectScripts" />
        </div>
        <div class="row" style="justify-content: flex-end; margin-top: 16px">
          <NButton size="small" @click="step = 'env'">上一步</NButton>
          <NButton type="primary" @click="validateForm() && (step = 'confirm')">下一步</NButton>
        </div>
      </div>

      <!-- ③ 命令确认 -->
      <div v-else-if="step === 'confirm'" class="card">
        <div class="card-title">确认执行 <span class="card-sub">全部为 VitePress 官方命令</span></div>
        <NAlert type="info" title="向导将依次执行以下命令" style="margin-bottom: 12px">
          <div v-for="c in plannedCommands" :key="c" class="mono cmd">{{ c }}</div>
        </NAlert>
        <div class="small muted">安装依赖可能需要几十秒到几分钟。</div>
        <div class="row" style="justify-content: flex-end; margin-top: 16px">
          <NButton size="small" @click="step = 'form'">上一步</NButton>
          <NButton type="primary" @click="startSetup">开始执行</NButton>
        </div>
      </div>

      <!-- ④ 执行日志 -->
      <div v-else-if="step === 'run'" class="card">
        <div class="card-title">
          正在搭建
          <span class="card-sub">{{ phaseLabel[status?.phase ?? 'idle'] }}<template v-if="status?.fallbackUsed">（官方 init 未自动应答，已按官方模板完成）</template></span>
        </div>
        <div v-if="running" class="run-banner">
          <span class="run-spinner" aria-hidden="true"></span>
          <div class="run-banner-text">
            <div class="run-banner-title">正在执行「{{ phaseLabel[status?.phase ?? 'idle'] }}」，已耗时 {{ elapsedText }}</div>
            <div class="run-banner-sub">安装可能需要几分钟，<b>请勿关闭或刷新本页面</b>。</div>
          </div>
        </div>
        <div ref="logbox" class="logbox wizard-log">{{ (status?.logs ?? []).join('\n') || '等待输出…' }}</div>
        <div class="row" style="justify-content: flex-end; margin-top: 16px">
          <NButton v-if="status && !running && status.result === false" size="small" @click="step = 'confirm'">返回重试</NButton>
          <NButton v-if="status && !running && status.result === true" type="primary" @click="finish">继续</NButton>
        </div>
      </div>

      <!-- ⑤ 完成 -->
      <div v-else class="card">
        <div class="card-title">完成</div>
        <template v-if="recheckOk">
          <NAlert v-if="seeded?.changed" type="success" title="项目已就绪，配置已自动接管" style="margin-bottom: 12px">
            已将 {{ seeded.keys.join('、') }} 交给 Studio 管理，进入后台即可直接修改配置。写入前已自动备份。
          </NAlert>
          <NAlert v-else type="success" title="项目已就绪" style="margin-bottom: 12px">
            正在进入管理后台…（如未自动跳转请刷新页面）
          </NAlert>
        </template>
        <template v-else-if="recheckOk === false">
          <NAlert type="warning" title="仍未检测到 VitePress 项目" style="margin-bottom: 12px">
            请确认脚手架执行成功（上方日志），或手动运行 <b class="mono">npx vitepress init</b> 完成后点「重新检测」。
          </NAlert>
          <div class="row" style="justify-content: flex-end">
            <NButton type="primary" @click="recheck">重新检测</NButton>
          </div>
        </template>
        <div v-else class="small muted">正在检测项目…</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.wizard-wrap {
  min-height: 100vh;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 48px 16px;
  background: var(--bg, #f5f6f8);
}
.wizard {
  width: 720px;
  max-width: 100%;
}
.wizard-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 20px;
}
.wizard-logo {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: #18a058;
  color: #fff;
  font-weight: 700;
  font-size: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.wizard-title {
  font-size: 17px;
  font-weight: 600;
}
.wizard-sub {
  font-size: 12px;
  color: var(--text3, #9ca3af);
}
.wizard-steps {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
.wizard-step {
  font-size: 12px;
  color: var(--text3, #9ca3af);
  padding: 4px 10px;
  border-radius: 999px;
  background: #fff;
  border: 1px solid var(--border, #e5e7eb);
}
.wizard-step.on {
  color: #0c7a43;
  border-color: #b7e4cd;
  background: #e9f7ef;
}
.wizard-step.cur {
  font-weight: 600;
}
.wizard-step-line {
  width: 18px;
  height: 1px;
  background: var(--border, #e5e7eb);
}
.wizard-step-line.on {
  background: #18a058;
}
.cmd {
  font-size: 12.5px;
  padding: 3px 0;
}
.radio-row {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.theme-opts {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.wizard-log {
  min-height: 260px;
  max-height: 420px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
.run-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  margin-bottom: 12px;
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
</style>
