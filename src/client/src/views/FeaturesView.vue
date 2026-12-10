<script setup lang="ts">
/**
 * 功能扩展 —— 主从双栏（左侧功能目录 / 右侧单个功能详情）。
 *
 * 为什么不是「目录卡片 + 全部详情平铺」：
 * - 同一批功能出现两次（目录卡片 + 详情卡片），页面 3~4 屏；
 * - 锚点跳转是假导航，滚两屏就失去上下文；
 * - 载体（theme/runtime）被当成分类配色，和「已启用/警告」状态色抢语义。
 *
 * 现在的信息层级：
 *   1. 左栏：分组 + 每项状态（绿点已启用 / 灰点未启用 / 黄点已启用但不生效 / 锁不可用）；
 *   2. 右栏详情头：图标 + 名称 + 一句话 + 主控件（随页面滚动，不吸顶）；
 *   3. 右栏正文：渐进披露（未启用只给「启用后可配置」说明，不渲染整张表单）。
 *
 * 两类载体（见 shared/features.ts）：
 * - theme：首页区块 / 价格方案 / 富页脚 / 广告位，由生成的客户端主题文件承载（custom 主题需融合模式）；
 * - runtime：llms / seo / sitemap / robots，由托管包装内嵌运行时承载（仅托管模式）。
 *
 * 所有改动写 studio.config.features，走 ConfigSaveBar 的 diff 保存流。
 */
import { computed, nextTick, ref } from 'vue'
import { NButton, NInput, NSelect, NSwitch, createDiscreteApi } from 'naive-ui'
import type { SelectGroupOption } from 'naive-ui'
import HomeBlocksEditor from '../components/HomeBlocksEditor.vue'
import PricingEditor from '../components/PricingEditor.vue'
import ImageManagerModal from '../components/ImageManagerModal.vue'
import PageSelectorModal from '../components/PageSelectorModal.vue'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'
import { ensureFeatures, markDirty, navigate, useStudio } from '../store'
import { api } from '../api'
import { DEFAULT_ROBOTS_CONTENT, FEATURE_GROUPS, canUseCarrier, carrierDisabledReason } from '../../../shared/features'
import type {
  FeatureCarrier,
  FeatureContext,
  FeatureGroup,
  FeatureIcon,
  FeatureId,
  FeatureMeta
} from '../../../shared/features'
import type { StudioAdsConfig } from '../../../shared/types'

const { dialog } = createDiscreteApi(['dialog'])
const studio = useStudio()
const POLICE_ICON = 'https://www.sssi.cn/images/beian.png'

/** 左栏图标（与全局 .icon 的描边风格一致） */
const ICONS: Record<FeatureIcon, string> = {
  blocks: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/>',
  pricing: '<path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5"/>',
  footer: '<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="7" y1="18" x2="11" y2="18"/>',
  ads: '<rect x="3" y="5" width="18" height="14" rx="2"/><line x1="7" y1="10" x2="17" y2="10"/><line x1="7" y1="14" x2="13" y2="14"/>',
  llms: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
  seo: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  sitemap: '<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><line x1="12" y1="7.5" x2="6.5" y2="16.5"/><line x1="12" y1="7.5" x2="17.5" y2="16.5"/>',
  robots: '<rect x="4" y="8" width="16" height="12" rx="2"/><circle cx="9" cy="13" r="1"/><circle cx="15" cy="13" r="1"/><line x1="12" y1="4" x2="12" y2="8"/><circle cx="12" cy="3" r="1"/>'
}
const ICON_LOCK =
  '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'

const features = computed(() => studio.config.features ?? {})

/** 功能 id → 元数据 + 所属分组（左栏、详情头、移动端下拉共用一份） */
const FEATURE_INDEX = new Map<FeatureId, { meta: FeatureMeta; group: FeatureGroup }>()
for (const group of FEATURE_GROUPS) {
  for (const item of group.items) FEATURE_INDEX.set(item.id, { meta: item, group })
}
const ALL_FEATURES = FEATURE_GROUPS.flatMap((g) => g.items)

/** 项目状态 → 适用性上下文（与 App.vue 的保存前预检共用同一套判据） */
const featureCtx = computed<FeatureContext>(() => ({
  themeState: studio.project?.themeState ?? 'free',
  themeComposeAvailable: studio.project?.themeComposeAvailable === true,
  compose: studio.config.theme?.compose === true,
  attachMode: studio.attachMode
}))

const activeId = ref<FeatureId>('homeBlocks')
const activeMeta = computed(() => FEATURE_INDEX.get(activeId.value)!.meta)
const activeAvailable = computed(() => canUseCarrier(activeMeta.value.carrier, featureCtx.value))
const activeState = computed(() => featureState(activeId.value))
/** 载体不可用且功能未启用时，正文只留前置条件说明；已启用则允许继续编辑（修好前置条件后自动生效） */
const showBody = computed(() => activeAvailable.value || featureOn(activeId.value))

const rootEl = ref<HTMLElement | null>(null)

// ---------- 状态判定 ----------

type FeatureState = 'on' | 'off' | 'blocked' | 'stale'

/**
 * 功能「开关」是否打开。
 * 与 shared/features.ts 的 isFeatureEnabled 有一处刻意差异：
 * 广告位只看 ads.enabled —— 开关是开的就是「已启用」，条目为空在左栏单独提示「无广告」，
 * 否则用户打开开关却看到「未启用」，会以为开关坏了。
 */
function featureOn(id: FeatureId): boolean {
  const f = features.value
  switch (id) {
    case 'footer':
      return f.footer?.enabled === true
    case 'homeBlocks':
      return Array.isArray(f.homeBlocks) && f.homeBlocks.length > 0
    case 'pricing':
      return f.pricing?.enabled === true
    case 'ads':
      return f.ads?.enabled === true
    case 'llms':
      return f.llms?.enabled === true
    case 'seo':
      return f.seo?.perPageMeta === true || f.seo?.autoDescription === true
    case 'sitemap':
      return f.sitemap?.enabled === true
    case 'robots':
      return f.robots?.enabled === true
  }
  // 穷尽性检查：新增 FeatureId 却漏写开关判据时，这里会编译失败
  const exhaustive: never = id
  void exhaustive
  return false
}

function featureState(id: FeatureId): FeatureState {
  const entry = FEATURE_INDEX.get(id)!
  const on = featureOn(id)
  const available = canUseCarrier(entry.meta.carrier, featureCtx.value)
  if (on && !available) return 'stale'
  if (!on && !available) return 'blocked'
  return on ? 'on' : 'off'
}

function groupReady(carrier: FeatureCarrier): boolean {
  return canUseCarrier(carrier, featureCtx.value)
}

function groupShortHint(carrier: FeatureCarrier): string {
  return carrier === 'theme' ? '需融合模式' : '需托管'
}

function carrierReason(carrier: FeatureCarrier): string {
  return carrierDisabledReason(carrier, featureCtx.value) ?? '当前不可用'
}

function navTitle(it: FeatureMeta): string | undefined {
  const st = featureState(it.id)
  return st === 'blocked' || st === 'stale' ? carrierReason(it.carrier) : undefined
}

type NavMeta = { text: string; warn?: boolean }
/** 左栏名称右侧的次级信息（数量等）；与状态点互补，不重复「已启用」 */
function navMeta(id: FeatureId): NavMeta | null {
  if (featureState(id) === 'stale') return { text: '不生效', warn: true }
  if (featureState(id) === 'blocked') return null
  const f = features.value
  if (id === 'homeBlocks') {
    const n = f.homeBlocks?.length ?? 0
    return n ? { text: `${n} 个区块` } : null
  }
  if (id === 'pricing') {
    if (f.pricing?.enabled !== true) return null
    const n = f.pricing.plans?.length ?? 0
    return n ? { text: `${n} 个套餐` } : { text: '无套餐', warn: true }
  }
  if (id === 'ads') {
    if (f.ads?.enabled !== true) return null
    const n = f.ads.items?.length ?? 0
    return n ? { text: `${n} 条` } : { text: '无广告', warn: true }
  }
  if (id === 'seo') {
    const n = (f.seo?.perPageMeta === true ? 1 : 0) + (f.seo?.autoDescription === true ? 1 : 0)
    return n ? { text: `${n}/2` } : null
  }
  return null
}

const enabledCount = computed(() => ALL_FEATURES.filter((it) => featureOn(it.id)).length)
const totalCount = ALL_FEATURES.length

/** 移动端：目录折叠为下拉（窄屏不再让用户先滚过一长串导航项才看到内容） */
function stateText(id: FeatureId): string {
  const st = featureState(id)
  if (st === 'on') return '已启用'
  if (st === 'stale') return '已启用·不生效'
  if (st === 'blocked') return '不可用'
  return '未启用'
}
const navOptions = computed<SelectGroupOption[]>(() =>
  FEATURE_GROUPS.map((g) => ({
    type: 'group',
    key: g.id,
    label: g.name,
    children: g.items.map((it) => ({ label: `${it.name} · ${stateText(it.id)}`, value: it.id }))
  }))
)

function selectFeature(id: FeatureId): void {
  activeId.value = id
  // 切换后回到顶部：从滚到底部的富页脚切到 llms.txt 时不应停在半空
  nextTick(() => {
    const scroller = rootEl.value?.closest('.app-main')
    if (scroller instanceof HTMLElement) scroller.scrollTo({ top: 0 })
  })
}

function onMobileSelect(v: string | number | null): void {
  if (typeof v === 'string') selectFeature(v as FeatureId)
}

function goFix(carrier: FeatureCarrier): void {
  navigate(carrier === 'theme' ? 'theme' : 'project')
}

function fixLabel(carrier: FeatureCarrier): string {
  return carrier === 'theme' ? '去启用融合模式' : '去启用托管'
}

// ---------- 详情头主控件（不同功能的数据模型不同，不做假统一开关） ----------

function onMasterToggle(on: boolean): void {
  switch (activeId.value) {
    case 'footer':
      onFooterToggle(on)
      break
    case 'llms':
      onLlmsToggle(on)
      break
    case 'ads':
      onAdsToggle(on)
      break
    case 'pricing':
      onPricingToggle(on)
      break
    case 'sitemap':
      onSitemapToggle(on)
      break
    case 'robots':
      onRobotsToggle(on)
      break
    default:
      break
  }
}

// ---------- 富页脚 ----------
const footerEnabled = computed(() => features.value.footer?.enabled === true)

function footerLogoSrc(): string {
  const logo = features.value.footer?.logo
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
  const f = ensureFeatures()
  if (!f.footer) f.footer = {}
  f.footer.logo = url
  markDirty()
}
function clearFooterLogo(): void {
  const f = ensureFeatures()
  if (f.footer) delete f.footer.logo
  markDirty()
}
function ensureFooter() {
  const f = ensureFeatures()
  if (!f.footer) f.footer = {}
  return f.footer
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
function clearFooterLink(i: number): void {
  const l = ensureFooter().links?.[i]
  if (l) l.link = ''
  markDirty()
}
/** 页脚链接的「选页面」：与首页区块 / 导航共用 PageSelectorModal，站内返回 /xxx、外链原样 */
const footerLinkShow = ref(false)
const footerLinkIndex = ref(-1)
function openFooterLinkPicker(i: number): void {
  footerLinkIndex.value = i
  footerLinkShow.value = true
}
function onFooterLinkPicked(link: string): void {
  const l = ensureFooter().links?.[footerLinkIndex.value]
  // 弹窗已返回完整链接（外链/相对路径原样），这里不再补前缀
  if (l) l.link = link
  footerLinkIndex.value = -1
  markDirty()
}

// ---------- 价格方案 ----------
function onPricingToggle(on: boolean): void {
  const f = ensureFeatures()
  f.pricing = { ...f.pricing, enabled: on }
  markDirty()
}

// ---------- 自定义广告位 ----------
const adsEnabled = computed(() => features.value.ads?.enabled === true)
const adItems = computed(() => (Array.isArray(features.value.ads?.items) ? features.value.ads!.items! : []))
const footerLogoShow = ref(false)
const adImageShow = ref(false)
const adImageIndex = ref(-1)

function ensureAds(): StudioAdsConfig {
  const f = ensureFeatures()
  if (!f.ads) f.ads = {}
  return f.ads
}
function onAdsToggle(on: boolean): void {
  ensureAds().enabled = on
  markDirty()
}
function addAd(): void {
  const a = ensureAds()
  if (!Array.isArray(a.items)) a.items = []
  a.items.push({ image: '', link: '' })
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
function setAdLink(i: number, v: string): void {
  const item = adItems.value[i]
  if (item) item.link = v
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

// ---------- 构建增强：llms / SEO / sitemap / robots ----------
const llmsEnabled = computed(() => features.value.llms?.enabled === true)
/** 「站点配置 → 站点描述」：llms 简介留空时构建期自动复用它 */
const siteDescription = computed(() => String(studio.config.description ?? '').trim())
const llmsIntro = computed(() => features.value.llms?.intro ?? '')
/** 简介留空 = 继承站点描述；此时修改站点描述无需再回来同步 */
const llmsIntroInherited = computed(() => llmsIntro.value.trim() === '')
function onLlmsToggle(on: boolean): void {
  ensureFeatures().llms = { ...ensureFeatures().llms, enabled: on }
  markDirty()
}
function onLlmsIntro(v: string): void {
  // 保留原始输入（含换行/尾随空格）；只有全空白才回退为「继承站点描述」
  ensureFeatures().llms = { ...ensureFeatures().llms, intro: v.trim() ? v : undefined }
  markDirty()
}
/** 把站点描述填进简介作为自定义副本（不想跟随后续修改时用） */
function useSiteDescriptionForLlms(): void {
  if (!siteDescription.value) return
  ensureFeatures().llms = { ...ensureFeatures().llms, intro: siteDescription.value }
  markDirty()
}
/** 清空自定义简介，恢复构建期自动复用站点描述 */
function resetLlmsIntro(): void {
  const l = ensureFeatures().llms
  if (l) l.intro = undefined
  markDirty()
}

const seoPerPage = computed(() => features.value.seo?.perPageMeta === true)
const seoAutoDesc = computed(() => features.value.seo?.autoDescription === true)
const seoCount = computed(() => (seoPerPage.value ? 1 : 0) + (seoAutoDesc.value ? 1 : 0))
function onSeoToggle(key: 'perPageMeta' | 'autoDescription', on: boolean): void {
  ensureFeatures().seo = { ...ensureFeatures().seo, [key]: on }
  markDirty()
}

const sitemapEnabled = computed(() => features.value.sitemap?.enabled === true)
function onSitemapToggle(on: boolean): void {
  ensureFeatures().sitemap = { ...ensureFeatures().sitemap, enabled: on }
  markDirty()
}
function onLastmodToggle(on: boolean): void {
  ensureFeatures().sitemap = { ...ensureFeatures().sitemap, lastmodFromFile: on }
  markDirty()
}

// ---------- robots.txt ----------
const robotsEnabled = computed(() => features.value.robots?.enabled === true)
/** 未显式关闭即视为开启（与运行时 default true 保持一致） */
const robotsAutoSitemap = computed(() => features.value.robots?.autoSitemap !== false)
/** 编辑框显示实际内容：未自定义时展示默认模板，用户一改就落盘成自定义内容 */
const robotsContent = computed(() => features.value.robots?.content ?? DEFAULT_ROBOTS_CONTENT)
const sitemapUrl = computed(() => {
  const url = String(studio.config.siteUrl ?? '').trim().replace(/\/+$/, '')
  return url ? `${url}/sitemap.xml` : ''
})

function onRobotsToggle(on: boolean): void {
  ensureFeatures().robots = { ...ensureFeatures().robots, enabled: on }
  markDirty()
}
function onRobotsContent(v: string): void {
  // 清空即回退到内置默认模板，避免生成一个空 robots.txt
  ensureFeatures().robots = { ...ensureFeatures().robots, content: v.trim() ? v : undefined }
  markDirty()
}
function resetRobotsContent(): void {
  const r = ensureFeatures().robots
  if (r) r.content = undefined
  markDirty()
}
function onRobotsAutoSitemap(on: boolean): void {
  ensureFeatures().robots = { ...ensureFeatures().robots, autoSitemap: on }
  markDirty()
}

/** canonical / og / sitemap 都依赖绝对地址 */
const siteUrlMissing = computed(() => !String(studio.config.siteUrl ?? '').trim())
</script>

<template>
  <div ref="rootEl" class="features-page">
    <!-- 窄屏：目录折叠为下拉 -->
    <div class="features-mobile-nav">
      <NSelect
        size="small"
        :value="activeId"
        :options="navOptions"
        @update:value="onMobileSelect"
      />
    </div>

    <div class="two-pane features-pane">
      <!-- ============ 左栏：功能目录 ============ -->
      <aside class="pane-side features-nav" aria-label="功能目录">
        <div v-for="g in FEATURE_GROUPS" :key="g.id" class="nav-group">
          <div class="pane-head nav-group-head" :title="g.desc">
            <span>{{ g.name }}</span>
            <span v-if="!groupReady(g.carrier)" class="nav-group-hint">{{ groupShortHint(g.carrier) }}</span>
          </div>
          <button
            v-for="it in g.items"
            :key="it.id"
            type="button"
            class="side-item nav-item"
            :class="{ active: activeId === it.id }"
            :aria-current="activeId === it.id ? 'true' : undefined"
            :title="navTitle(it)"
            @click="selectFeature(it.id)"
          >
            <span class="nav-icon">
              <svg class="icon" viewBox="0 0 24 24" v-html="ICONS[it.icon]" />
            </span>
            <span class="side-name">{{ it.name }}</span>
            <span v-if="navMeta(it.id)" class="nav-meta" :class="{ warn: navMeta(it.id)?.warn }">
              {{ navMeta(it.id)?.text }}
            </span>
            <svg
              v-if="featureState(it.id) === 'blocked'"
              class="icon nav-lock"
              viewBox="0 0 24 24"
              v-html="ICON_LOCK"
            />
            <i v-else class="nav-dot" :class="featureState(it.id)" />
          </button>
        </div>
        <div class="nav-foot">已启用 {{ enabledCount }} / {{ totalCount }}</div>
      </aside>

      <!-- ============ 右栏：当前功能详情 ============ -->
      <section class="pane-main features-detail" role="region" :aria-label="activeMeta.name">
        <header class="detail-head">
          <span class="detail-icon">
            <svg class="icon" viewBox="0 0 24 24" v-html="ICONS[activeMeta.icon]" />
          </span>
          <div class="detail-title">
            <h2>{{ activeMeta.name }}</h2>
            <p>{{ activeMeta.summary }}</p>
          </div>
          <div class="detail-action">
            <NSwitch
              v-if="activeId === 'footer' || activeId === 'llms' || activeId === 'ads' || activeId === 'sitemap' || activeId === 'robots' || activeId === 'pricing'"
              :value="featureOn(activeId)"
              :disabled="!activeAvailable"
              :title="activeAvailable ? '启用 / 关闭该功能' : '当前不可用'"
              @update:value="onMasterToggle"
            />
            <span v-else-if="activeId === 'homeBlocks'" class="count-chip">{{ features.homeBlocks?.length ?? 0 }} 个区块</span>
            <span v-else-if="activeId === 'seo'" class="count-chip">{{ seoCount }}/2 项开启</span>
          </div>
        </header>

        <!-- 前置条件 / 已启用但当前不生效 -->
        <div v-if="!activeAvailable" class="prereq" :class="{ stale: activeState === 'stale' }">
          <span class="prereq-text">
            <template v-if="activeState === 'stale'">该功能已启用，但当前不会生效：</template>
            {{ carrierReason(activeMeta.carrier) }}
          </span>
          <NButton size="tiny" secondary type="primary" @click="goFix(activeMeta.carrier)">
            {{ fixLabel(activeMeta.carrier) }}
          </NButton>
        </div>

        <div v-if="showBody" class="panels">
          <!-- ---------- 首页区块 ---------- -->
          <div v-show="activeId === 'homeBlocks'" class="panel">
            <HomeBlocksEditor />
          </div>

          <!-- ---------- 价格方案 ---------- -->
          <div v-show="activeId === 'pricing'" class="panel">
            <div v-if="!features.pricing?.enabled" class="pre-enable">
              <strong>启用后可配置</strong>
              <p>用多档套餐卡片展示价格、权益与购买按钮，渲染在官方首页特性区之后。启用后可在下方添加套餐。</p>
            </div>
            <PricingEditor v-else />
          </div>

          <!-- ---------- 富页脚 ---------- -->
          <div v-show="activeId === 'footer'" class="panel">
            <div v-if="!footerEnabled" class="pre-enable">
              <strong>启用后可配置</strong>
              <p>页脚 Logo、版权文字、ICP / 公安备案号与自定义链接。启用后会自动隐藏 VitePress 原生页脚。</p>
            </div>
            <template v-else>
              <div class="sec-title">基础信息</div>
              <div class="setting-row">
                <label class="setting-label">页脚 Logo</label>
                <div class="setting-control">
                  <button
                    type="button"
                    class="logo-tile"
                    :class="{ filled: !!footerLogoThumb() }"
                    title="从图片库选择"
                    @click="footerLogoShow = true"
                  >
                    <img v-if="footerLogoThumb()" :src="footerLogoThumb()!" alt="页脚 Logo" />
                    <span v-else>+</span>
                  </button>
                  <NButton v-if="footerLogoSrc()" size="tiny" quaternary type="error" @click="clearFooterLogo">清除</NButton>
                  <span v-else class="hint">留空则只显示文字信息</span>
                </div>
              </div>
              <div class="setting-row">
                <label class="setting-label">版权文字</label>
                <div class="setting-control">
                  <NInput
                    :value="features.footer?.copyright"
                    size="small"
                    placeholder="Copyright © {year} 你的公司"
                    @update:value="(v: string) => setFooterField('copyright', v)"
                  />
                </div>
              </div>
              <div class="setting-row">
                <label class="setting-label">ICP 备案号</label>
                <div class="setting-control">
                  <NInput
                    :value="features.footer?.icp"
                    size="small"
                    placeholder="如 陕ICP备11006583号-1，自动链接备案官网"
                    @update:value="(v: string) => setFooterField('icp', v)"
                  />
                </div>
              </div>
              <div class="setting-row">
                <label class="setting-label">公安备案号</label>
                <div class="setting-control">
                  <NInput
                    :value="features.footer?.policeCode"
                    size="small"
                    placeholder="如 陕公网安备 61040402000129 号"
                    @update:value="(v: string) => setFooterField('policeCode', v)"
                  />
                </div>
              </div>
              <div v-if="features.footer?.icp || features.footer?.policeCode" class="beian-preview">
                <span class="beian-preview-label">备案信息预览</span>
                <span v-if="features.footer?.icp" class="beian-line">{{ features.footer.icp }}</span>
                <span v-if="features.footer?.policeCode" class="beian-line police">
                  <img :src="POLICE_ICON" alt="公安备案" />
                  {{ features.footer.policeCode }}
                </span>
              </div>

              <div class="sec-title">
                <span>页脚链接</span>
                <NButton size="tiny" text type="primary" @click="addFooterLink">+ 添加链接</NButton>
              </div>
              <p v-if="!features.footer?.links?.length" class="hint">还没有页脚链接。</p>
              <div v-for="(l, i) in features.footer?.links ?? []" :key="i" class="setting-row">
                <label class="setting-label">链接 {{ i + 1 }}</label>
                <div class="setting-control footer-link-row">
                  <NInput :value="l.text" size="small" placeholder="文字" @update:value="(v: string) => setFooterLink(i, 'text', v)" />
                  <span class="footer-link-input">
                    <NInput
                      :value="l.link"
                      size="small"
                      placeholder="链接（可留空，仅显示文字）"
                      @update:value="(v: string) => setFooterLink(i, 'link', v)"
                    />
                    <NButton size="tiny" @click="openFooterLinkPicker(i)">{{ l.link ? '换页面' : '选页面' }}</NButton>
                    <NButton v-if="l.link" size="tiny" quaternary @click="clearFooterLink(i)">清除</NButton>
                  </span>
                  <NButton size="tiny" quaternary type="error" @click="removeFooterLink(i)">×</NButton>
                </div>
              </div>
              <p class="hint footer-link-hint">「选页面」可选站内页面或自定义网址；链接留空时该条只显示文字。</p>
            </template>
          </div>

          <!-- ---------- 自定义广告位 ---------- -->
          <div v-show="activeId === 'ads'" class="panel">
            <div v-if="!adsEnabled" class="pre-enable">
              <strong>启用后可配置</strong>
              <p>文档页右侧目录下方的图片广告，排在官方 Carbon Ads 卡片上方，整卡点击跳转。</p>
            </div>
            <template v-else>
              <div class="sec-title">
                <span>广告条目</span>
                <NButton size="tiny" text type="primary" @click="addAd">+ 添加广告</NButton>
              </div>
              <p v-if="!adItems.length" class="hint">已启用但还没有条目，文档页不会显示广告。</p>
              <div v-for="(item, i) in adItems" :key="i" class="ad-item-card">
                <div class="ad-item-head">
                  <span class="ad-item-index">广告 {{ i + 1 }}</span>
                  <NButton size="tiny" quaternary type="error" @click="removeAd(i)">删除</NButton>
                </div>
                <div class="ad-item-grid">
                  <div class="ad-image-col">
                    <button type="button" class="logo-tile ad-image-tile" title="从图片库选择" @click="pickAdImage(i)">
                      <img v-if="item.image" :src="adImageSrc(item.image) ?? undefined" alt="" />
                      <span v-else>+</span>
                    </button>
                    <NButton v-if="item.image" size="tiny" quaternary type="error" @click="clearAdImage(i)">清除图片</NButton>
                  </div>
                  <div class="ad-fields">
                    <NInput
                      :value="item.link"
                      size="small"
                      placeholder="跳转链接（选填，如 https://…）"
                      @update:value="(v: string) => setAdLink(i, v)"
                    />
                    <span class="hint">卡片即图片本身，点击整张卡片跳转。</span>
                  </div>
                </div>
              </div>
            </template>
          </div>

          <!-- ---------- llms.txt ---------- -->
          <div v-show="activeId === 'llms'" class="panel">
            <div v-if="!llmsEnabled" class="pre-enable">
              <strong>启用后可配置</strong>
              <p>构建时按顶层目录收录文章，生成 <code>dist/llms.txt</code>，方便大模型抓取站点内容。</p>
            </div>
            <div v-else class="setting-block">
              <label class="setting-label">简介</label>
              <NInput
                type="textarea"
                :rows="3"
                :value="llmsIntro"
                :placeholder="siteDescription ? '留空自动复用站点描述' : '留空则使用站点描述（当前站点描述为空）'"
                @update:value="onLlmsIntro"
              />
              <div class="llms-intro-source">
                <template v-if="llmsIntroInherited">
                  <span v-if="siteDescription" class="hint">
                    将自动复用「站点配置 → 站点描述」：{{ siteDescription }}
                  </span>
                  <span v-else class="hint">站点描述为空，生成的 llms.txt 不会输出简介。</span>
                  <NButton
                    v-if="siteDescription"
                    size="tiny"
                    text
                    type="primary"
                    @click="useSiteDescriptionForLlms"
                  >
                    填入并自定义
                  </NButton>
                  <NButton v-else size="tiny" text type="primary" @click="navigate('site')">
                    去填写站点描述
                  </NButton>
                </template>
                <template v-else>
                  <span class="hint">已单独设置简介，不再跟随站点描述。</span>
                  <NButton size="tiny" text type="primary" @click="resetLlmsIntro">改用站点描述</NButton>
                </template>
              </div>
            </div>
          </div>

          <!-- ---------- SEO 增强 ---------- -->
          <div v-show="activeId === 'seo'" class="panel">
            <div class="setting-row">
              <label class="setting-label">页面 canonical</label>
              <div class="setting-control">
                <NSwitch
                  :value="seoPerPage"
                  :disabled="!activeAvailable"
                  @update:value="(v: boolean) => onSeoToggle('perPageMeta', v)"
                />
                <span class="hint">为每页补 canonical 与 og 标签</span>
              </div>
            </div>
            <div class="setting-row">
              <label class="setting-label">自动摘要</label>
              <div class="setting-control">
                <NSwitch
                  :value="seoAutoDesc"
                  :disabled="!activeAvailable"
                  @update:value="(v: boolean) => onSeoToggle('autoDescription', v)"
                />
                <span class="hint">页面未写 description 时自动提取正文首段</span>
              </div>
            </div>
            <div v-if="siteUrlMissing" class="inline-note">
              <span>未填写站点网址，canonical / og 无法输出绝对地址。</span>
              <NButton size="tiny" text type="primary" @click="navigate('site')">去填写</NButton>
            </div>
          </div>

          <!-- ---------- robots.txt ---------- -->
          <div v-show="activeId === 'robots'" class="panel">
            <div v-if="!robotsEnabled" class="pre-enable">
              <strong>启用后可配置</strong>
              <p>
                构建结束生成 <code>dist/robots.txt</code>，用于控制搜索引擎与 AI 爬虫；可按站点网址自动追加 Sitemap 行。
                项目已有 <code>public/robots.txt</code> 时以该文件为准，此处不会覆盖。
              </p>
            </div>
            <template v-else>
              <div class="setting-block">
                <div class="robots-head">
                  <label class="setting-label">规则内容</label>
                  <NButton size="tiny" text type="primary" @click="resetRobotsContent">恢复默认</NButton>
                </div>
                <NInput
                  type="textarea"
                  :rows="8"
                  :value="robotsContent"
                  class="robots-editor"
                  @update:value="onRobotsContent"
                />
                <span class="hint">留空使用默认模板（允许全部抓取 + Content-Signal）。</span>
              </div>
              <div class="setting-row">
                <label class="setting-label">自动 Sitemap</label>
                <div class="setting-control">
                  <NSwitch
                    :value="robotsAutoSitemap"
                    :disabled="!activeAvailable"
                    @update:value="onRobotsAutoSitemap"
                  />
                  <span class="hint">
                    {{ sitemapUrl ? `追加 Sitemap: ${sitemapUrl}` : '填写站点网址后自动追加 Sitemap 行' }}
                  </span>
                </div>
              </div>
              <div v-if="siteUrlMissing" class="inline-note">
                <span>未填写站点网址，不会自动追加 Sitemap 行。</span>
                <NButton size="tiny" text type="primary" @click="navigate('site')">去填写</NButton>
              </div>
              <div class="inline-note robots-note">
                项目 <code>public/robots.txt</code> 已存在时，构建时以该文件为准，此处不会覆盖。
              </div>
            </template>
          </div>

          <!-- ---------- sitemap.xml ---------- -->
          <div v-show="activeId === 'sitemap'" class="panel">
            <div v-if="!sitemapEnabled" class="pre-enable">
              <strong>启用后可配置</strong>
              <p>构建时生成 sitemap.xml，提交搜索引擎收录；可按源文件修改时间补 lastmod。</p>
            </div>
            <template v-else>
              <div class="setting-row">
                <label class="setting-label">lastmod</label>
                <div class="setting-control">
                  <NSwitch
                    :value="features.sitemap?.lastmodFromFile === true"
                    :disabled="!activeAvailable"
                    @update:value="onLastmodToggle"
                  />
                  <span class="hint">用源文件的修改时间填写最后更新时间</span>
                </div>
              </div>
              <div v-if="siteUrlMissing" class="inline-note">
                <span>未填写站点网址，sitemap.xml 无法生成绝对地址。</span>
                <NButton size="tiny" text type="primary" @click="navigate('site')">去填写</NButton>
              </div>
            </template>
          </div>
        </div>

        <div class="detail-save">
          <ConfigSaveBar />
        </div>
      </section>
    </div>

    <ImageManagerModal v-model:show="footerLogoShow" @insert="onFooterLogoPicked" />
    <ImageManagerModal v-model:show="adImageShow" @insert="onAdImagePicked" />
    <PageSelectorModal v-model:show="footerLinkShow" @select="onFooterLinkPicked" />
  </div>
</template>

<style scoped>
.features-mobile-nav { display: none; }

/* ============ 左栏目录 ============ */
.features-pane { align-items: flex-start; gap: 14px; }
.features-nav {
  width: 210px;
  padding: 8px;
  position: sticky;
  top: 0;
  max-height: calc(100vh - var(--topbar-h) - 40px);
  overflow-y: auto;
}
.nav-group { display: flex; flex-direction: column; gap: 1px; }
.nav-group + .nav-group { margin-top: 8px; }
.nav-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 8px 6px;
}
.nav-group-hint { font-size: 10px; font-weight: 500; color: var(--warning); white-space: nowrap; }
.nav-item { display: flex; align-items: center; gap: 9px; padding: 7px 8px; }
.nav-icon {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--soft);
  color: var(--text3);
}
.nav-icon .icon { width: 15px; height: 15px; }
.nav-item.active .nav-icon { background: var(--primary-soft); color: var(--primary-active); }
.nav-item .side-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.nav-meta { font-size: 11px; color: var(--text4); white-space: nowrap; }
.nav-meta.warn { color: var(--warning); }
.nav-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
.nav-dot.on { background: var(--primary); }
.nav-dot.off { background: #cfd4da; }
.nav-dot.stale { background: #f0a020; }
.nav-lock { width: 13px; height: 13px; color: var(--text4); flex-shrink: 0; }
.nav-foot {
  margin-top: 10px;
  padding: 10px 8px 2px;
  border-top: 1px solid var(--border2);
  font-size: 11px;
  color: var(--text4);
}

/* ============ 右栏详情 ============ */
.features-detail {
  padding: 6px 20px 0;
  display: flex;
  flex-direction: column;
  /* 短面板也把工作区撑到一屏，保存条落到底部而不是悬在内容下面 */
  min-height: calc(100vh - 170px);
}
.detail-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  background: #fff;
  /* 负边距铺满面板内边距，让底部分隔线横贯整个面板 */
  margin: 0 -20px 4px;
  padding: 15px 20px 14px;
  border-bottom: 1px solid var(--border2);
}
.detail-icon {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--primary-soft);
  color: var(--primary-active);
}
.detail-icon .icon { width: 17px; height: 17px; }
.detail-title { flex: 1; min-width: 0; padding-top: 1px; }
.detail-title h2 { margin: 0; font-size: 15px; font-weight: 650; line-height: 1.35; }
.detail-title p { margin: 3px 0 0; font-size: 12px; color: var(--text3); line-height: 1.5; }
.detail-action { display: flex; align-items: center; gap: 8px; flex-shrink: 0; padding-top: 3px; }
.count-chip {
  font-size: 12px;
  color: var(--text3);
  background: var(--soft);
  border: 1px solid var(--border2);
  border-radius: 6px;
  padding: 2px 8px;
  white-space: nowrap;
}

/* 前置条件 */
.prereq {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 12px;
  padding: 9px 12px;
  font-size: 12px;
  color: var(--text2);
  background: var(--soft);
  border: 1px solid var(--border2);
  border-radius: 8px;
}
.prereq.stale { color: #9a6700; background: #fffaf0; border-color: #fde3b0; }
.prereq-text { flex: 1; min-width: 200px; line-height: 1.6; }

/* 面板与分节 */
.panels { padding: 10px 0 20px 0; }
.panel { padding-top: 2px; }
.sec-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 18px 0 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text3);
}
.panel > .sec-title:first-of-type { margin-top: 2px; }

/* 设置行：左标签 + 右控件（与站点配置一致：行间不加分隔线，靠留白分组） */
.setting-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 6px 0;
}
.setting-label {
  width: 110px;
  flex-shrink: 0;
  text-align: right;
  font-size: 13px;
  color: var(--text2);
  line-height: 1.4;
}
.setting-control { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.setting-control :deep(.n-input) { flex: 1; min-width: 0; }
.setting-control .hint { margin: 0; }
/* 页脚链接行：文字 / 链接+选页面 / 删除 三段，链接段内部再分输入框与按钮 */
.footer-link-input { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
.footer-link-input > :deep(.n-input) { flex: 1; min-width: 0; }
.footer-link-hint { padding: 2px 0 6px 124px; }
@media (max-width: 720px) {
  .footer-link-hint { padding-left: 0; }
}
.setting-block { display: flex; flex-direction: column; gap: 6px; padding: 6px 0 10px; }
.setting-block .setting-label { width: auto; text-align: left; }
/* 简介来源提示：说明留空时自动复用站点描述，并提供一键填入 */
.llms-intro-source { display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
.llms-intro-source .hint { margin: 0; }
/* robots.txt 编辑器：等宽字体，规则行对齐更易读 */
.robots-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.robots-editor :deep(.n-input__textarea-el) {
  font-family: ui-monospace, SFMono-Regular, Consolas, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.6;
}

/* 未启用说明 */
.pre-enable {
  padding: 14px 16px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  background: var(--soft);
  font-size: 12px;
  line-height: 1.7;
  color: var(--text3);
}
.pre-enable strong { display: block; margin-bottom: 4px; font-size: 13px; font-weight: 600; color: var(--text2); }
.pre-enable p { margin: 0; }
.pre-enable code {
  font-size: 11px;
  background: var(--soft);
  border: 1px solid var(--border2);
  border-radius: 3px;
  padding: 1px 4px;
}

.inline-note {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding: 8px 12px;
  font-size: 12px;
  line-height: 1.6;
  color: #9a6700;
  background: #fffaf0;
  border: 1px solid #fde3b0;
  border-radius: 8px;
}
.inline-note.robots-note { color: var(--text3); background: var(--soft); border-color: var(--border2); }
.inline-note code {
  font-size: 11px;
  padding: 1px 4px;
  border: 1px solid var(--border2);
  border-radius: 3px;
  background: #fff;
}

/* 页脚 */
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
  flex-shrink: 0;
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
  margin: 8px 0 0 124px;
}
.beian-preview-label { font-size: 11px; color: var(--text4); }
.beian-line { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text2); }
.beian-line img { height: 20px; width: auto; }

/* 广告位 */
.ad-item-card { border: 1px solid var(--border2); border-radius: 8px; padding: 10px; margin-bottom: 10px; }
.ad-item-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.ad-item-index { font-size: 12px; font-weight: 600; color: var(--text2); }
.ad-item-grid { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 12px; }
.ad-image-col { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.ad-image-tile { width: 96px; height: 64px; }
.ad-fields { display: flex; flex-direction: column; gap: 8px; }
.ad-fields .hint { margin: 0; }

/* 保存条：随页面滚动，靠 margin-top:auto 落到面板底部 */
.detail-save {
  padding: 12px 20px 14px;
  background: #fff;
  border-top: 1px solid var(--border2);
}
.detail-save :deep(.form-actions) { margin-top: 0; }

/* 嵌套的首页区块卡片降低一层视觉重量，避免与详情面板「双卡片」 */
.features-detail :deep(.card) { box-shadow: none; border-color: var(--border2); }

@media (max-width: 900px) {
  .features-mobile-nav { display: block; margin-bottom: 12px; }
  .features-nav { display: none; }
  .features-detail { padding: 8px 16px 0; min-height: 0; }
  .detail-head {
    margin: 0 -16px 4px;
    padding: 12px 16px;
  }
  .detail-save {
    padding: 12px 16px;
  }
  .beian-preview { margin-left: 0; }
  .ad-item-grid { grid-template-columns: 1fr; }
}
</style>
