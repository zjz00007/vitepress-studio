<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NDynamicInput, NForm, NFormItem, NGi, NGrid, NInput, NInputNumber, NSelect, NSwitch, createDiscreteApi } from 'naive-ui'
import { themeConfig, markDirty, useStudio } from '../store'
import { api } from '../api'
import { rebaseShareUrls, replaceSlot } from '../lib/headSlots'
import ImageManagerModal from '../components/ImageManagerModal.vue'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'
import HeadEditor from '../components/HeadEditor.vue'
import type { HeadConfig, LastUpdatedOptions, LocalSearchTranslations, SocialLink } from '../../../shared/types'

const { message } = createDiscreteApi(['message'])

const studio = useStudio()
const tc = themeConfig

function ensureFooter() {
  if (!tc().footer) tc().footer = {}
  return tc().footer!
}
function ensureEditLink() {
  if (tc().editLink === undefined) tc().editLink = {}
  return tc().editLink!
}
function ensureOutline() {
  const cur = tc().outline
  if (!cur || typeof cur !== 'object') tc().outline = {}
  return tc().outline!
}
function ensureSocial() {
  if (!tc().socialLinks) tc().socialLinks = []
  return tc().socialLinks!
}
/** lastUpdated 在 1.6.4 主题配置里是对象 */
function ensureLastUpdated(): LastUpdatedOptions {
  if (!tc().lastUpdated || typeof tc().lastUpdated !== 'object') tc().lastUpdated = {}
  return tc().lastUpdated
}

// ---------- 基础信息：标题后缀 / 导航标题 ----------
function titleTemplateValue(): string {
  return typeof studio.config.titleTemplate === 'string' ? studio.config.titleTemplate : ''
}
function onTitleTemplate(v: string): void {
  studio.config.titleTemplate = v.trim() ? v : undefined
  markDirty()
}
function onTitleTemplateDisable(off: boolean): void {
  studio.config.titleTemplate = off ? false : undefined
  markDirty()
}
function siteTitleValue(): string {
  return typeof tc().siteTitle === 'string' ? tc().siteTitle : ''
}
function onSiteTitle(v: string): void {
  tc().siteTitle = v.trim() ? v : undefined
  markDirty()
}
function onSiteTitleHide(hide: boolean): void {
  tc().siteTitle = hide ? false : undefined
  markDirty()
}

// ---------- 深色模式 / 更新时间 ----------
const appearanceOptions = [
  { label: '跟随系统（用户可切换）', value: 'auto' },
  { label: '默认深色（用户可切换）', value: 'dark' },
  { label: '强制深色（不可切换）', value: 'force-dark' },
  { label: '强制跟随系统（不可切换）', value: 'force-auto' },
  { label: '关闭深色模式', value: 'off' }
]
function appearanceValue(): string {
  const v = studio.config.appearance
  if (v === false) return 'off'
  if (v === 'dark' || v === 'force-dark' || v === 'force-auto') return v
  return 'auto'
}
function onAppearance(v: string): void {
  studio.config.appearance = v === 'auto' ? true : v === 'off' ? false : (v as 'dark' | 'force-dark' | 'force-auto')
  markDirty()
}
function onLastUpdated(on: boolean): void {
  studio.config.lastUpdated = on
  if (on) applyLocalePreset(true)
  markDirty()
}

// ---------- SEO 增强（features，仅托管模式生效：包装文件内置运行时读取该字段） ----------
function ensureFeatures() {
  if (!studio.config.features) studio.config.features = {}
  return studio.config.features
}
function managedOk(): boolean {
  return studio.attachMode === 'managed'
}
function llmsEnabled(): boolean {
  return studio.config.features?.llms?.enabled === true
}
function onLlmsToggle(on: boolean): void {
  ensureFeatures().llms = { ...ensureFeatures().llms, enabled: on }
  markDirty()
}
function onLlmsIntro(v: string): void {
  ensureFeatures().llms = { ...ensureFeatures().llms, intro: v.trim() || undefined }
  markDirty()
}
function seoFlag(key: 'perPageMeta' | 'autoDescription'): boolean {
  return studio.config.features?.seo?.[key] === true
}
function onSeoToggle(key: 'perPageMeta' | 'autoDescription', on: boolean): void {
  ensureFeatures().seo = { ...ensureFeatures().seo, [key]: on }
  markDirty()
}
function sitemapEnabled(): boolean {
  return studio.config.features?.sitemap?.enabled === true
}
function onSitemapToggle(on: boolean): void {
  ensureFeatures().sitemap = { ...ensureFeatures().sitemap, enabled: on }
  markDirty()
}
function onLastmodToggle(on: boolean): void {
  ensureFeatures().sitemap = { ...ensureFeatures().sitemap, lastmodFromFile: on }
  markDirty()
}

// ---------- 路由与构建 ----------
const ignoreOptions = [
  { label: '检查并阻断构建（默认）', value: 'strict' },
  { label: '忽略全部失效链接', value: 'all' },
  { label: '只忽略 localhost 链接', value: 'localhost' },
  { label: '自定义忽略列表', value: 'custom' }
]
function ignoreMode(): string {
  const v = studio.config.ignoreDeadLinks
  if (v === true) return 'all'
  if (v === 'localhostLinks') return 'localhost'
  if (Array.isArray(v)) return 'custom'
  return 'strict'
}
function onIgnoreMode(v: string): void {
  if (v === 'all') studio.config.ignoreDeadLinks = true
  else if (v === 'localhost') studio.config.ignoreDeadLinks = 'localhostLinks'
  else if (v === 'custom') studio.config.ignoreDeadLinks = []
  else studio.config.ignoreDeadLinks = undefined
  markDirty()
}

/** 关键词：读写 head 里的 meta[name=keywords]，唯一编辑入口在基础信息卡 */
function headList(): HeadConfig[] {
  return Array.isArray(studio.config.head) ? studio.config.head : []
}
function keywordsValue(): string {
  const e = headList().find(
    (x) => String(x[0] ?? '').toLowerCase() === 'meta' && String((x[1] as Record<string, string>).name ?? '') === 'keywords'
  )
  return e ? String((e[1] as Record<string, string>).content ?? '') : ''
}
function onKeywordsInput(v: string): void {
  const content = v.trim()
  studio.config.head = replaceSlot(headList(), 'keywords', content ? [['meta', { name: 'keywords', content }]] : [])
  markDirty()
}
function ignoreText(): string {
  const v = studio.config.ignoreDeadLinks
  return Array.isArray(v) ? v.join('\n') : ''
}
function onIgnoreText(v: string): void {
  studio.config.ignoreDeadLinks = v.split('\n').map((s) => s.trim()).filter(Boolean)
  markDirty()
}

// ---------- 布局：目录栏 / 大纲 / 外链图标 ----------
function asideValue(): string {
  const v = tc().aside
  if (v === false) return 'false'
  if (v === 'left') return 'left'
  return 'true'
}
function onAside(v: string): void {
  if (v === 'true') tc().aside = undefined
  else tc().aside = v === 'false' ? false : 'left'
  markDirty()
}

const themeOutlineOptions = [
  { label: '默认（2 级）', value: 'default' },
  { label: '单级标题', value: 'single' },
  { label: '标题区间', value: 'range' },
  { label: 'deep（全部层级）', value: 'deep' }
]
function themeOutlineMode(): string {
  const v = tc().outline?.level
  if (v === 'deep') return 'deep'
  if (Array.isArray(v)) return 'range'
  if (typeof v === 'number') return 'single'
  return 'default'
}
function themeOutlineSingle(): number {
  const v = tc().outline?.level
  return typeof v === 'number' ? v : 2
}
function themeOutlineRange(): [number, number] {
  const v = tc().outline?.level
  if (Array.isArray(v) && v.length === 2) return [Number(v[0]) || 2, Number(v[1]) || 3]
  return [2, 3]
}
function setThemeOutlineMode(mode: string): void {
  const outline = ensureOutline()
  if (mode === 'default') delete outline.level
  else if (mode === 'deep') outline.level = 'deep'
  else if (mode === 'single') outline.level = themeOutlineSingle() || 2
  else outline.level = themeOutlineRange()
  markDirty()
}
function setThemeOutlineSingle(v: number | null): void {
  ensureOutline().level = v ?? 2
  markDirty()
}
function setThemeOutlineRange(index: 0 | 1, v: number | null): void {
  const cur = themeOutlineRange()
  cur[index] = v ?? cur[index]
  ensureOutline().level = cur
  markDirty()
}

const langOptions = [
  { label: '简体中文', value: 'zh-CN' },
  { label: '繁体中文', value: 'zh-TW' },
  { label: '英文（English）', value: 'en' }
]

const socialIconOptions = [
  'github', 'gitlab', 'bitbucket', 'twitter', 'x', 'linkedin', 'youtube',
  'facebook', 'instagram', 'discord', 'slack', 'reddit', 'mastodon', 'zhifubao', 'alipay'
].map((v) => ({ label: v, value: v }))
socialIconOptions.push({ label: '自定义 SVG', value: '__custom' })

function socialIconName(link: SocialLink): string {
  return typeof link.icon === 'string' ? link.icon : '__custom'
}
function onSocialIcon(link: SocialLink, v: string): void {
  link.icon = v === '__custom' ? { svg: '' } : v
  markDirty()
}
function socialSvg(link: SocialLink): string {
  return typeof link.icon === 'object' && link.icon ? link.icon.svg : ''
}
function onSocialSvg(link: SocialLink, v: string): void {
  link.icon = { svg: v }
  markDirty()
}

const searchEnabled = (): boolean => tc().search !== undefined && tc().search !== false

function onSearchToggle(on: boolean): void {
  tc().search = on ? { provider: 'local', options: {} } : false
  if (on) applyLocalePreset(true)
  markDirty()
}

function onSearchProvider(provider: 'local' | 'algolia'): void {
  tc().search = provider === 'local'
    ? { provider, options: {} }
    : { provider, options: { appId: '', apiKey: '', indexName: '' } }
  if (provider === 'local') applyLocalePreset(true)
  markDirty()
}

function onEditLinkToggle(on: boolean): void {
  tc().editLink = on ? {} : false
  if (on) applyLocalePreset(true)
  markDirty()
}

function ensureSearch() {
  if (tc().search === false || tc().search === undefined) tc().search = { provider: 'local', options: {} }
  return tc().search
}

/** Algolia 参数在 1.6.4 必须位于 search.options 下 */
function ensureAlgoliaOptions() {
  const search = ensureSearch()
  if (!search.options) search.options = {}
  return search.options
}

function fmtBase(v: string): void {
  // base 必须以 / 开头结尾（根路径为 '/'）
  if (!v) {
    studio.config.base = '/'
  } else {
    let b = v.trim()
    if (!b.startsWith('/')) b = '/' + b
    if (!b.endsWith('/')) b = b + '/'
    studio.config.base = b
  }
  markDirty()
}

function onSocialUpdate(list: SocialLink[]): void {
  tc().socialLinks = list
  markDirty()
}

// ---------- 界面文案（内部自动维护，不暴露给用户） ----------
// VitePress 默认主题的内置文案不会随 lang 翻译，这里按语言内置全套文案，
// 选择语言时自动写入 themeConfig，用户只需保存，无需手动填写。

/** lang 对应的推荐内置文案。键支持分组：outline.* / docFooter.* / editLink.* / notFound.* */
const localeTextPresets: Record<string, Record<string, string>> = {
  'zh-CN': {
    'outline.label': '页面导航',
    'docFooter.prev': '上一页',
    'docFooter.next': '下一页',
    'editLink.text': '在 GitHub 上编辑此页',
    'lastUpdated.text': '上次更新',
    darkModeSwitchLabel: '主题',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
    sidebarMenuLabel: '菜单',
    returnToTopLabel: '回到顶部',
    'notFound.title': '页面未找到',
    'notFound.quote': '但如果你不改变方向，继续寻找，也许最终会到达你想去的地方。',
    'notFound.linkLabel': '返回首页',
    'notFound.linkText': '带我回家'
  },
  'zh-TW': {
    'outline.label': '頁面導航',
    'docFooter.prev': '上一頁',
    'docFooter.next': '下一頁',
    'editLink.text': '在 GitHub 上編輯此頁',
    'lastUpdated.text': '上次更新',
    darkModeSwitchLabel: '主題',
    lightModeSwitchTitle: '切換到淺色模式',
    darkModeSwitchTitle: '切換到深色模式',
    sidebarMenuLabel: '選單',
    returnToTopLabel: '回到頂部',
    'notFound.title': '頁面未找到',
    'notFound.quote': '但如果你不改變方向，繼續尋找，也許最終會到達你想去的地方。',
    'notFound.linkLabel': '返回首頁',
    'notFound.linkText': '帶我回家'
  },
  en: {
    'outline.label': 'On this page',
    'docFooter.prev': 'Previous page',
    'docFooter.next': 'Next page',
    'editLink.text': 'Edit this page',
    'lastUpdated.text': 'Last updated',
    darkModeSwitchLabel: 'Theme',
    lightModeSwitchTitle: 'Switch to light theme',
    darkModeSwitchTitle: 'Switch to dark theme',
    sidebarMenuLabel: 'Menu',
    returnToTopLabel: 'Return to top',
    'notFound.title': 'PAGE NOT FOUND',
    'notFound.quote': "But if you don't change your direction, and if you keep looking, you may end up where you are heading.",
    'notFound.linkLabel': 'go to home',
    'notFound.linkText': 'Take me home'
  },
}

/** 本地搜索文案预设；localeIndex 单语言站点固定为 root */
const searchTextPresets: Record<string, LocalSearchTranslations> = {
  'zh-CN': {
    button: { buttonText: '搜索', buttonAriaLabel: '搜索' },
    modal: {
      displayDetails: '显示详细列表',
      resetButtonTitle: '重置搜索',
      backButtonTitle: '关闭搜索',
      noResultsText: '没有找到相关结果',
      footer: {
        selectText: '选择',
        selectKeyAriaLabel: '回车键',
        navigateText: '切换',
        navigateUpKeyAriaLabel: '上方向键',
        navigateDownKeyAriaLabel: '下方向键',
        closeText: '关闭',
        closeKeyAriaLabel: 'Esc 键'
      }
    }
  },
  'zh-TW': {
    button: { buttonText: '搜尋', buttonAriaLabel: '搜尋' },
    modal: {
      displayDetails: '顯示詳細清單',
      resetButtonTitle: '重設搜尋',
      backButtonTitle: '關閉搜尋',
      noResultsText: '沒有找到相關結果',
      footer: {
        selectText: '選擇',
        selectKeyAriaLabel: 'Enter 鍵',
        navigateText: '切換',
        navigateUpKeyAriaLabel: '上方向鍵',
        navigateDownKeyAriaLabel: '下方向鍵',
        closeText: '關閉',
        closeKeyAriaLabel: 'Esc 鍵'
      }
    }
  },
  en: {
    button: { buttonText: 'Search', buttonAriaLabel: 'Search' },
    modal: {
      displayDetails: 'Display detailed list',
      resetButtonTitle: 'Reset search',
      backButtonTitle: 'Close search',
      noResultsText: 'No results for',
      footer: {
        selectText: 'to select',
        selectKeyAriaLabel: 'enter',
        navigateText: 'to navigate',
        navigateUpKeyAriaLabel: 'up arrow',
        navigateDownKeyAriaLabel: 'down arrow',
        closeText: 'to close',
        closeKeyAriaLabel: 'escape'
      }
    }
  },
}

function ensureDocFooter() {
  if (!tc().docFooter) tc().docFooter = {}
  return tc().docFooter!
}
function ensureNotFound() {
  if (!tc().notFound) tc().notFound = {}
  return tc().notFound!
}

/** 读取点分隔路径的文案；editLink 未启用时不创建（避免误开启） */
function getLocaleText(path: string): string | undefined {
  const dot = path.indexOf('.')
  if (dot > -1) {
    const group = path.slice(0, dot)
    const key = path.slice(dot + 1)
    if (group === 'outline') return tc().outline?.[key as 'label']
    if (group === 'docFooter') {
      const v = tc().docFooter?.[key as 'prev' | 'next']
      return typeof v === 'string' ? v : undefined
    }
    if (group === 'notFound') return tc().notFound?.[key as 'title']
    if (group === 'lastUpdated') return tc().lastUpdated?.[key as 'text']
    if (group === 'editLink') {
      const el = tc().editLink
      return el && typeof el === 'object' ? el[key as 'text'] : undefined
    }
  }
  return (tc() as unknown as Record<string, string | undefined>)[path]
}

function setLocaleText(path: string, value: string): void {
  const dot = path.indexOf('.')
  if (dot > -1) {
    const group = path.slice(0, dot)
    const key = path.slice(dot + 1)
    if (group === 'outline') ensureOutline()[key as 'label'] = value
    else if (group === 'docFooter') ensureDocFooter()[key as 'prev' | 'next'] = value
    else if (group === 'notFound') ensureNotFound()[key as 'title'] = value
    else if (group === 'lastUpdated') ensureLastUpdated()[key as 'text'] = value
    else if (group === 'editLink') {
      const el = tc().editLink
      if (el && typeof el === 'object') (el as Record<string, string>)[key] = value
    }
  } else {
    ;(tc() as unknown as Record<string, string>)[path] = value
  }
}

/** 递归合并搜索文案；onlyEmpty=true 时只补空白项 */
function mergeTranslations(target: Record<string, unknown>, source: Record<string, unknown>, onlyEmpty: boolean): boolean {
  let changed = false
  for (const [k, v] of Object.entries(source)) {
    const cur = target[k]
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!cur || typeof cur !== 'object') target[k] = {}
      if (mergeTranslations(target[k] as Record<string, unknown>, v as Record<string, unknown>, onlyEmpty)) changed = true
    } else if (onlyEmpty ? !cur : cur !== v) {
      target[k] = v
      changed = true
    }
  }
  return changed
}

/** 写入用：确保本地搜索文案对象存在 */
function ensureSearchTrans(): LocalSearchTranslations {
  const search = tc().search
  if (!search || search === false || search.provider !== 'local') return {}
  const options = (search.options ??= {})
  const locales = (options.locales ??= {})
  const root = (locales.root ??= {})
  return (root.translations ??= {})
}

const langLabels: Record<string, string> = { 'zh-CN': '简体中文', 'zh-TW': '繁体中文', en: '英文' }

/**
 * 按当前语言内置文案填充 themeConfig。用户无需手动填写任何文案字段。
 * onlyEmpty=true 用于进入页面 / 开启功能时补空白；false 用于切换语言时整体替换。
 */
function applyLocalePreset(onlyEmpty = false): boolean {
  const lang = studio.config.lang ?? 'zh-CN'
  const preset = localeTextPresets[lang]
  if (!preset) return false
  let changed = false
  for (const [path, text] of Object.entries(preset)) {
    // themeConfig.lastUpdated 是对象；只有显式开启 app 级 lastUpdated 才写入，避免误开启
    if (path === 'lastUpdated.text' && studio.config.lastUpdated !== true) continue
    const current = getLocaleText(path)
    if (onlyEmpty && current) continue
    if (current === text) continue
    setLocaleText(path, text)
    changed = true
  }

  const search = tc().search
  if (searchTextPresets[lang] && search && search !== false && search.provider === 'local') {
    const target = ensureSearchTrans() as unknown as Record<string, unknown>
    if (mergeTranslations(target, searchTextPresets[lang] as unknown as Record<string, unknown>, onlyEmpty)) changed = true
  }

  if (changed) markDirty()
  return changed
}

/** 切换默认语言：系统自动替换全部内置界面文案 */
function onLangChange(v: string): void {
  studio.config.lang = v
  applyLocalePreset(false)
  markDirty()
  message.success(`已切换为${langLabels[v] ?? v}，界面文案已自动设置，点底部「保存」生效`)
}

// 进入页面时补齐历史配置里缺失的文案（不覆盖已有值），避免"选了中文却还是英文"
onMounted(() => { applyLocalePreset(true) })

// ---------- Logo：从图片库选择 / 上传 ----------

const logoPickerShow = ref(false)
const logoPickerTarget = ref<'light' | 'dark'>('light')

function logoLight(): string {
  const logo = tc().logo
  if (!logo) return ''
  if (typeof logo === 'string') return logo
  return 'light' in logo ? logo.light : logo.src
}
function logoDark(): string {
  const logo = tc().logo
  return logo && typeof logo === 'object' && 'light' in logo ? logo.dark : ''
}
function logoAlt(): string {
  const logo = tc().logo
  return logo && typeof logo === 'object' ? logo.alt ?? '' : ''
}
function setLogo(light: string, dark = '', alt = ''): void {
  if (!light && !dark) {
    tc().logo = undefined
    return
  }
  if (dark) tc().logo = { light: light || dark, dark, ...(alt ? { alt } : {}) }
  else if (alt) tc().logo = { src: light, alt }
  else tc().logo = light
}
function openLogoPicker(target: 'light' | 'dark'): void {
  logoPickerTarget.value = target
  logoPickerShow.value = true
}
function onLogoPicked(url: string): void {
  if (logoPickerTarget.value === 'dark') setLogo(logoLight(), url, logoAlt())
  else setLogo(url, logoDark(), logoAlt())
  markDirty()
}
/** 站点引用路径（/images/x.png）→ 缩略图地址（public/images/x.png） */
function logoThumb(src = logoLight()): string | null {
  if (!src || !src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
}
function clearLogo(): void {
  tc().logo = undefined
  markDirty()
}
function clearDarkLogo(): void {
  setLogo(logoLight(), '', logoAlt())
  markDirty()
}

// ---------- 站点网址（全站基础信息：分享图绝对地址等处直接取它） ----------

const siteUrlDraft = ref(studio.config.siteUrl ?? '')
watch(
  () => studio.config.siteUrl,
  (v) => {
    siteUrlDraft.value = v ?? ''
  }
)
/** 失焦才落盘；域名一改，已写入的分享地址前缀同步跟着改 */
function commitSiteUrl(): void {
  const next = siteUrlDraft.value.trim().replace(/\/+$/, '')
  const prev = (studio.config.siteUrl ?? '').trim().replace(/\/+$/, '')
  if (next === prev) {
    siteUrlDraft.value = next
    return
  }
  studio.config.siteUrl = next || undefined
  if (Array.isArray(studio.config.head)) {
    studio.config.head = rebaseShareUrls(studio.config.head, prev, next)
  }
  markDirty()
}

// ---------- 分组锚点导航（页面较长，用 sticky 导航代替 tab：不隐藏内容、关联项同屏） ----------

const sections = [
  { key: 'basic', label: '基础信息' },
  { key: 'head', label: '页面头部' },
  { key: 'features', label: '功能开关' },
  { key: 'seo', label: 'SEO 增强' },
  { key: 'layout', label: '布局与导航' },
  { key: 'route', label: '路由与构建' },
  { key: 'search', label: '搜索' },
  { key: 'social', label: '社交链接' },
  { key: 'editlink', label: '编辑链接' },
  { key: 'footer', label: '页脚' }
]
const activeSection = ref('basic')

function scrollToSection(key: string): void {
  const el = document.getElementById(`sec-${key}`)
  if (!el) return
  activeSection.value = key
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

let scrollEl: HTMLElement | null = null
let rafId = 0
function measureSection(): void {
  rafId = 0
  if (!scrollEl) return
  // 导航条自身约 45px 高，判定线放在它下沿
  const line = scrollEl.getBoundingClientRect().top + 64
  let current = sections[0].key
  for (const s of sections) {
    const el = document.getElementById(`sec-${s.key}`)
    if (el && el.getBoundingClientRect().top <= line) current = s.key
  }
  activeSection.value = current
}
function onMainScroll(): void {
  if (rafId) return
  rafId = requestAnimationFrame(measureSection)
}
onMounted(() => {
  scrollEl = document.getElementById('main')
  scrollEl?.addEventListener('scroll', onMainScroll, { passive: true })
  measureSection()
})
onBeforeUnmount(() => {
  scrollEl?.removeEventListener('scroll', onMainScroll)
  if (rafId) cancelAnimationFrame(rafId)
})
</script>

<template>
  <div>
    <nav class="group-nav" aria-label="配置分组">
      <button
        v-for="s in sections"
        :key="s.key"
        type="button"
        class="group-chip"
        :class="{ active: activeSection === s.key }"
        @click="scrollToSection(s.key)"
      >
        {{ s.label }}
      </button>
    </nav>

    <div id="sec-basic" class="card sec">
      <div class="card-title">基础信息 <span class="card-sub">来自 studio.config.json，经底部「保存」确认落盘</span></div>
      <NForm label-placement="left" label-align="right" label-width="110px">
        <NFormItem label="站点标题">
          <div class="field-limited">
            <NInput
              :value="studio.config.title ?? ''"
              placeholder="用于浏览器标签页和默认导航文字"
              @update:value="(v: string) => { studio.config.title = v; markDirty() }"
            />
          </div>
        </NFormItem>
        <NFormItem label="站点网址">
          <div class="field-with-note">
            <NInput
              v-model:value="siteUrlDraft"
              placeholder="https://example.com"
              @blur="commitSiteUrl"
            />
            <span class="field-note">域名</span>
          </div>
        </NFormItem>
        <NFormItem label="标题后缀">
          <div class="field-with-note">
            <NInput
              :value="titleTemplateValue()"
              :disabled="studio.config.titleTemplate === false"
              placeholder="留空使用默认：页面标题 | 站点标题"
              @update:value="onTitleTemplate"
            />
            <span class="field-note inline-switch">
              <NSwitch size="small" :value="studio.config.titleTemplate === false" @update:value="onTitleTemplateDisable" />
              禁用后缀
            </span>
          </div>
        </NFormItem>
        <NFormItem label="导航标题">
          <div class="field-with-note">
            <NInput
              :value="siteTitleValue()"
              :disabled="tc().siteTitle === false"
              placeholder="留空显示站点标题；填写后覆盖它"
              @update:value="onSiteTitle"
            />
            <span class="field-note inline-switch">
              <NSwitch size="small" :value="tc().siteTitle === false" @update:value="onSiteTitleHide" />
              隐藏文字
            </span>
          </div>
        </NFormItem>
        <NFormItem label="默认语言">
          <div class="field-limited lang-field">
            <NSelect :value="studio.config.lang ?? 'zh-CN'" :options="langOptions" @update:value="onLangChange" />
          </div>
        </NFormItem>
        <NFormItem label="站点描述">
          <NInput
            :value="studio.config.description ?? ''"
            type="textarea"
            :rows="2"
            placeholder="用于 SEO 的 meta description"
            @update:value="(v: string) => { studio.config.description = v; markDirty() }"
          />
        </NFormItem>
        <NFormItem label="关键词">
          <div class="field-with-note">
            <NInput
              :value="keywordsValue()"
              placeholder="vitepress, 静态站点, 文档"
              @update:value="onKeywordsInput"
            />
            <span class="field-note">英文逗号分隔，Google、百度等搜索引擎已明确不再把 keywords 当作排名依据。</span>
          </div>
        </NFormItem>
        <NFormItem label="部署路径 base">
          <div class="field-with-note">
            <NInput :value="studio.config.base ?? '/'" placeholder="/" @update:value="fmtBase" />
            <span class="field-note">以 / 开头并以 / 结尾，根路径填 /</span>
          </div>
        </NFormItem>
        <NFormItem label="站点 Logo">
          <div class="logo-field">
            <div class="logo-slots">
              <div class="logo-slot">
                <span class="logo-slot-label">浅色</span>
                <div class="upload-tile-wrap">
                  <button
                    type="button"
                    class="upload-tile"
                    :class="{ filled: !!logoThumb() }"
                    title="点击从图片库选择浅色 Logo"
                    @click="openLogoPicker('light')"
                  >
                    <img v-if="logoThumb()" :src="logoThumb()!" alt="站点 Logo" />
                    <svg v-else viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.6">
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <circle cx="8.5" cy="9.5" r="1.6" />
                      <path d="M4 17l5-5 3.5 3.5L16 12l4 5" />
                    </svg>
                  </button>
                  <button
                    v-if="tc().logo"
                    type="button"
                    class="upload-tile-remove"
                    title="清除 Logo"
                    @click="clearLogo"
                  >
                    ×
                  </button>
                </div>
              </div>
              <div class="logo-slot">
                <span class="logo-slot-label">深色（可选）</span>
                <div class="upload-tile-wrap">
                  <button
                    type="button"
                    class="upload-tile"
                    :class="{ filled: !!logoThumb(logoDark()) }"
                    title="点击从图片库选择深色 Logo"
                    @click="openLogoPicker('dark')"
                  >
                    <img v-if="logoThumb(logoDark())" :src="logoThumb(logoDark())!" alt="深色模式 Logo" />
                    <svg v-else viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.6">
                      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
                    </svg>
                  </button>
                  <button
                    v-if="logoDark()"
                    type="button"
                    class="upload-tile-remove"
                    title="清除深色 Logo"
                    @click="clearDarkLogo"
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
            <div class="logo-field-text">
              <div v-if="!logoLight()" class="hint">未设置 Logo，将使用站点标题文字</div>
            </div>
          </div>
        </NFormItem>
      </NForm>
    </div>

    <div id="sec-head" class="card sec">
      <div class="card-title">页面头部（Head） <span class="card-sub">图标 / 分享图片 / 统计脚本</span></div>
      <HeadEditor />
    </div>

    <div id="sec-features" class="card sec">
      <div class="card-title">功能开关</div>
      <!-- 与「编辑此页链接」一致：NFormItem 左标签 + blank 区内放开关 -->
      <NForm label-placement="left" label-align="right" label-width="110px">
        <NFormItem label="深色模式">
          <div class="field-limited lang-field">
            <NSelect :value="appearanceValue()" :options="appearanceOptions" @update:value="onAppearance" />
          </div>
        </NFormItem>
        <NFormItem label="最后更新时间">
          <div class="search-switch-field">
            <NSwitch :value="studio.config.lastUpdated === true" @update:value="onLastUpdated" />
            <span class="hint">按 Git 提交时间显示；关闭后不显示</span>
          </div>
        </NFormItem>
      </NForm>
    </div>

    <div id="sec-seo" class="card sec">
      <div class="card-title">SEO 增强 <span class="card-sub">llms.txt / canonical / sitemap，构建时由托管包装自动实现</span></div>
      <div v-if="!managedOk()" class="hint" style="margin-bottom: 12px">
        此功能依赖托管模式的包装配置注入构建钩子，请先在「项目概览 → 接入方式」启用托管。
      </div>
      <NForm label-placement="left" label-align="right" label-width="110px">
        <NFormItem label="llms.txt">
          <div class="search-switch-field">
            <NSwitch :value="llmsEnabled()" :disabled="!managedOk()" @update:value="onLlmsToggle" />
            <span class="hint">构建结束生成 llms.txt，按栏目自动收录文章（GEO：供 AI 搜索引擎引用）</span>
          </div>
        </NFormItem>
        <NFormItem v-if="llmsEnabled()" label="llms 简介">
          <NInput
            type="textarea"
            :rows="2"
            :value="studio.config.features?.llms?.intro ?? ''"
            placeholder="留空则使用站点描述"
            @update:value="onLlmsIntro"
          />
        </NFormItem>
        <NFormItem label="页面 canonical">
          <div class="search-switch-field">
            <NSwitch :value="seoFlag('perPageMeta')" :disabled="!managedOk()" @update:value="(v: boolean) => onSeoToggle('perPageMeta', v)" />
            <span class="hint">为每页补 canonical 与 og:url / og:title / og:description（需在基础信息填写站点网址）</span>
          </div>
        </NFormItem>
        <NFormItem label="自动摘要">
          <div class="search-switch-field">
            <NSwitch :value="seoFlag('autoDescription')" :disabled="!managedOk()" @update:value="(v: boolean) => onSeoToggle('autoDescription', v)" />
            <span class="hint">页面未写 description 时，自动提取正文首段（不改动文章文件）</span>
          </div>
        </NFormItem>
        <NFormItem label="sitemap.xml">
          <div class="search-switch-field">
            <NSwitch :value="sitemapEnabled()" :disabled="!managedOk()" @update:value="onSitemapToggle" />
            <span class="hint">构建时生成站点地图，hostname 使用站点网址</span>
          </div>
        </NFormItem>
        <NFormItem v-if="sitemapEnabled()" label="lastmod">
          <div class="search-switch-field">
            <NSwitch
              :value="studio.config.features?.sitemap?.lastmodFromFile === true"
              :disabled="!managedOk()"
              @update:value="onLastmodToggle"
            />
            <span class="hint">按源文件修改时间补全（无 Git 仓库时的兜底）</span>
          </div>
        </NFormItem>
      </NForm>
    </div>

    <div id="sec-layout" class="card sec">
      <div class="card-title">布局与导航</div>
      <NForm label-placement="left" label-align="right" label-width="110px">
        <NFormItem label="目录栏">
          <div class="field-limited lang-field">
            <NSelect
              :value="asideValue()"
              :options="[
                { label: '右侧（默认）', value: 'true' },
                { label: '隐藏', value: 'false' },
                { label: '左侧', value: 'left' }
              ]"
              @update:value="onAside"
            />
          </div>
        </NFormItem>
        <NFormItem label="页面大纲">
          <div class="field-limited outline-field">
            <NSelect
              :value="themeOutlineMode()"
              :options="themeOutlineOptions"
              style="width: 160px"
              @update:value="setThemeOutlineMode"
            />
            <NInputNumber
              v-if="themeOutlineMode() === 'single'"
              :value="themeOutlineSingle()"
              :min="1"
              :max="6"
              style="width: 90px"
              @update:value="setThemeOutlineSingle"
            />
            <template v-if="themeOutlineMode() === 'range'">
              <NInputNumber
                :value="themeOutlineRange()[0]"
                :min="1"
                :max="6"
                style="width: 80px"
                @update:value="(v: number | null) => setThemeOutlineRange(0, v)"
              />
              <span class="field-note">-</span>
              <NInputNumber
                :value="themeOutlineRange()[1]"
                :min="1"
                :max="6"
                style="width: 80px"
                @update:value="(v: number | null) => setThemeOutlineRange(1, v)"
              />
            </template>
          </div>
        </NFormItem>
        <NFormItem label="外链图标">
          <div class="search-switch-field">
            <NSwitch
              :value="tc().externalLinkIcon !== false"
              @update:value="(v: boolean) => { tc().externalLinkIcon = v; markDirty() }"
            />
            <span class="hint">正文中的外部链接显示 ↗ 图标</span>
          </div>
        </NFormItem>
      </NForm>
    </div>

    <div id="sec-route" class="card sec">
      <div class="card-title">路由与构建</div>
      <NForm label-placement="left" label-align="right" label-width="110px">
        <NFormItem label="简洁链接">
          <div class="search-switch-field">
            <NSwitch
              :value="studio.config.cleanUrls === true"
              @update:value="(v: boolean) => { studio.config.cleanUrls = v; markDirty() }"
            />
            <span class="hint">去掉 URL 末尾的 .html（需要托管平台支持）</span>
          </div>
        </NFormItem>
        <NFormItem label="失效链接">
          <div class="field-limited ignore-field">
            <NSelect :value="ignoreMode()" :options="ignoreOptions" @update:value="onIgnoreMode" />
            <NInput
              v-if="ignoreMode() === 'custom'"
              type="textarea"
              :rows="3"
              :value="ignoreText()"
              placeholder="每行一个路径或链接，如：&#10;/playground&#10;/repl/"
              @update:value="onIgnoreText"
            />
          </div>
        </NFormItem>
      </NForm>
    </div>

    <div id="sec-search" class="card sec">
      <div class="card-title">搜索</div>
      <NForm label-placement="left" label-align="right" label-width="110px">
        <NFormItem label="启用搜索">
          <div class="search-switch-field">
            <NSwitch :value="searchEnabled()" @update:value="onSearchToggle" />
            <span class="hint">开启后自动写入搜索文案，语言随站点配置同步</span>
          </div>
        </NFormItem>
      </NForm>
      <template v-if="searchEnabled()">
        <div class="search-provider-row mt16">
          <label class="search-provider-label">搜索提供方</label>
          <NSelect
            :value="ensureSearch().provider"
            :options="[
              { label: '本地离线搜索（推荐）', value: 'local' },
              { label: 'Algolia（DocSearch）', value: 'algolia' }
            ]"
            @update:value="(v: 'local' | 'algolia') => onSearchProvider(v)"
          />
        </div>
        <NForm v-if="ensureSearch().provider === 'algolia'" label-placement="left" label-align="right" label-width="110px" class="mt16">
          <NGrid :cols="2" :x-gap="16" :y-gap="12">
            <NGi><NFormItem label="App ID"><NInput :value="ensureAlgoliaOptions().appId ?? ''" @update:value="(v: string) => { ensureAlgoliaOptions().appId = v; markDirty() }" /></NFormItem></NGi>
            <NGi><NFormItem label="Index Name"><NInput :value="ensureAlgoliaOptions().indexName ?? ''" @update:value="(v: string) => { ensureAlgoliaOptions().indexName = v; markDirty() }" /></NFormItem></NGi>
            <NGi :span="2"><NFormItem label="API Key"><NInput :value="ensureAlgoliaOptions().apiKey ?? ''" @update:value="(v: string) => { ensureAlgoliaOptions().apiKey = v; markDirty() }" /></NFormItem></NGi>
          </NGrid>
        </NForm>
      </template>
    </div>

    <div id="sec-social" class="card sec">
      <div class="card-title">社交链接 <span class="card-sub">按平台填写主页地址，不需要可留空</span></div>
      <div class="social-link-head">
        <span>图标类型</span>
        <span>主页链接</span>
        <span>无障碍标签</span>
      </div>
      <NDynamicInput
        :value="ensureSocial()"
        :min="1"
        :onCreate="() => ({ icon: 'github', link: '' })"
        @update:value="onSocialUpdate"
      >
        <template #default="{ value }">
          <div class="social-link-row">
            <div class="social-link-main">
              <NSelect
                :value="socialIconName(value)"
                :options="socialIconOptions"
                @update:value="(v: string) => onSocialIcon(value, v)"
              />
              <NInput
                :value="value.link"
                placeholder="https://github.com/yourname"
                @update:value="(v: string) => { value.link = v; markDirty() }"
              />
              <NInput
                :value="value.ariaLabel ?? ''"
                placeholder="aria-label（可选）"
                @update:value="(v: string) => { value.ariaLabel = v || undefined; markDirty() }"
              />
            </div>
            <NInput
              v-if="socialIconName(value) === '__custom'"
              :value="socialSvg(value)"
              type="textarea"
              :rows="2"
              placeholder="粘贴完整 SVG，例如：<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'>...</svg>"
              @update:value="(v: string) => onSocialSvg(value, v)"
            />
          </div>
        </template>
      </NDynamicInput>
    </div>

    <div id="sec-editlink" class="card sec">
      <div class="card-title">编辑链接</div>
      <NForm label-placement="left" label-align="right" label-width="110px">
        <NFormItem label="编辑此页链接">
          <NSwitch :value="tc().editLink !== false && tc().editLink !== undefined" @update:value="onEditLinkToggle" />
        </NFormItem>
        <template v-if="tc().editLink !== false && tc().editLink !== undefined">
          <NFormItem label="链接模板">
            <NInput
              :value="ensureEditLink().pattern ?? ''"
              placeholder="https://github.com/user/repo/edit/main/docs/:path"
              @update:value="(v: string) => { ensureEditLink().pattern = v || undefined; markDirty() }"
            />
          </NFormItem>
        </template>
      </NForm>
    </div>

    <div id="sec-footer" class="card sec">
      <div class="card-title">页脚</div>
      <NForm label-placement="left" label-align="right" label-width="110px">
        <NFormItem label="页脚文案">
          <NInput :value="ensureFooter().message ?? ''" placeholder="如：Powered by VitePress" @update:value="(v: string) => { ensureFooter().message = v || undefined; markDirty() }" />
        </NFormItem>
        <NFormItem label="版权信息">
          <NInput :value="ensureFooter().copyright ?? ''" placeholder="如：© 2026 Your Name" @update:value="(v: string) => { ensureFooter().copyright = v || undefined; markDirty() }" />
        </NFormItem>
      </NForm>
    </div>

    <ConfigSaveBar />

    <ImageManagerModal v-model:show="logoPickerShow" @insert="onLogoPicked" />
  </div>
</template>

<style scoped>
/* 分组锚点导航：sticky 贴住主区顶部（主区 padding 15px，用负 margin 拉满整行） */
.group-nav {
  position: sticky;
  top: -15px;
  z-index: 20;
  display: flex;
  gap: 6px;
  margin: -15px -15px 14px;
  padding: 10px 15px;
  background: var(--bg);
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  scrollbar-width: none;
}
.group-nav::-webkit-scrollbar {
  display: none;
}
.group-chip {
  flex-shrink: 0;
  padding: 5px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: #fff;
  color: var(--text2);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: 0.15s;
}
.group-chip:hover {
  border-color: var(--primary);
  color: var(--primary-active);
}
.group-chip.active {
  background: var(--primary);
  border-color: var(--primary);
  color: #fff;
}
/* 滚动定位时给 sticky 导航让出高度 */
.sec {
  scroll-margin-top: 60px;
}

/* base 输入框 + 右侧说明，用满整行空间 */
.field-with-note {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
}
.field-with-note > :deep(.n-input) {
  flex: 1;
  min-width: 0;
  max-width: 320px;
}
.field-note {
  font-size: 12px;
  color: var(--text4);
}
.inline-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.mt6 {
  margin-top: 6px;
}
.ignore-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.outline-field {
  display: flex;
  align-items: center;
  gap: 8px;
}
/* 单行字段限制宽度，避免整行输入框过长 */
.field-limited {
  width: 100%;
  max-width: 520px;
}
.lang-field {
  max-width: 260px;
}

/* Logo：与首页主视觉图片一致的方形图片块 */
.logo-field {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  width: 100%;
}
.logo-slots {
  display: flex;
  gap: 14px;
  flex-shrink: 0;
}
.logo-slot {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.logo-slot-label {
  font-size: 12px;
  color: var(--text4);
}
.logo-field-text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text2);
}

/* 启用搜索：开关在 n-form-item-blank 起点，说明文字跟在右侧 */
.search-switch-field {
  display: flex;
  align-items: center;
  gap: 10px;
}
/* 社交链接：三列表头，自定义 SVG 时在下方展开 */
.social-link-head {
  display: grid;
  grid-template-columns: 140px minmax(0, 1fr) 200px;
  align-items: center;
  gap: 8px;
  padding: 0 38px 6px 0;
  font-size: 12px;
  color: var(--text3);
}
.social-link-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.social-link-main {
  display: grid;
  grid-template-columns: 140px minmax(0, 1fr) 200px;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.social-link-row :deep(.n-input),
.social-link-row :deep(.n-base-selection) {
  height: 34px;
}
.social-link-row :deep(textarea) {
  height: auto;
}
.social-link-row :deep(.n-input__input-el),
.social-link-row :deep(.n-base-selection-label) {
  font-size: 13px;
}
/* 提供方：标题在左、下拉在右，与上方表单标签对齐（label 110px 含 12px 右内边距，控件起点 = 110px，同 NFormItem） */
.search-provider-row {
  display: flex;
  align-items: center;
}
.search-provider-label {
  box-sizing: border-box;
  width: 110px;
  padding-right: 12px;
  flex-shrink: 0;
  text-align: right;
  font-size: 13px;
  font-weight: 500;
  color: var(--text2);
}
.search-provider-row > :deep(.n-base-selection) {
  flex: 1;
  min-width: 0;
  max-width: 320px;
}
</style>
