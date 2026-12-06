<script setup lang="ts">
/**
 * 主题管理：内置预设皮肤（官方默认主题之上的定制层）。
 * 5 个 Tab：
 * - 主题外观：预设 + 品牌配色 + 实时预览（颜色集中在一处设置）
 * - 首页配置：VitePress 官方首页（hero / features，写 index.md，自带保存）
 * - 首页区块：Studio 扩展的 CTA 横幅 / 卡片组 / 图片墙（写 theme.homeBlocks）
 * - 页脚：Logo / 版权 / 备案信息（写 theme.footer）
 * - 广告位：官方 Carbon Ads（写 themeConfig.carbonAds）+ 自定义广告卡（写 theme.ads）
 *
 * 两级能力门控（见 ARCHITECTURE 4.8）：
 * - themeState=custom（项目已有自定义主题）→ 区块/页脚禁用，配色仅托管态可用（head 注入）；
 * - themeState=free/studio → 全部可用（Studio 生成主题文件，退出托管不删）。
 * 除「首页配置」（index.md）外，其余改动都写 studio.config.theme，走 ConfigSaveBar 的 diff 保存流。
 */
import { computed, ref } from 'vue'
import { NButton, NColorPicker, NInput, NSwitch, NTag, createDiscreteApi } from 'naive-ui'
import HomeConfigView from './HomeConfigView.vue'
import HomeBlocksEditor from '../components/HomeBlocksEditor.vue'
import ImageManagerModal from '../components/ImageManagerModal.vue'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'
import { ensureTheme, markDirty, refreshProject, useStudio } from '../store'
import { api } from '../api'
import { THEME_PRESETS, effectiveBrand } from '../../../shared/themePresets'
import { deriveBrandScale, normalizeHex } from '../../../shared/colorScale'
import type { StudioAdsConfig, ThemePresetId } from '../../../shared/types'

const { message, dialog } = createDiscreteApi(['message', 'dialog'])
const studio = useStudio()

type Tab = 'appearance' | 'home' | 'blocks' | 'footer' | 'ads'
const activeTab = ref<Tab>('appearance')
const previewModes = ['light', 'dark'] as const
const POLICE_ICON = 'https://www.sssi.cn/images/beian.png'

const themeState = computed(() => studio.project?.themeState ?? 'free')
const isCustom = computed(() => themeState.value === 'custom')
const canAdvanced = computed(() => !isCustom.value)
const managedOk = computed(() => studio.attachMode === 'managed')
/** custom 态配色依赖托管 runtime 的 head 注入；free/studio 态走生成文件，任何模式都可用 */
const canPalette = computed(() => canAdvanced.value || managedOk.value)
const theme = computed(() => studio.config.theme ?? {})

const STATE_META: Record<string, { label: string; type: 'success' | 'warning' | 'info'; desc: string }> = {
  free: { label: '可生成主题文件', type: 'success', desc: '项目没有自定义主题，Studio 将按需生成主题文件（保存后写入 .vitepress/theme/，退出托管不删除）' },
  studio: { label: 'Studio 主题已生效', type: 'success', desc: '主题文件由 Studio 生成并登记，改主题配置后自动同步' },
  custom: { label: '检测到自定义主题', type: 'warning', desc: '项目已有自己的 .vitepress/theme/ 文件，富页脚与首页区块不可用；托管模式下仅主题配色经 head 注入生效' }
}

// ---------- 配色：预设 + 自定义 ----------
const OFFICIAL_BRAND = { light: '#3c8772', dark: '#41b883' }
/** 当前生效色：手动 brand > 预设 brand > 官方默认绿（仅用于预览展示） */
const activeBrand = computed(() => effectiveBrand(theme.value) ?? OFFICIAL_BRAND)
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

// ---------- 页脚 ----------
function footerLogoSrc(): string {
  const logo = theme.value.footer?.logo
  if (!logo) return ''
  if (typeof logo === 'string') return logo
  return logo.src || (logo as { light?: string }).light || ''
}
function footerLogoThumb(): string | null {
  const src = footerLogoSrc()
  if (!src) return null
  if (/^(https?:|data:)/.test(src)) return src
  if (!src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
}
function onFooterLogoPicked(url: string): void {
  const t = ensureTheme()
  if (!t.footer) t.footer = {}
  t.footer.logo = url
  markDirty()
}
function clearFooterLogo(): void {
  const t = ensureTheme()
  if (t.footer) delete t.footer.logo
  markDirty()
}
function ensureFooter() {
  const t = ensureTheme()
  if (!t.footer) t.footer = {}
  return t.footer
}
function onFooterToggle(on: boolean): void {
  ensureFooter().enabled = on
  markDirty()
}
function setFooterField(key: 'copyright' | 'icp' | 'policeCode', v: string): void {
  ensureFooter()[key] = v
  markDirty()
}
function addFooterLink(): void {
  const f = ensureFooter()
  if (!Array.isArray(f.links)) f.links = []
  f.links.push({ text: '', link: '' })
  markDirty()
}
function removeFooterLink(i: number): void {
  ensureFooter().links?.splice(i, 1)
  markDirty()
}
function setFooterLink(i: number, key: 'text' | 'link', v: string): void {
  const l = ensureFooter().links?.[i]
  if (l) (l as Record<string, string>)[key] = v
  markDirty()
}

// ---------- 广告位（官方 Carbon Ads + 自定义卡片，始终并存） ----------
const ads = computed(() => theme.value.ads ?? {})
const adItems = computed(() => Array.isArray(ads.value.items) ? ads.value.items : [])
const canAds = computed(() => !isCustom.value)
const footerLogoShow = ref(false)
const adImageShow = ref(false)
const adImageIndex = ref(-1)

function ensureAds(): StudioAdsConfig {
  const t = ensureTheme()
  if (!t.ads) t.ads = {}
  return t.ads
}
function onAdsToggle(on: boolean): void {
  ensureAds().enabled = on
  markDirty()
}
function addAd(): void {
  const a = ensureAds()
  if (!Array.isArray(a.items)) a.items = []
  a.items.push({ title: '' })
  markDirty()
}
function removeAd(i: number): void {
  dialog.warning({
    title: '删除这条广告？',
    content: '删除后还需点底部「保存」才会写入站点配置。',
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => {
      ensureAds().items?.splice(i, 1)
      markDirty()
    }
  })
}
function setAdField(i: number, key: 'title' | 'description' | 'link', v: string): void {
  const item = adItems.value[i]
  if (item) item[key] = v
  markDirty()
}
function adImageSrc(src?: string): string | null {
  if (!src) return null
  if (/^(https?:|data:)/.test(src)) return src
  if (!src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
}
function pickAdImage(i: number): void {
  adImageIndex.value = i
  adImageShow.value = true
}
function onAdImagePicked(url: string): void {
  const item = adItems.value[adImageIndex.value]
  if (item) {
    item.image = url
    markDirty()
  }
  adImageIndex.value = -1
}
function clearAdImage(i: number): void {
  const item = adItems.value[i]
  if (item) {
    delete item.image
    markDirty()
  }
}
function carbonValue(key: 'code' | 'placement'): string {
  return String(studio.config.themeConfig?.carbonAds?.[key] ?? '')
}
function setCarbon(key: 'code' | 'placement', v: string): void {
  if (!studio.config.themeConfig) studio.config.themeConfig = {}
  const tc = studio.config.themeConfig
  const next = { code: carbonValue('code'), placement: carbonValue('placement'), [key]: v }
  // 两个值都清空时不写空对象：VitePress 的 v-if=theme.carbonAds 会误判为已配置
  if (!next.code && !next.placement) delete tc.carbonAds
  else tc.carbonAds = next
  markDirty()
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
      <button type="button" class="tab" :class="{ active: activeTab === 'blocks' }" @click="activeTab = 'blocks'">首页区块</button>
      <button type="button" class="tab" :class="{ active: activeTab === 'footer' }" @click="activeTab = 'footer'">页脚</button>
      <button type="button" class="tab" :class="{ active: activeTab === 'ads' }" @click="activeTab = 'ads'">广告位</button>
    </div>

    <!-- ============ 主题外观：预设 + 配色 + 实时预览 ============ -->
    <div v-show="activeTab === 'appearance'">
      <div class="card status-card">
        <div class="status-line">
          <NTag size="small" :type="STATE_META[themeState].type">{{ STATE_META[themeState].label }}</NTag>
          <span class="status-desc">{{ STATE_META[themeState].desc }}</span>
        </div>
        <details v-if="(studio.project?.studioThemeFiles ?? []).length" class="status-files">
          <summary>Studio 已生成的主题文件（{{ studio.project?.studioThemeFiles?.length }}）</summary>
          <code v-for="f in studio.project?.studioThemeFiles" :key="f">{{ f }}</code>
        </details>
        <div v-if="isCustom" class="row mt8">
          <NButton size="small" @click="cleanup">清理遗留主题文件</NButton>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          配色方案
          <span class="card-sub">点选方案即可套用配色，底部确认后生效</span>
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
              <span class="preset-stripe" :style="{ background: p.brand ? p.brand.light : '#3c8772' }" />
              <span class="preset-stripe" :style="{ background: p.brand ? p.brand.dark : '#41b883' }" />
              <span class="preset-mock">
                <i class="mock-nav" />
                <i class="mock-title" />
                <i class="mock-text" />
                <i class="mock-btn" :style="{ background: p.brand ? p.brand.light : '#3c8772' }" />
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
            <span class="card-sub">自动派生 VitePress 全套 brand 色阶</span>
          </div>
          <div v-if="!canPalette" class="notice">
            项目已有自定义主题，配色需经托管模式的包装配置注入生效——请先在「项目概览 → 接入方式」启用托管。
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
              <span class="scale-mode">{{ mode === 'light' ? '浅色' : '深色' }}</span>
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
            <span class="hint">清除手动色，回到所选预设的配色；选「官方默认」并跟随预设 = 完全不改色</span>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            实时预览
            <span class="card-sub">按当前生效配色模拟站点效果</span>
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
          <div class="hint">预览为示意，保存并构建后站点才会更新。</div>
        </div>
      </div>
    </div>

    <!-- ============ 首页配置：仅官方 hero / features ============ -->
    <div v-show="activeTab === 'home'">
      <div class="tab-hint">这里只配置 VitePress 官方首页的主视觉与特性卡片；CTA 横幅 / 卡片组 / 图片墙在「首页区块」Tab。</div>
      <HomeConfigView />
    </div>

    <!-- ============ 首页区块：Studio 扩展的三类区块 ============ -->
    <div v-show="activeTab === 'blocks'">
      <div class="tab-hint">区块按类型分组展示：CTA 横幅 → 卡片组 → 图片墙；同类区块可拖拽调整顺序。</div>
      <div v-if="!canAdvanced" class="card">
        <div class="card-title">首页区块</div>
        <div class="hint">项目已有自定义主题，Studio 无法注入首页区块组件。如需区块能力，请移除或改名 .vitepress/theme/ 下的自有文件。</div>
      </div>
      <HomeBlocksEditor v-else />
    </div>

    <!-- ============ 页脚 ============ -->
    <div v-show="activeTab === 'footer'">
      <div class="card">
        <div class="card-title">
          富页脚
          <span class="card-sub">站点底部通栏：Logo + 版权 + 备案信息（复刻常见企业站页脚）</span>
        </div>
        <div v-if="!canAdvanced" class="notice">
          项目已有自定义主题，Studio 无法注入页脚组件。如需富页脚，请移除或改名 .vitepress/theme/ 下的自有文件。
        </div>
        <template v-else>
          <div class="form-item">
            <label class="form-label">启用</label>
            <div class="switch-field">
              <NSwitch :value="theme.footer?.enabled === true" @update:value="onFooterToggle" />
              <span class="hint">启用后自动隐藏 VitePress 原生页脚（站点配置里的「页脚」卡片不再显示）</span>
            </div>
          </div>
          <div class="form-item">
            <label class="form-label">页脚 Logo</label>
            <div class="logo-wrap">
              <button type="button" class="logo-tile" :class="{ filled: !!footerLogoThumb() }" title="从图片库选择" @click="footerLogoShow = true">
                <img v-if="footerLogoThumb()" :src="footerLogoThumb()!" alt="页脚 Logo" />
                <span v-else>+</span>
              </button>
              <NButton v-if="footerLogoSrc()" size="tiny" quaternary type="error" @click="clearFooterLogo">清除</NButton>
            </div>
          </div>
          <div class="form-item">
            <label class="form-label">版权文字</label>
            <NInput :value="theme.footer?.copyright" size="small" placeholder="Copyright © {year} 你的公司" @update:value="(v: string) => setFooterField('copyright', v)" />
          </div>
          <div class="form-item">
            <label class="form-label">ICP 备案号</label>
            <NInput :value="theme.footer?.icp" size="small" placeholder="如 陕ICP备11006583号-1，自动链接备案官网" @update:value="(v: string) => setFooterField('icp', v)" />
          </div>
          <div class="form-item">
            <label class="form-label">公安备案号</label>
            <div class="field-stack">
              <NInput :value="theme.footer?.policeCode" size="small" placeholder="如 陕公网安备 61040402000129 号" @update:value="(v: string) => setFooterField('policeCode', v)" />
              <span class="hint">填写完整备案信息（含地区、编号与「号」），保存后自动显示公安备案官方图标并链接备案官网</span>
            </div>
          </div>
          <div v-if="theme.footer?.icp || theme.footer?.policeCode" class="beian-preview">
            <span class="beian-preview-label">备案信息预览</span>
            <span v-if="theme.footer?.icp" class="beian-line">{{ theme.footer.icp }}</span>
            <span v-if="theme.footer?.policeCode" class="beian-line police">
              <img :src="POLICE_ICON" alt="公安备案" />
              {{ theme.footer.policeCode }}
            </span>
          </div>
          <div class="form-item footer-links-item">
            <label class="form-label">页脚链接</label>
            <div class="links-col">
              <div v-for="(l, i) in theme.footer?.links ?? []" :key="i" class="link-row">
                <NInput :value="l.text" size="small" placeholder="文字" @update:value="(v: string) => setFooterLink(i, 'text', v)" />
                <NInput :value="l.link" size="small" placeholder="链接" @update:value="(v: string) => setFooterLink(i, 'link', v)" />
                <NButton size="tiny" quaternary type="error" @click="removeFooterLink(i)">×</NButton>
              </div>
              <div><NButton size="small" dashed @click="addFooterLink">+ 添加链接</NButton></div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- ============ 广告位：官方 Carbon Ads + 自定义卡片（始终并存） ============ -->
    <div v-show="activeTab === 'ads'">
      <div class="tab-hint">
        位置：文档页右侧「本页目录」下方（宽度 ≥1280px 才显示，手机端不显示）。自定义广告卡片在上、VitePress 原生 Carbon Ads 卡片在下，两者始终并存。
      </div>

      <div class="card">
        <div class="card-title">
          官方 Carbon Ads
          <span class="card-sub">写入 themeConfig.carbonAds，由 VitePress 原生组件加载</span>
        </div>
        <div v-if="studio.attachMode === 'none'" class="notice">
          当前未接入 Studio 配置，保存不会生效；请先在「项目概览 → 接入方式」启用托管或注入。
        </div>
        <div class="form-item">
          <label class="form-label">Code</label>
          <NInput :value="carbonValue('code')" size="small" placeholder="Carbon 后台的 serve / code" @update:value="(v: string) => setCarbon('code', v)" />
        </div>
        <div class="form-item">
          <label class="form-label">Placement</label>
          <NInput :value="carbonValue('placement')" size="small" placeholder="Carbon 后台的 placement" @update:value="(v: string) => setCarbon('placement', v)" />
        </div>
        <div class="form-item">
          <label class="form-label">Format</label>
          <div class="field-stack">
            <NInput value="classic（当前版本固定）" size="small" disabled />
            <span class="hint">本机 VitePress 1.6.4 不消费 format；升级到支持该字段的版本后再开放 classic / responsive / cover。</span>
          </div>
        </div>
        <div class="hint">Carbon CDN 在国内可能加载失败而留下空白卡片；下方自定义广告不受影响，照常展示。</div>
      </div>

      <div class="card">
        <div class="card-title">
          自定义广告位
          <span class="card-sub">生成态主题渲染在 #aside-ads-before，始终显示在 Carbon 卡片上方</span>
        </div>
        <div v-if="!canAds" class="notice">
          项目已有自定义主题（.vitepress/theme/），Studio 无法注入广告卡片；官方 Carbon 配置仍可保存。
        </div>
        <template v-else>
          <div class="form-item">
            <label class="form-label">启用</label>
            <div class="switch-field">
              <NSwitch :value="ads.enabled === true" @update:value="onAdsToggle" />
              <span class="hint">关闭后不渲染自定义广告，不影响 Carbon Ads。</span>
            </div>
          </div>
          <div class="ad-items">
            <div v-for="(item, i) in adItems" :key="i" class="ad-item-card">
              <div class="ad-item-head">
                <span class="ad-item-index">广告 {{ i + 1 }}</span>
                <NButton size="tiny" quaternary type="error" @click="removeAd(i)">删除</NButton>
              </div>
              <div class="ad-item-grid">
                <div class="ad-image-col">
                  <button type="button" class="logo-tile ad-image-tile" title="从图片库选择" @click="pickAdImage(i)">
                    <img v-if="item.image" :src="adImageSrc(item.image) ?? undefined" :alt="item.title" />
                    <span v-else>+</span>
                  </button>
                  <NButton v-if="item.image" size="tiny" quaternary type="error" @click="clearAdImage(i)">清除图片</NButton>
                </div>
                <div class="ad-fields">
                  <NInput :value="item.title" size="small" placeholder="标题（必填）" @update:value="(v: string) => setAdField(i, 'title', v)" />
                  <NInput :value="item.description" size="small" placeholder="描述（选填）" @update:value="(v: string) => setAdField(i, 'description', v)" />
                  <NInput :value="item.link" size="small" placeholder="跳转链接（选填，如 https://…）" @update:value="(v: string) => setAdField(i, 'link', v)" />
                </div>
              </div>
            </div>
            <div v-if="!adItems.length" class="hint">还没有广告，点下面的按钮添加。</div>
            <div><NButton size="small" dashed @click="addAd">+ 添加广告</NButton></div>
          </div>
          <div class="notice compliance">
            每张卡片固定显示「广告」角标（《互联网广告管理办法》要求广告具有可识别性）；外链自动带 <code>rel="sponsored noopener noreferrer"</code>。请勿用于弹窗或诱导点击。
          </div>
        </template>
      </div>
    </div>

    <!-- 首页配置用 HomeConfigView 自己的保存栏（写 index.md），此处只给写 studio.config 的 Tab 显示 -->
    <ConfigSaveBar v-if="activeTab !== 'home'" />
    <ImageManagerModal v-model:show="footerLogoShow" @insert="onFooterLogoPicked" />
    <ImageManagerModal v-model:show="adImageShow" @insert="onAdImagePicked" />
  </div>
</template>

<style scoped>
.tab-hint {
  font-size: 12px;
  color: var(--text3);
  background: var(--primary-soft2);
  border: 1px solid #dceee3;
  border-radius: 8px;
  padding: 9px 12px;
  margin-bottom: 14px;
  line-height: 1.6;
}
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
.scale-row { display: flex; align-items: center; gap: 8px; }
.scale-mode { font-size: 12px; color: var(--text3); width: 30px; flex-shrink: 0; }
.scale-chip { width: 62px; height: 28px; border-radius: 6px; border: 1px solid var(--border); display: inline-flex; align-items: center; justify-content: center; }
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
