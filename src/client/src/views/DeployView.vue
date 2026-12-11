<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import { useBuildArtifacts } from '../composables/useBuildArtifacts'
import type { DeployPlatform, DeployPreviewResponse } from '../../../shared/types'

const { message, dialog } = createDiscreteApi(['message', 'dialog'])

// 构建产物状态（FTP 上传依赖 zip，需要知道上次构建是否成功）
const { status, zipping, downloadZip } = useBuildArtifacts()
const zipPath = ref('')

async function zip(): Promise<void> {
  try {
    const res = await downloadZip()
    zipPath.value = res.zipPath
    message.success(`已下载 ${res.name}`)
  } catch (e) {
    message.error((e as Error).message)
  }
}

// ---------- 部署配置生成 ----------

const platforms: Array<{ key: DeployPlatform; title: string; desc: string }> = [
  { key: 'github-pages', title: 'GitHub Pages', desc: '生成 GitHub Actions workflow' },
  { key: 'vercel', title: 'Vercel', desc: '生成 vercel.json' },
  { key: 'netlify', title: 'Netlify', desc: '生成 netlify.toml' }
]

const platform = ref<DeployPlatform>('github-pages')
const preview = ref<DeployPreviewResponse | null>(null)
const previewing = ref(false)
const applying = ref(false)

/** 预览请求序号：快速切换平台时只认最后一次响应，避免 A 的内容覆盖 B */
let previewSeq = 0

async function selectPlatform(key: DeployPlatform): Promise<void> {
  if (platform.value === key && preview.value) return
  platform.value = key
  preview.value = null
  await loadPreview()
}

async function loadPreview(): Promise<void> {
  const seq = ++previewSeq
  previewing.value = true
  try {
    const res = await api.deployPreview(platform.value)
    if (seq === previewSeq) preview.value = res
  } catch (e) {
    if (seq === previewSeq) message.error((e as Error).message)
  } finally {
    if (seq === previewSeq) previewing.value = false
  }
}

async function confirmDeploy(): Promise<void> {
  dialog.warning({
    title: '确认应用',
    content: '确认写入部署配置文件？同名文件会被覆盖，写入前自动备份。',
    positiveText: '确认写入',
    negativeText: '取消',
    onPositiveClick: async () => {
      applying.value = true
      try {
        const res = await api.deployApply(platform.value)
        message.success(`已生成部署配置: ${res.written.join('、')}`)
      } catch (e) {
        message.error((e as Error).message)
      } finally {
        applying.value = false
      }
    }
  })
}

async function copyContent(): Promise<void> {
  if (!preview.value) return
  try {
    await navigator.clipboard.writeText(preview.value.files.map((f) => `# ${f.path}\n${f.content}`).join('\n\n'))
    message.success('已复制配置内容')
  } catch {
    message.warning('复制失败，请手动选择文本复制')
  }
}

const ok = computed(() => status.value?.lastResult === true)

// 与 App.vue / 原型 sprite 同源的火箭图标 path
const rocketIcon =
  '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/>'

onMounted(() => {
  void loadPreview()
})
</script>

<template>
  <div>
    <!-- 平台选择 -->
    <div class="grid g3">
      <button
        v-for="p in platforms"
        :key="p.key"
        type="button"
        class="card platform-card"
        :class="{ 'entry-selected': platform === p.key }"
        @click="selectPlatform(p.key)"
      >
        <span class="row">
          <span class="entry-icon">
            <svg class="icon" viewBox="0 0 24 24" v-html="rocketIcon" />
          </span>
          <span>
            <span class="entry-title">{{ p.title }}</span>
            <span class="entry-desc">{{ p.desc }}</span>
          </span>
        </span>
        <span class="mt12">
          <span class="tag" :class="platform === p.key ? 'green' : 'gray'">
            {{ platform === p.key ? '已选择' : '点击选择' }}
          </span>
        </span>
      </button>
    </div>

    <!-- 配置预览 -->
    <div class="card mt16">
      <div class="card-title">
        配置预览
        <span class="card-sub mono">{{ preview ? preview.files.map((f) => f.path).join(' · ') : '' }}</span>
      </div>
      <template v-if="preview">
        <div
          v-for="(warning, i) in preview.warnings ?? []"
          :key="i"
          class="hint"
          style="color: var(--warning); margin-bottom: 12px"
        >
          ⚠ {{ warning }}
        </div>
        <div v-for="f in preview.files" :key="f.path" style="margin-bottom: 14px">
          <div class="small muted mono" style="margin-bottom: 6px">{{ f.path }}</div>
          <pre class="code" style="max-height: 300px">{{ f.content }}</pre>
        </div>
      </template>
      <div v-else class="hint">{{ previewing ? '正在生成预览…' : '选择平台后自动生成配置预览' }}</div>
      <div class="row mt16">
        <NButton size="small" type="primary" :disabled="!preview" :loading="applying" @click="confirmDeploy">
          确认应用
        </NButton>
        <NButton size="small" :disabled="!preview" @click="copyContent">复制内容</NButton>
        <NButton size="small" :loading="previewing" @click="loadPreview">重新生成预览</NButton>
        <span class="small muted">写入前自动备份；不会自动推送代码</span>
      </div>
    </div>

    <!-- FTP 部署指引 -->
    <div class="card">
      <div class="card-title">FTP 部署指引 <span class="card-sub">自有服务器</span></div>
      <div class="row row-wrap" style="margin-bottom: 10px">
        <NButton size="small" type="primary" secondary :disabled="!ok" :loading="zipping" @click="zip">
          下载产物 zip 包
        </NButton>
        <span v-if="zipPath" class="ftp-zip-path">{{ zipPath }}</span>
      </div>
      <ol class="ftp-steps">
        <li>点击「下载产物 zip 包」，会打包 docs/.vitepress/dist 并直接下载；服务端同时留一份（上面绿色路径）。</li>
        <li>用 FTP 工具把这个 zip 上传到服务器，解压并覆盖到站点根目录。</li>
      </ol>
      <div class="hint">
        若站点部署在子路径，请先在「站点配置 → 部署路径 base」设置正确。
      </div>
    </div>
  </div>
</template>

<style scoped>
.entry-selected {
  border-color: var(--primary);
  background: var(--primary-soft2);
}
.ftp-steps {
  margin: 0;
  padding-left: 20px;
  font-size: 13px;
  line-height: 2;
  color: var(--text2);
}
.ftp-zip-path {
  font-size: 12px;
  color: var(--success);
  word-break: break-all;
}
</style>
