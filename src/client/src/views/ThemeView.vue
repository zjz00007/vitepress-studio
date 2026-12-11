<script setup lang="ts">
/**
 * 主题管理：内置预设皮肤（官方默认主题之上的外观定制层）。
 * 3 个 Tab：
 * - 主题外观：预设 + 品牌配色 + 实时预览（颜色集中在一处设置）
 * - 自定义 CSS：等价于 VitePress 的 theme/custom.css，覆盖官方样式
 * - 首页配置：VitePress 官方首页（hero / features，写 index.md，自带保存）
 *
 * 非 VitePress 原生的布局内容（首页区块 / 价格方案 / 富页脚 / 自定义广告位）与构建增强
 * （llms / seo / sitemap）已移到「功能扩展」页；官方 Carbon Ads 属于原生
 * themeConfig，在「站点配置 → 官方广告」。
 *
 * 两级能力门控（见 ARCHITECTURE 4.8）：
 * - themeState=custom（项目已有自定义主题）→ 配色仅托管态或融合态可用；
 * - themeState=free/studio → 全部可用（Studio 生成主题文件，退出托管不删）。
 * 除「首页配置」（index.md）外，改动写 studio.config.theme，走 ConfigSaveBar 的 diff 保存流。
 */
import { computed, defineAsyncComponent, ref } from 'vue'
import { NButton, NColorPicker, NTag, createDiscreteApi } from 'naive-ui'
import HomeConfigView from './HomeConfigView.vue'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'

// 编辑器依赖 CodeMirror（体积较大）：只在打开「自定义 CSS」Tab 时按需加载
const SourceEditor = defineAsyncComponent(() => import('../components/SourceEditor.vue'))
import { ensureTheme, markDirty, refreshProject, useStudio } from '../store'
import { api } from '../api'
import { OFFICIAL_BRAND, THEME_PRESETS, resolvedBrand } from '../../../shared/themePresets'
import { deriveBrandScale, normalizeHex } from '../../../shared/colorScale'
import type { ThemePresetId } from '../../../shared/types'

const { message, dialog } = createDiscreteApi(['message', 'dialog'])
const studio = useStudio()

type Tab = 'appearance' | 'css' | 'home'
const activeTab = ref<Tab>('appearance')
const previewModes = ['light', 'dark'] as const

const theme = computed(() => studio.config.theme ?? {})
const themeState = computed(() => studio.project?.themeState ?? 'free')
const isCustom = computed(() => themeState.value === 'custom')
/** 融合模式可用：存在可被更高优先级入口遮蔽的用户主题入口 */
const composeAvailable = computed(() => studio.project?.themeComposeAvailable === true)
/** 融合模式已启用（配置项；保存后由服务端生成扩展入口） */
const composeEnabled = computed(() => isCustom.value && theme.value.compose === true)
/** 高级能力：无自定义主题，或已启用融合模式（保留用户组件/样式，只换 Layout） */
const canAdvanced = computed(() => !isCustom.value || (composeEnabled.value && composeAvailable.value))
const managedOk = computed(() => studio.attachMode === 'managed')
/** custom 态配色依赖托管 head 注入；free/studio/融合态走生成文件，任何模式都可用 */
const canPalette = computed(() => canAdvanced.value || managedOk.value)
/** 自定义 CSS 与配色同一套载体（生成入口 / 融合入口 / custom 态托管注入） */
const canCustomCss = computed(() => canAdvanced.value || managedOk.value)
const customCss = computed(() => theme.value.customCss ?? '')
function setCustomCss(v: string): void {
  const t = ensureTheme()
  if (v) t.customCss = v
  else delete t.customCss
  markDirty()
}

const STATE_META: Record<string, { label: string; type: 'success' | 'warning' | 'info'; desc: string }> = {
  free: { label: '可生成主题文件', type: 'success', desc: 'Studio 将按需生成主题文件（退出托管不删除）' },
  studio: { label: 'Studio 主题已生效', type: 'success', desc: '主题由 Studio 生成，修改后自动同步' },
  custom: { label: '检测到自定义主题', type: 'warning', desc: '已有自定义主题，默认仅配色可用；启用融合模式可使用「功能扩展」中的首页区块、价格方案、页脚与广告位' }
}

// ---------- 融合模式（custom 态：保留用户主题能力，仅替换 Layout） ----------
function setCompose(on: boolean): void {
  const t = ensureTheme()
  t.compose = on
  markDirty()
}

function toggleCompose(): void {
  if (composeEnabled.value) {
    setCompose(false)
    message.info('融合模式已关闭，点底部「保存」恢复原主题布局')
    return
  }
  dialog.warning({
    title: '启用融合模式？',
    content:
      'Studio 会生成优先级更高的主题入口，并 extends 你的现有主题：enhanceApp / setup / 自定义 CSS / 全局组件都会保留。' +
      '但会用 Studio 布局替换自定义 Layout，Layout 中额外渲染的内容（如自定义页脚）将不再出现，请改用「功能扩展」中的富页脚。' +
      '保存后生效，可随时关闭恢复原样。',
    positiveText: '启用融合模式',
    negativeText: '取消',
    onPositiveClick: () => {
      setCompose(true)
      message.success('融合模式已启用，点底部「保存」生效')
    }
  })
}

// ---------- 配色：预设 + 自定义 ----------
/** 当前生效色：手动 brand > 预设 brand > 官方默认绿（仅用于预览展示） */
const activeBrand = computed(() => resolvedBrand(theme.value))
const activePresetId = computed<ThemePresetId>(() => theme.value.preset ?? 'default')

function applyPreset(id: ThemePresetId): void {
  const p = THEME_PRESETS.find((x) => x.id === id)
  if (!p) return
  const t = ensureTheme()
  t.preset = id
  if (p.brand) t.brand = { ...p.brand }
  else delete t.brand
  markDirty()
  message.success(`已套用「${p.name}」，点底部「保存」生效`)
}

function brandLight(): string {
  return theme.value.brand?.light || activeBrand.value.light
}
function brandDark(): string {
  return theme.value.brand?.dark || activeBrand.value.dark
}
function setBrand(key: 'light' | 'dark', v: string): void {
  const t = ensureTheme()
  if (!t.brand) t.brand = { light: brandLight(), dark: brandDark() }
  t.brand[key] = v
  markDirty()
}
function followPreset(): void {
  const t = ensureTheme()
  delete t.brand
  markDirty()
}

/** 色阶预览：与服务端 buildPaletteCss 同源，随预设/手改实时变化 */
const scalePreview = computed(() =>
  deriveBrandScale({ light: normalizeHex(brandLight()) ?? '', dark: normalizeHex(brandDark()) ?? '' })
)
function chipStyle(v: string, mode: 'light' | 'dark'): Record<string, string> {
  const soft = String(v).startsWith('rgba')
  return {
    background: soft ? (mode === 'dark' ? '#1e1e1e' : '#fff') : v,
    color: soft ? scalePreview.value[mode]['--vp-c-brand-1'] : '#fff'
  }
}
function previewStyle(mode: 'light' | 'dark'): Record<string, string> {
  const s = scalePreview.value[mode]
  return {
    '--demo-brand': s['--vp-c-brand-1'],
    '--demo-brand-3': s['--vp-c-brand-3'],
    '--demo-soft': s['--vp-c-brand-soft'],
    '--demo-bg': mode === 'light' ? '#fff' : '#1e1e1e',
    '--demo-text': mode === 'light' ? '#213547' : '#e6e6e6',
    '--demo-muted': mode === 'light' ? '#6b7280' : '#9ca3af',
    '--demo-line': mode === 'light' ? '#e5e7eb' : '#333'
  }
}

// ---------- 孤儿清理 ----------
function cleanup(): void {
  dialog.warning({
    title: '清理主题文件？',
    content: '将删除 Studio 生成但已不在登记清单中的主题文件（带 Studio 标记，用户自有文件不受影响）。删除前自动备份。',
    positiveText: '清理',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        const res = await api.themeCleanup()
        await refreshProject()
        if (res.removed.length) message.success(`已清理 ${res.removed.length} 个主题文件`)
        else message.info('没有需要清理的孤儿文件')
      } catch (e) {
        message.error((e as Error).message)
      }
    }
  })
}
</script>

<template>
  <div>
    <div class="page-tabs">
      <button type="button" class="tab" :class="{ active: activeTab === 'appearance' }" @click="activeTab = 'appearance'">主题外观</button>
      <button type="button" class="tab" :class="{ active: activeTab === 'home' }" @click="activeTab = 'home'">首页配置</button>
      <button type="button" class="tab" :class="{ active: activeTab === 'css' }" @click="activeTab = 'css'">自定义 CSS</button>
    </div>

    <!-- ============ 主题外观：预设 + 配色 + 实时预览 ============ -->
    <div v-show="activeTab === 'appearance'">
      <div class="card status-card">
        <div class="status-line">
          <NTag size="small" :type="STATE_META[themeState].type">{{ STATE_META[themeState].label }}</NTag>
          <span class="status-desc">{{ STATE_META[themeState].desc }}</span>
        </div>
        <div class="hint mt8">
          全局组件可在 <code>.vitepress/theme-user.ts</code> 中注册。
        </div>
        <details v-if="(studio.project?.studioThemeFiles ?? []).length" class="status-files">
          <summary>Studio 已生成的主题文件（{{ studio.project?.studioThemeFiles?.length }}）</summary>
          <code v-for="f in studio.project?.studioThemeFiles" :key="f">{{ f }}</code>
        </details>
        <div v-if="isCustom" class="compose-panel">
          <div class="compose-head">
            <div class="compose-text">
              <div class="compose-title">
                融合模式
                <NTag v-if="composeEnabled" size="tiny" type="success">已启用</NTag>
              </div>
              <div class="hint">
                保留现有 enhanceApp / setup / 自定义 CSS / 全局组件，仅替换布局，以启用首页区块、价格方案、页脚与广告位。
              </div>
            </div>
            <NButton
              size="small"
              :type="composeEnabled ? 'default' : 'primary'"
              :disabled="!composeAvailable && !composeEnabled"
              @click="toggleCompose"
            >
              {{ composeEnabled ? '关闭融合模式' : '启用融合模式' }}
            </NButton>
          </div>
          <div v-if="!composeAvailable" class="hint compose-warn">
            当前主题入口占用了最高优先级扩展名，无法生成融合入口。请先将入口改为 index.ts / index.mts。
          </div>
          <div v-else-if="composeEnabled" class="hint">
            保存后生效：组件与样式仍来自你的主题，Studio 负责布局。
          </div>
        </div>
        <div v-if="isCustom" class="row mt8">
          <NButton size="small" @click="cleanup">清理遗留主题文件</NButton>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          配色方案
        </div>
        <div class="preset-grid">
          <button
            v-for="p in THEME_PRESETS"
            :key="p.id"
            type="button"
            class="preset-card"
            :class="{ active: activePresetId === p.id }"
            @click="applyPreset(p.id)"
          >
            <div class="preset-visual">
              <span class="preset-stripe" :style="{ background: p.brand ? p.brand.light : OFFICIAL_BRAND.light }" />
              <span class="preset-stripe" :style="{ background: p.brand ? p.brand.dark : OFFICIAL_BRAND.dark }" />
              <span class="preset-mock">
                <i class="mock-nav" />
                <i class="mock-title" />
                <i class="mock-text" />
                <i class="mock-btn" :style="{ background: p.brand ? p.brand.light : OFFICIAL_BRAND.light }" />
              </span>
            </div>
            <div class="preset-meta">
              <span class="preset-name">{{ p.name }}</span>
              <span v-if="activePresetId === p.id" class="preset-current">当前</span>
              <span class="preset-desc">{{ p.desc }}</span>
            </div>
          </button>
        </div>
      </div>

      <div class="appearance-cols">
        <div class="card">
          <div class="card-title">
            自定义品牌色
          </div>
          <div v-if="!canPalette" class="notice">
            项目已有自定义主题，配色需托管模式或融合模式才能生效。
          </div>
          <div class="color-fields">
            <div class="color-field">
              <span class="field-label">浅色模式</span>
              <NColorPicker :value="brandLight()" :show-alpha="false" :modes="['hex']" :disabled="!canPalette" placeholder="如 #0284c7" @update:value="(v: string) => setBrand('light', v)" />
              <code class="color-hex">{{ brandLight() }}</code>
            </div>
            <div class="color-field">
              <span class="field-label">深色模式</span>
              <NColorPicker :value="brandDark()" :show-alpha="false" :modes="['hex']" :disabled="!canPalette" placeholder="如 #38bdf8" @update:value="(v: string) => setBrand('dark', v)" />
              <code class="color-hex">{{ brandDark() }}</code>
            </div>
          </div>
          <div class="scale-preview">
            <div v-for="mode in previewModes" :key="mode" class="scale-row">
              <span class="scale-mode">{{ mode === 'light' ? '浅色模式' : '深色模式' }}</span>
              <span
                v-for="(v, k) in scalePreview[mode]"
                :key="k"
                class="scale-chip"
                :style="chipStyle(String(v), mode)"
                :title="`${k}: ${v}`"
              >
                <i class="chip-label">{{ String(k).replace('--vp-c-brand-', '') }}</i>
              </span>
            </div>
          </div>
          <div class="row">
            <NButton size="small" :disabled="!canPalette" @click="followPreset">跟随预设</NButton>
            <span class="hint">官方默认 + 跟随预设 = 不改色</span>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            实时预览
          </div>
          <div class="preview-panes">
            <div v-for="mode in previewModes" :key="mode" class="preview-pane" :class="{ 'is-dark': mode === 'dark' }" :style="previewStyle(mode)">
              <div class="preview-top">
                <span class="preview-dots"><i /><i /><i /></span>
                <span class="preview-mode">{{ mode === 'light' ? '浅色' : '深色' }}</span>
              </div>
              <div class="preview-nav">
                <span>文档</span><span>指南</span><span>关于</span>
                <span class="preview-nav-btn">开始使用</span>
              </div>
              <div class="preview-hero">
                <div class="preview-title">让文档写作更简单</div>
                <div class="preview-text">专注实践，沉淀可复用的知识与经验</div>
                <span class="preview-cta">立即开始</span>
                <span class="preview-link">了解更多 →</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 自定义 CSS：等价于 VitePress theme/custom.css ============ -->
    <div v-show="activeTab === 'css'">
      <div class="card">
        <div class="card-title">
          自定义 CSS
          <span class="card-sub">等价于官方文档里的 <code>.vitepress/theme/custom.css</code></span>
        </div>
        <div class="hint css-intro">
          <p>用来重置或微调官方默认主题：改 CSS 变量、隐藏不需要的元素、调整排版等。写入 <code>studio.config.json</code> 的 <code>theme.customCss</code>，会走底部的变更预览后落盘。</p>
          <p>
            <span v-if="canAdvanced">生成态 / 融合模式下写入 <code>.vitepress/theme/studio/custom.css</code>，由主题入口最后 import，托管与注入模式都生效。</span>
            <span v-else-if="managedOk">当前是自定义主题且未启用融合模式：CSS 经托管运行时注入 <code>&lt;head&gt;</code>，退出托管后不再生效。</span>
            <span v-else>当前是自定义主题且未启用融合模式：未接入托管时 CSS 无法自动生效，请启用融合模式或托管模式，或手动在你的主题入口里引入。</span>
          </p>
        </div>
        <div v-if="!canCustomCss" class="notice">
          自定义 CSS 当前不可用：项目已有自定义主题（.vitepress/theme/），需要启用托管模式或融合模式才能注入。
        </div>
        <div class="css-editor-host">
          <SourceEditor v-if="activeTab === 'css'" :value="customCss" language="css" @update:value="setCustomCss" />
        </div>
        <div class="hint mt8">
          常用对象：变量 <code>--vp-c-brand-1</code> / <code>--vp-c-bg</code> / <code>--vp-c-text-1</code>；
          组件 <code>.vp-doc</code> / <code>.VPNav</code> / <code>.VPSidebar</code> / <code>.VPDocAside</code> / <code>.VPFooter</code>。
        </div>
      </div>
    </div>

    <!-- ============ 首页配置：仅官方 hero / features ============ -->
    <div v-show="activeTab === 'home'">
      <HomeConfigView />
    </div>

    <!-- 首页配置用 HomeConfigView 自己的保存栏（写 index.md），此处只给写 studio.config 的 Tab 显示 -->
    <ConfigSaveBar v-if="activeTab !== 'home'" />
  </div>
</template>

<style scoped>
.notice {
  font-size: 12px;
  color: #9a6700;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
  padding: 9px 12px;
  margin-bottom: 14px;
  line-height: 1.6;
}

/* 主题状态条 */
.status-line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.status-desc { font-size: 12px; color: var(--text3); line-height: 1.6; }
.status-files { margin-top: 8px; font-size: 12px; color: var(--text3); }
.status-files summary { cursor: pointer; }
.status-files code { display: inline-block; background: var(--soft); padding: 2px 6px; border-radius: 4px; margin: 6px 6px 0 0; }
.compose-panel {
  margin-top: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border2);
  border-radius: 10px;
  background: var(--soft);
}
.compose-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; }
.compose-text { min-width: 0; }
.compose-title { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--text1); margin-bottom: 4px; }
.compose-warn { color: var(--warning); margin-top: 8px; }
.compose-panel .hint { margin: 0; }

/* 自定义 CSS 编辑器 */
.css-intro { margin-bottom: 12px; line-height: 1.7; }
.css-intro p { margin: 0 0 6px; }
.css-intro p:last-child { margin-bottom: 0; }
.css-editor-host {
  display: flex;
  height: 460px;
  min-height: 220px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #fff;
  overflow: hidden;
  resize: vertical;
}
.css-editor-host > :deep(.se-host) { flex: 1; min-width: 0; }

/* 预设卡片：整卡可点，模拟小站点外观 */
.preset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 12px; }
.preset-card {
  text-align: left;
  font-family: inherit;
  border: 1px solid var(--border);
  border-radius: var(--r10);
  padding: 10px;
  background: var(--card);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 9px;
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
}
.preset-card:hover { border-color: var(--primary); transform: translateY(-1px); }
.preset-card.active { border-color: var(--primary); box-shadow: 0 0 0 2px var(--primary-soft2, #e3f4ea); }
.preset-visual { position: relative; height: 64px; border-radius: 8px; overflow: hidden; background: #f7f8fa; border: 1px solid var(--border2); }
.preset-stripe { position: absolute; top: 0; left: 0; right: 0; height: 8px; }
.preset-stripe + .preset-stripe { top: 8px; opacity: 0.55; }
.preset-mock { position: absolute; inset: 18px 10px 8px; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
.mock-nav { width: 70%; height: 3px; border-radius: 2px; background: #c9ced6; }
.mock-title { width: 55%; height: 6px; border-radius: 3px; background: #8e95a0; }
.mock-text { width: 80%; height: 3px; border-radius: 2px; background: #d5d9de; }
.mock-btn { width: 34px; height: 8px; border-radius: 4px; opacity: 0.9; }
.preset-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.preset-name { font-size: 13px; font-weight: 600; color: var(--text1); }
.preset-current { font-size: 11px; color: var(--primary); background: var(--primary-soft2, #e3f4ea); border-radius: 4px; padding: 1px 5px; }
.preset-desc { width: 100%; font-size: 12px; color: var(--text3); line-height: 1.5; }

/* 配色 + 预览 双栏 */
/* 两张卡片同高：去掉 align-items:start，让 grid item 默认 stretch 撑满行高 */
.appearance-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.appearance-cols > .card { display: flex; flex-direction: column; }
.color-fields { display: flex; flex-direction: column; gap: 10px; margin-bottom: 12px; }
.color-field { display: flex; align-items: center; gap: 10px; }
.field-label { width: 66px; flex-shrink: 0; text-align: right; font-size: 13px; color: var(--text2); }
.color-field > :deep(.n-color-picker) { flex: 1; min-width: 0; }
.color-hex { font-size: 12px; color: var(--text3); width: 66px; text-align: right; }
.scale-preview { display: flex; flex-direction: column; gap: 8px; margin: 4px 0 14px; }
.scale-row { display: flex; align-items: center; gap: 10px; }
.scale-mode { font-size: 13px; color: var(--text2); width: 66px; flex-shrink: 0; text-align: right; }
.scale-chip { flex: 1 1 0; min-width: 0; height: 28px; border-radius: 6px; border: 1px solid var(--border); display: inline-flex; align-items: center; justify-content: center; }
.chip-label { font-style: normal; font-size: 11px; }

.preview-panes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 8px; flex: 1; align-content: start; }
.preview-pane {
  border: 1px solid var(--demo-line);
  border-radius: 8px;
  background: var(--demo-bg);
  color: var(--demo-text);
  overflow: hidden;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.preview-top { height: 22px; border-bottom: 1px solid var(--demo-line); display: flex; align-items: center; justify-content: space-between; padding: 0 8px; }
.preview-dots { display: inline-flex; gap: 3px; }
.preview-dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--demo-muted); opacity: 0.5; }
.preview-mode { font-size: 10px; color: var(--demo-muted); }
.preview-nav { display: flex; align-items: center; gap: 8px; padding: 7px 10px; font-size: 9px; border-bottom: 1px solid var(--demo-line); white-space: nowrap; overflow: hidden; }
.preview-nav-btn { margin-left: auto; background: var(--demo-brand-3); color: #fff; border-radius: 4px; padding: 2px 6px; }
.preview-hero { padding: 12px 10px 14px; flex: 1; }
.preview-title { font-size: 12px; font-weight: 700; }
.preview-text { font-size: 9px; color: var(--demo-muted); margin: 5px 0 9px; }
.preview-cta { display: inline-block; background: var(--demo-brand-3); color: #fff; font-size: 9px; border-radius: 4px; padding: 4px 8px; }
.preview-link { color: var(--demo-brand); font-size: 9px; margin-left: 8px; }

/* 页脚 */
.form-item { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.form-label { width: 90px; flex-shrink: 0; margin: 0; text-align: right; font-size: 13px; color: var(--text2); }
.form-item > :deep(.n-input),
.form-item > :deep(.n-color-picker) { flex: 1; min-width: 0; }
.field-stack { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.switch-field { display: flex; align-items: center; gap: 10px; }
.logo-wrap { display: flex; align-items: center; gap: 10px; }
.logo-tile {
  width: 96px;
  height: 48px;
  padding: 4px;
  border: 1px dashed #d5d9de;
  border-radius: 8px;
  background: var(--soft);
  color: var(--text4);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 18px;
}
.logo-tile:hover { border-color: var(--primary); color: var(--primary); }
.logo-tile.filled { border-style: solid; border-color: var(--border); background: #fff; }
.logo-tile img { max-width: 100%; max-height: 100%; object-fit: contain; }
.beian-preview {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  background: var(--soft);
  border: 1px solid var(--border2);
  border-radius: 8px;
  padding: 9px 12px;
  margin: 2px 0 14px 102px;
}
.beian-preview-label { font-size: 11px; color: var(--text4); }
.beian-line { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text2); }
.beian-line img { height: 20px; width: auto; }
.footer-links-item { align-items: flex-start; }
.links-col { flex: 1; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.link-row { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(160px, 1.5fr) auto; gap: 8px; width: 100%; }
.row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.spacer { flex: 1; }

/* 广告位 */
.ad-items { display: flex; flex-direction: column; gap: 10px; margin-bottom: 12px; }
.ad-item-card { border: 1px solid var(--border2); border-radius: 8px; padding: 10px; }
.ad-item-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.ad-item-index { font-size: 12px; font-weight: 600; color: var(--text2); }
.ad-item-grid { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 12px; }
.ad-image-col { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.ad-image-tile { width: 96px; height: 64px; }
.ad-fields { display: flex; flex-direction: column; gap: 8px; }
.notice.compliance code { font-size: 11px; background: var(--soft); padding: 1px 4px; border-radius: 3px; }

@media (max-width: 700px) { .ad-item-grid { grid-template-columns: 1fr; } }
@media (max-width: 900px) {
  .appearance-cols { grid-template-columns: 1fr; }
  .preview-panes { grid-template-columns: 1fr; }
  .beian-preview { margin-left: 0; }
}
</style>
