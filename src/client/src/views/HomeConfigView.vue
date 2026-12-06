<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { NButton, NEmpty, NInput, NSelect, NSwitch, createDiscreteApi } from 'naive-ui'
import PageSelectorModal from '../components/PageSelectorModal.vue'
import ImageManagerModal from '../components/ImageManagerModal.vue'
import { api } from '../api'

const MarkdownEditor = defineAsyncComponent(() => import('../components/MarkdownEditor.vue'))

const { message, dialog } = createDiscreteApi(['message', 'dialog'])

const HOME_FILE = 'index.md'

interface HeroAction {
  theme?: string
  text?: string
  link?: string
  target?: string
  rel?: string
  [k: string]: unknown
}
interface HeroImageObject {
  src?: string
  light?: string
  dark?: string
  alt?: string
  [k: string]: unknown
}
interface HeroData {
  name?: string
  text?: string
  tagline?: string
  image?: string | HeroImageObject
  actions?: HeroAction[]
  [k: string]: unknown
}
/** VitePress 支持对象形式的特性图标（渲染为 img） */
interface FeatureIconImage {
  src?: string
  light?: string
  dark?: string
  alt?: string
  width?: string
  height?: string
  wrap?: boolean
  [k: string]: unknown
}
interface FeatureItem {
  icon?: string | FeatureIconImage
  title?: string
  details?: string
  link?: string
  linkText?: string
  [k: string]: unknown
}

const mode = ref<'form' | 'raw'>('form')
const loading = ref(false)
const hash = ref('')
const rawContent = ref('')
const body = ref('')
const frontmatter = ref<Record<string, unknown>>({})
const isHome = ref(false)
const pickerVisible = ref(false)
const pickerTarget = ref<{ obj: Record<string, unknown>; key: string } | null>(null)
const imagePickerShow = ref(false)
const heroImageTarget = ref<'light' | 'dark'>('light')
const iconPickerShow = ref(false)
const iconTarget = ref<number | null>(null)
const iconPickerTarget = ref<'light' | 'dark'>('light')
const saving = ref(false)

const hero = ref<HeroData>({})
const features = ref<FeatureItem[]>([])

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

// ---------- 未保存编辑检测 ----------
const savedSnapshot = ref('')
const savedRaw = ref('')

function currentSnapshot(): string {
  return JSON.stringify({ body: body.value, frontmatter: frontmatter.value, hero: hero.value, features: features.value })
}
const formDirty = computed(() => savedSnapshot.value !== currentSnapshot())
const rawDirty = computed(() => savedRaw.value !== rawContent.value)
const activeDirty = computed(() => (mode.value === 'form' ? formDirty.value : rawDirty.value))

async function load(): Promise<void> {
  loading.value = true
  try {
    const r = await api.readMarkdown(HOME_FILE)
    hash.value = r.hash
    rawContent.value = r.content
    savedRaw.value = r.content
    body.value = r.body
    frontmatter.value = r.frontmatter
    isHome.value = r.frontmatter.layout === 'home'
    const fm = r.frontmatter as Record<string, any>
    hero.value = { ...((fm.hero as HeroData) ?? {}) }
    features.value = Array.isArray(fm.features) ? (fm.features as FeatureItem[]).map((f) => ({ ...f })) : []
    savedSnapshot.value = currentSnapshot()
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    loading.value = false
  }
}
void load()

function switchMode(next: 'form' | 'raw'): void {
  if (next === mode.value) return
  const dirty = mode.value === 'form' ? formDirty.value : rawDirty.value
  const doSwitch = (): void => {
    mode.value = next
    void load()
  }
  if (!dirty) return doSwitch()
  dialog.warning({
    title: '有未保存的修改',
    content: '切换模式将从磁盘重新加载，当前未保存的修改会全部丢失。是否继续？',
    positiveText: '切换并放弃修改',
    negativeText: '取消',
    onPositiveClick: doSwitch
  })
}

function discard(): void {
  dialog.warning({
    title: '放弃修改？',
    content: '将重新从磁盘读取 index.md，当前未保存的修改会全部丢失。',
    positiveText: '放弃修改',
    negativeText: '取消',
    onPositiveClick: () => void load()
  })
}

function collectFm(): Record<string, unknown> {
  const fm: Record<string, unknown> = { ...frontmatter.value, layout: 'home' }
  const cleanHero = stripEmpty(hero.value)
  if (Object.keys(cleanHero).length > 0) fm.hero = cleanHero
  else delete fm.hero
  const cleanFeatures = features.value.map(stripEmpty).filter((f) => Object.keys(f).length > 0)
  if (cleanFeatures.length > 0) fm.features = cleanFeatures
  else delete fm.features
  return fm
}

/** 落盘前剥离空值与 __ 开头的内部字段 */
function stripEmpty(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('__') || v === '' || v === undefined || v === null) continue
    out[k] = v
  }
  return out
}

async function saveForm(): Promise<void> {
  saving.value = true
  try {
    const fm = collectFm()
    const res = await api.saveMarkdown({ relPath: HOME_FILE, body: body.value, frontmatter: fm, baseHash: hash.value })
    hash.value = res.hash
    frontmatter.value = fm
    isHome.value = true
    savedSnapshot.value = currentSnapshot()
    rawContent.value = (await api.readMarkdown(HOME_FILE)).content
    savedRaw.value = rawContent.value
    message.success('首页配置已保存')
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    saving.value = false
  }
}

async function saveRaw(): Promise<void> {
  saving.value = true
  try {
    const res = await api.writeRawFile(HOME_FILE, rawContent.value, hash.value)
    hash.value = res.hash
    savedRaw.value = rawContent.value
    message.success('源码已保存')
    await load()
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    saving.value = false
  }
}

function save(): void {
  void (mode.value === 'form' ? saveForm() : saveRaw())
}

// ---------- Hero 按钮 ----------
const actionThemes = [
  { label: '主按钮', value: 'brand' },
  { label: '次按钮', value: 'alt' }
]
const targetOptions = [
  { label: '当前窗口', value: '_self' },
  { label: '新标签页', value: '_blank' }
]
function heroActions(): HeroAction[] {
  if (!Array.isArray(hero.value.actions)) hero.value.actions = []
  return hero.value.actions
}
function addAction(): void {
  heroActions().push({ theme: 'brand', text: '', link: '' })
}
function removeAction(i: number): void {
  heroActions().splice(i, 1)
}

// ---------- 特性卡片 ----------
function addFeature(): void {
  features.value.push({ icon: '', title: '', details: '', link: '', linkText: '' })
}
function removeFeature(i: number): void {
  features.value.splice(i, 1)
}
function moveFeature(i: number, dir: -1 | 1): void {
  const j = i + dir
  if (j < 0 || j >= features.value.length) return
  const list = features.value
  ;[list[i], list[j]] = [list[j], list[i]]
}

// ---------- 特性图标：文本 / 图片两种模式 ----------
type FeatureIcon = FeatureItem['icon']

function iconObject(icon: FeatureIcon): FeatureIconImage | null {
  return icon && typeof icon === 'object' ? icon : null
}
function iconSrc(icon: FeatureIcon): string | null {
  const o = iconObject(icon)
  if (!o) return null
  if (typeof o.src === 'string' && o.src) return o.src
  if (typeof o.light === 'string' && o.light) return o.light
  return null
}
function iconDark(icon: FeatureIcon): string | null {
  const o = iconObject(icon)
  return o && typeof o.dark === 'string' && o.dark ? o.dark : null
}
function iconAlt(icon: FeatureIcon): string {
  const o = iconObject(icon)
  return o && typeof o.alt === 'string' ? o.alt : ''
}
function iconWidth(icon: FeatureIcon): string {
  const o = iconObject(icon)
  return o && typeof o.width === 'string' ? o.width : ''
}
function iconHeight(icon: FeatureIcon): string {
  const o = iconObject(icon)
  return o && typeof o.height === 'string' ? o.height : ''
}
function iconWrap(icon: FeatureIcon): boolean {
  const o = iconObject(icon)
  return o?.wrap === true
}
function iconText(icon: FeatureIcon): string {
  return typeof icon === 'string' ? icon : ''
}
function thumbOf(src: string | null): string | null {
  if (!src) return null
  if (/^(https?:|data:)/.test(src)) return src
  if (!src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
}
function iconThumb(icon: FeatureIcon): string | null {
  return thumbOf(iconSrc(icon))
}
function iconDarkThumb(icon: FeatureIcon): string | null {
  return thumbOf(iconDark(icon))
}
function setIconText(f: FeatureItem, v: string): void {
  const s = v.trim()
  // 输入图片路径时按 VitePress 的图片图标对象保存，否则会当成文本渲染
  if (/^(https?:\/\/|\/)/i.test(s) && /\.(png|jpe?g|gif|svg|webp|avif)(\?.*)?$/i.test(s)) {
    setIconImage(f, s)
    return
  }
  f.icon = v
}
function setIconImage(f: FeatureItem, url: string, target: 'light' | 'dark' = 'light'): void {
  const src = /^(https?:\/\/|data:)/i.test(url) ? url : url.startsWith('/') ? url : '/' + url
  const cur = iconObject(f.icon)
  const curLight = iconSrc(f.icon)
  const curDark = iconDark(f.icon)
  const light = target === 'light' ? src : (curLight || src)
  const dark = target === 'dark' ? src : (curDark || '')
  const img: FeatureIconImage = {}
  if (dark) {
    img.light = light
    img.dark = dark
  } else {
    img.src = light
  }
  img.alt = (cur && typeof cur.alt === 'string' && cur.alt) || str(f.title) || '特性图标'
  img.width = cur && typeof cur.width === 'string' && cur.width ? cur.width : '48'
  img.height = cur && typeof cur.height === 'string' && cur.height ? cur.height : '48'
  if (cur && cur.wrap !== undefined) img.wrap = cur.wrap
  f.icon = img
}
function setIconAlt(f: FeatureItem, v: string): void {
  const o = iconObject(f.icon)
  if (!o) return
  if (v) o.alt = v
  else delete o.alt
}
function setIconSize(f: FeatureItem, key: 'width' | 'height', v: string): void {
  const o = iconObject(f.icon)
  if (!o) return
  if (v.trim()) o[key] = v.trim()
  else delete o[key]
}
function setIconWrap(f: FeatureItem, v: boolean): void {
  const o = iconObject(f.icon)
  if (!o) return
  if (v) o.wrap = true
  else delete o.wrap
}
function clearFeatureIcon(f: FeatureItem): void {
  f.icon = undefined
}

function openIconPicker(i: number, target: 'light' | 'dark' = 'light'): void {
  iconTarget.value = i
  iconPickerTarget.value = target
  iconPickerShow.value = true
}
function onIconPicked(url: string): void {
  const i = iconTarget.value
  if (i == null || !features.value[i]) return
  setIconImage(features.value[i], url, iconPickerTarget.value)
}

function fillExample(): void {
  hero.value = {
    ...hero.value,
    name: str(hero.value.name) || 'My Docs',
    text: str(hero.value.text) || '让文档写作变得简单',
    tagline: str(hero.value.tagline) || '专注实践，沉淀可复用的知识与经验'
  }
  if (!features.value.length) {
    features.value = [
      { icon: '⚡', title: '极速构建', details: '基于 Vite，毫秒级热更新与构建' },
      { icon: '🎛️', title: '可视化配置', details: '无需手写配置，所见即所得' },
      { icon: '📚', title: '内容沉淀', details: '文章、栏目、媒体资源统一管理' }
    ]
  }
}

// ---------- 选择器 ----------
function openPicker(obj: Record<string, unknown>, key: string): void {
  pickerTarget.value = { obj, key }
  pickerVisible.value = true
}
function onPicked(route: string): void {
  const t = pickerTarget.value
  if (t) t.obj[t.key] = route.startsWith('/') ? route : '/' + route
}
const hasHome = computed(() => isHome.value || mode.value === 'raw')

function heroImageLight(): string {
  const img = hero.value.image
  if (!img) return ''
  if (typeof img === 'string') return img
  if (typeof img.light === 'string' && img.light) return img.light
  return typeof img.src === 'string' ? img.src : ''
}
function heroImageDark(): string {
  const img = hero.value.image
  return img && typeof img === 'object' && typeof img.dark === 'string' ? img.dark : ''
}
function heroImageAlt(): string {
  const img = hero.value.image
  return img && typeof img === 'object' && typeof img.alt === 'string' ? img.alt : ''
}
function setHeroImage(light: string, dark = '', alt = ''): void {
  if (!light && !dark) {
    hero.value.image = undefined
    return
  }
  if (dark) hero.value.image = { light: light || dark, dark, ...(alt ? { alt } : {}) }
  else if (alt) hero.value.image = { src: light, alt }
  else hero.value.image = light
}
function heroImageThumb(src = heroImageLight()): string | null {
  if (!src || !src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
}
function openHeroImagePicker(target: 'light' | 'dark'): void {
  heroImageTarget.value = target
  imagePickerShow.value = true
}
function onImagePicked(url: string): void {
  if (heroImageTarget.value === 'dark') setHeroImage(heroImageLight(), url, heroImageAlt())
  else setHeroImage(url, heroImageDark(), heroImageAlt())
}
function clearHeroImage(): void {
  hero.value.image = undefined
}
function clearHeroDark(): void {
  setHeroImage(heroImageLight(), '', heroImageAlt())
}
</script>

<template>
  <div>
    <div class="page-tabs">
      <button type="button" class="tab" :class="{ active: mode === 'form' }" @click="switchMode('form')">表单模式</button>
      <button type="button" class="tab" :class="{ active: mode === 'raw' }" @click="switchMode('raw')">源码模式</button>
    </div>

    <template v-if="mode === 'form'">
      <div v-if="!hasHome" class="hint" style="margin-bottom: 12px">
        当前首页尚未启用 home 布局，保存后会自动写入 <code>layout: home</code>。
      </div>

      <!-- 主视觉 -->
      <div class="card">
        <div class="card-title">主视觉</div>
        <div class="form-item">
          <label class="form-label">产品名称</label>
          <NInput :value="str(hero.name)" placeholder="例如：My Docs" @update:value="(v: string) => (hero.name = v)" />
        </div>
        <div class="form-item">
          <label class="form-label">主标题</label>
          <NInput :value="str(hero.text)" placeholder="例如：让文档写作变得简单" @update:value="(v: string) => (hero.text = v)" />
        </div>
        <div class="form-item">
          <label class="form-label">副标题</label>
          <NInput :value="str(hero.tagline)" placeholder="例如：专注实践，沉淀可复用的知识与经验" @update:value="(v: string) => (hero.tagline = v)" />
        </div>

        <div class="form-item">
          <label class="form-label">主视觉图片</label>
          <div class="hero-upload">
            <div class="hero-image-slots">
              <div class="hero-image-slot">
                <span class="hero-image-label">浅色</span>
                <div class="upload-tile-wrap">
                  <button
                    type="button"
                    class="upload-tile"
                    :class="{ filled: !!heroImageThumb() }"
                    title="点击从图片库选择浅色主视觉"
                    @click="openHeroImagePicker('light')"
                  >
                    <img v-if="heroImageThumb()" :src="heroImageThumb()!" alt="主视觉图片" />
                    <svg v-else viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.6">
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <circle cx="8.5" cy="9.5" r="1.6" />
                      <path d="M4 17l5-5 3.5 3.5L16 12l4 5" />
                    </svg>
                  </button>
                  <button
                    v-if="heroImageLight()"
                    type="button"
                    class="upload-tile-remove"
                    title="清除主视觉"
                    @click="clearHeroImage"
                  >
                    ×
                  </button>
                </div>
              </div>
              <div class="hero-image-slot">
                <span class="hero-image-label">深色（可选）</span>
                <div class="upload-tile-wrap">
                  <button
                    type="button"
                    class="upload-tile"
                    :class="{ filled: !!heroImageThumb(heroImageDark()) }"
                    title="点击从图片库选择深色主视觉"
                    @click="openHeroImagePicker('dark')"
                  >
                    <img v-if="heroImageThumb(heroImageDark())" :src="heroImageThumb(heroImageDark())!" alt="深色主视觉图片" />
                    <svg v-else viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.6">
                      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
                    </svg>
                  </button>
                  <button
                    v-if="heroImageDark()"
                    type="button"
                    class="upload-tile-remove"
                    title="清除深色主视觉"
                    @click="clearHeroDark"
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 首页按钮（每个按钮一张卡，左标签 + 右控件，一行一项） -->
      <div class="card">
        <div class="card-title">首页按钮 <span class="card-sub">建议 1–2 个，不需要可留空</span></div>
        <div v-for="(a, i) in heroActions()" :key="i" class="action-card">
          <div class="item-head">
            <span class="row-index">{{ i + 1 }}</span>
            <span class="item-title">按钮 {{ i + 1 }}</span>
            <div class="spacer" />
            <NButton size="tiny" quaternary type="error" @click="removeAction(i)">删除</NButton>
          </div>
          <div class="form-item">
            <label class="form-label">按钮文字</label>
            <NInput :value="str(a.text)" size="small" placeholder="如 立即开始" @update:value="(v: string) => (a.text = v)" />
          </div>
          <div class="form-item">
            <label class="form-label">按钮样式</label>
            <NSelect :value="a.theme ?? 'brand'" size="small" :options="actionThemes" @update:value="(v: string) => (a.theme = v)" />
          </div>
          <div class="form-item">
            <label class="form-label">跳转链接</label>
            <span class="input-with-btn">
              <NInput :value="str(a.link)" size="small" placeholder="如 /guide/start" @update:value="(v: string) => (a.link = v)" />
              <NButton size="tiny" @click="openPicker(a, 'link')">选页面</NButton>
            </span>
          </div>
          <div class="form-item">
            <label class="form-label">打开方式</label>
            <NSelect :value="str(a.target) || '_self'" size="small" :options="targetOptions" @update:value="(v: string) => (a.target = v === '_self' ? undefined : v)" />
          </div>
        </div>
        <div v-if="!heroActions().length" class="hint" style="padding: 8px 0">还没有首页按钮。</div>
        <NButton size="small" dashed @click="addAction">+ 添加按钮</NButton>
      </div>

      <!-- 特性卡片 -->
      <div class="card">
        <div class="card-title">特性卡片 <span class="card-sub">共 {{ features.length }} 项，建议 3–6 项</span></div>

        <div v-for="(f, i) in features" :key="i" class="feature-card">
          <div class="feature-head">
            <span class="row-index">{{ i + 1 }}</span>
            <span class="feature-head-title">{{ str(f.title) || '特性 ' + (i + 1) }}</span>
            <div class="spacer" />
            <NButton size="tiny" quaternary title="上移" :disabled="i === 0" @click="moveFeature(i, -1)">↑</NButton>
            <NButton size="tiny" quaternary title="下移" :disabled="i === features.length - 1" @click="moveFeature(i, 1)">↓</NButton>
            <NButton size="tiny" quaternary type="error" @click="removeFeature(i)">删除</NButton>
          </div>
          <div class="feature-body">
            <!-- 左栏：图标（文本 / 图片） -->
            <div class="feature-icon-col">
              <div class="feature-icon-tiles">
                <div class="feature-icon-slot">
                  <span class="feature-icon-label">浅色</span>
                  <button
                    type="button"
                    class="feature-icon-tile"
                    :class="{ filled: !!iconThumb(f.icon) }"
                    title="点击从图片库选择浅色图标"
                    @click="openIconPicker(i, 'light')"
                  >
                    <img v-if="iconThumb(f.icon)" :src="iconThumb(f.icon)!" alt="图标预览" />
                    <span v-else-if="iconText(f.icon)" class="emoji-preview">{{ iconText(f.icon) }}</span>
                    <svg v-else viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6">
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <circle cx="8.5" cy="9.5" r="1.6" />
                      <path d="M4 17l5-5 3.5 3.5L16 12l4 5" />
                    </svg>
                  </button>
                </div>
                <div class="feature-icon-slot">
                  <span class="feature-icon-label">深色</span>
                  <button
                    type="button"
                    class="feature-icon-tile"
                    :class="{ filled: !!iconDarkThumb(f.icon) }"
                    title="点击从图片库选择深色图标"
                    @click="openIconPicker(i, 'dark')"
                  >
                    <img v-if="iconDarkThumb(f.icon)" :src="iconDarkThumb(f.icon)!" alt="深色图标预览" />
                    <svg v-else viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6">
                      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
                    </svg>
                  </button>
                </div>
              </div>
              <NInput
                :value="iconText(f.icon)"
                size="tiny"
                placeholder="Emoji / 图标 HTML"
                title="输入 emoji 或 HTML 图标；点上方浅色 / 深色图片块可从图片库选择或上传图片"
                @update:value="(v: string) => setIconText(f, v)"
              />
              <NButton
                v-if="iconThumb(f.icon) || iconDarkThumb(f.icon) || iconText(f.icon)"
                size="tiny"
                quaternary
                type="error"
                @click="clearFeatureIcon(f)"
              >
                清除图标
              </NButton>
            </div>
            <!-- 右栏：字段（标签在上、输入框在下） -->
            <div class="feature-fields">
              <label class="field">
                <span class="field-name">标题</span>
                <NInput :value="str(f.title)" size="small" placeholder="卡片标题，例如：极速构建" @update:value="(v: string) => (f.title = v)" />
              </label>
              <label class="field">
                <span class="field-name">链接文字</span>
                <NInput :value="str(f.linkText)" size="small" placeholder="例如：了解更多" @update:value="(v: string) => (f.linkText = v)" />
              </label>
              <label class="field field-full">
                <span class="field-name">链接</span>
                <span class="input-with-btn">
                  <NInput :value="str(f.link)" size="small" placeholder="跳转链接（可选），如 /guide/intro" @update:value="(v: string) => (f.link = v)" />
                  <NButton size="tiny" @click="openPicker(f, 'link')">选页面</NButton>
                </span>
              </label>
              <label class="field field-full">
                <span class="field-name">描述</span>
                <NInput
                  :value="str(f.details)"
                  size="small"
                  type="textarea"
                  :rows="2"
                  placeholder="用一句话说明这个特性"
                  @update:value="(v: string) => (f.details = v)"
                />
              </label>
              <template v-if="iconSrc(f.icon)">
                <label class="field field-full">
                  <span class="field-name">图标 alt</span>
                  <NInput :value="iconAlt(f.icon)" size="small" placeholder="图标替代文本（可选）" @update:value="(v: string) => setIconAlt(f, v)" />
                </label>
                <div class="field field-full">
                  <span class="field-name">图标尺寸</span>
                  <span class="input-with-btn size-controls">
                    <NInput :value="iconWidth(f.icon)" size="small" placeholder="宽，如 48" @update:value="(v: string) => setIconSize(f, 'width', v)" />
                    <NInput :value="iconHeight(f.icon)" size="small" placeholder="高，如 48" @update:value="(v: string) => setIconSize(f, 'height', v)" />
                    <span class="inline-switch">
                      <NSwitch size="small" :value="iconWrap(f.icon)" @update:value="(v: boolean) => setIconWrap(f, v)" />
                      自动换行
                    </span>
                  </span>
                </div>
              </template>
            </div>
          </div>
        </div>

        <div v-if="!features.length" class="hint" style="padding: 12px 0">
          还没有特性卡片，它们会显示在首页下方。
        </div>
        <div class="row mt12">
          <NButton size="small" dashed @click="addFeature">+ 添加卡片</NButton>
          <NButton v-if="!features.length" size="small" quaternary @click="fillExample">填入示例内容</NButton>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="raw-hint">
        首页内容由 frontmatter 驱动，普通 Markdown 预览无法还原首页效果，因此这里为纯源码编辑。保存后请点顶部「预览站点」查看真实效果。
      </div>
      <div class="card">
        <div class="card-title">index.md 源码 <span class="card-sub">完整文件（含 frontmatter）</span></div>
        <NEmpty v-if="loading" description="加载中…" />
        <div v-else class="raw-editor-wrap">
          <MarkdownEditor v-model:value="rawContent" simple />
        </div>
      </div>
    </template>

    <div class="home-actionbar">
      <span class="save-state" :class="{ dirty: activeDirty }">
        <i class="state-dot" />{{ activeDirty ? '有未保存的修改' : '已保存' }}
      </span>
      <div class="spacer" />
      <NButton v-if="activeDirty" size="small" quaternary @click="discard">放弃修改</NButton>
      <NButton type="primary" :loading="saving" @click="save">保存</NButton>
    </div>

    <PageSelectorModal v-model:show="pickerVisible" @select="onPicked" />
    <ImageManagerModal v-model:show="imagePickerShow" @insert="onImagePicked" />
    <ImageManagerModal v-model:show="iconPickerShow" @insert="onIconPicked" />
  </div>
</template>

<style scoped>
/* 特性卡片字段：标签在上、输入框在下 */
.field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.field-full { grid-column: 1 / -1; }
.field-name { font-size: 12px; font-weight: 500; color: var(--text2); }
.field > :deep(.n-input),
.field > :deep(.n-select) { width: 100%; }
.input-with-btn { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; }
.input-with-btn > :deep(.n-input) { flex: 1; min-width: 0; }

/* 主视觉 / 首页按钮：左标签 + 右控件，一行一项 */
.form-item {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.form-label {
  width: 88px;
  flex-shrink: 0;
  margin: 0;
  text-align: right;
  font-size: 12px;
  color: var(--text2);
}
.form-item > :deep(.n-input),
.form-item > :deep(.n-select),
.form-item > .input-with-btn { flex: 1; min-width: 0; }

/* 主视觉图片：方形上传块（点击从图片库选择） */
.hero-upload {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.hero-image-slots {
  display: flex;
  gap: 14px;
}
.hero-image-slot {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.hero-image-label {
  font-size: 12px;
  color: var(--text4);
}
/* 每个首页按钮一张卡：标题栏 + 两列字段 */
.action-card {
  border: 1px solid var(--border);
  border-radius: var(--r10);
  padding: 10px 14px 14px;
  margin-bottom: 10px;
  background: var(--soft);
}
.item-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.item-title { font-size: 13px; font-weight: 600; color: var(--text2); }
.row-index {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #e8eaee;
  color: var(--text3);
  font-size: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

/* 特性卡片：顶部标题栏 + 左图标 / 右字段 双栏 */
.feature-card {
  border: 1px solid var(--border);
  border-radius: var(--r10);
  margin-bottom: 12px;
  overflow: hidden;
}
.feature-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--soft);
  border-bottom: 1px solid var(--border2);
}
.feature-head-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.feature-body {
  display: grid;
  grid-template-columns: 150px minmax(0, 1fr);
  gap: 16px;
  padding: 14px;
}
.feature-icon-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding-right: 16px;
  border-right: 1px dashed var(--border2);
}
.feature-icon-col > :deep(.n-input) {
  width: 100%;
}
.feature-icon-tiles {
  display: flex;
  gap: 6px;
}
.feature-icon-slot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}
.feature-icon-label {
  font-size: 11px;
  color: var(--text4);
}
.feature-icon-tiles .feature-icon-tile {
  width: 64px;
  height: 64px;
}
.feature-icon-tile {
  position: relative;
  width: 76px;
  height: 76px;
  padding: 0;
  border: 1px dashed #d5d9de;
  border-radius: 10px;
  background: var(--soft);
  color: #b6bdc7;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
}
.feature-icon-tile:hover {
  border-color: var(--primary);
  color: var(--primary);
}
.feature-icon-tile.filled {
  border-style: solid;
  border-color: var(--border);
  background: #fff;
}
.feature-icon-tile img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.emoji-preview {
  font-size: 30px;
  line-height: 1;
}
.feature-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}
.size-controls > :deep(.n-input) { max-width: 140px; }
.inline-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text3);
  white-space: nowrap;
}

/* 源码模式 */
.raw-hint {
  font-size: 12px;
  color: var(--text3);
  line-height: 1.6;
  padding: 10px 12px;
  margin-bottom: 14px;
  background: var(--primary-soft2);
  border: 1px solid #dceee3;
  border-radius: 8px;
}
.raw-editor-wrap {
  height: min(62vh, 620px);
  min-height: 360px;
}

/* 保存栏 */
.home-actionbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-top: 4px;
}
.save-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text4);
}
.save-state.dirty {
  color: var(--warning);
}
.state-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

@media (max-width: 900px) {
  .feature-fields {
    grid-template-columns: 1fr;
  }
  .feature-body {
    grid-template-columns: 1fr;
  }
  .feature-icon-col {
    flex-direction: row;
    flex-wrap: wrap;
    justify-content: flex-start;
    padding: 0 0 12px;
    border-right: 0;
    border-bottom: 1px dashed var(--border2);
  }
  .feature-icon-col > :deep(.n-input) {
    width: 150px;
  }
}
</style>
