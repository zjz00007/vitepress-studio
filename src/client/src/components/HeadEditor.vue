<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NForm, NFormItem, NInput, createDiscreteApi } from 'naive-ui'
import { markDirty, useStudio } from '../store'
import { api } from '../api'
import ImageManagerModal from './ImageManagerModal.vue'
import {
  attrsOf,
  detectTrackingIds,
  findConflicts,
  parseJsonLd,
  parseScriptSnippets,
  partition,
  replaceSlot,
  replaceTrackingId,
  serializeJsonLd,
  serializeScripts,
  slotOf,
  stripBase,
  toAbsolute,
  withBase
} from '../lib/headSlots'
import type { SlotId } from '../lib/headSlots'
import type { HeadConfig } from '../../../shared/types'

/**
 * <head> 标签编辑器（按「目的」分卡的表单化版本）。
 *
 * 设计要点：
 * 1. 用户面对的是「图标 / 分享图片 / 统计脚本 / 其他标签」这些目的，
 *    不再是 [标签名, 属性对象, 内容] 的元组数组；生成 HeadConfig 的细节收在 lib/headSlots.ts。
 * 2. 条目按语义槽位归位（见 headSlots.ts 注释），**匹配不上的原样保留**，
 *    与侧边栏「只增不删」同一精神。
 * 3. 落盘结构不变（仍是 HeadConfig[]），照走 markDirty → diff 预览 → apply 的保存流。
 * 4. 分享标题 / 描述 / 内容类型 / 卡片样式不再单独配置：抓取不到 og:* 时
 *    各平台会回退到 VitePress 自动生成的 <title> 与 meta description。
 * 5. 未归类的 head 标签不再提供编辑入口，原样保留在配置里（与侧边栏「只增不删」同一精神）。
 */
const studio = useStudio()
const { dialog } = createDiscreteApi(['dialog'])

// ---------- 读写基础 ----------

const head = computed<HeadConfig[]>(() => (Array.isArray(studio.config.head) ? studio.config.head : []))
const parts = computed(() => partition(head.value))
/** 未归类槽位：不再提供编辑入口，但原样保留（页面只给提示条） */
const others = computed(() => parts.value.other)
const conflicts = computed(() => findConflicts(head.value))
const base = () => studio.config.base ?? '/'
const siteUrl = computed(() => (studio.config.siteUrl ?? '').trim())

function commit(next: HeadConfig[]): void {
  studio.config.head = next
  markDirty()
}
function setSlot(slot: SlotId, next: HeadConfig[]): void {
  commit(replaceSlot(head.value, slot, next))
}
/** 删除类操作统一二次确认 */
function confirmDelete(content: string, run: () => void): void {
  dialog.warning({ title: '确认删除', content, positiveText: '删除', negativeText: '取消', onPositiveClick: run })
}

/** 站点引用路径 → 缩略图地址（public/ 下真实路径） */
function thumbOf(url: string): string | null {
  if (!url || !url.startsWith('/') || url.startsWith('//')) return null
  return api.imageUrl('public' + stripBase(url, base()))
}
/** 已是完整地址（https://…）则原样返回 */
function hasScheme(v: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(v) || v.startsWith('//')
}

// ---------- 与 VitePress 自动生成冲突的条目 ----------

function removeConflicts(): void {
  const hit = new Set(conflicts.value.map((c) => c.index))
  confirmDelete(`将移除 ${conflicts.value.map((c) => c.label).join('、')}（这些标签由 VitePress 自动生成，重复配置不会生效）。`, () => {
    commit(head.value.filter((_, i) => !hit.has(i)))
  })
}

// ---------- 站点图标（单图标，像 Logo 一样一张方块搞定） ----------

const favicon = computed(() => parts.value.favicon[0])
/** 位图格式才有必要补 iOS 主屏图标；.ico 会被 iOS 忽略 */
const RASTER_RE = /\.(png|jpe?g|gif|webp|avif)$/i

function faviconHref(): string {
  return favicon.value ? String(attrsOf(favicon.value).href ?? '') : ''
}
function favThumb(): string | null {
  return thumbOf(faviconHref())
}

/** 整槽替换：一个图标位，位图格式顺带生成 apple-touch-icon */
function writeFavicon(href: string): void {
  const list: HeadConfig[] = []
  if (href) {
    list.push(['link', { rel: 'icon', href }])
    if (RASTER_RE.test(href.split(/[?#]/)[0])) list.push(['link', { rel: 'apple-touch-icon', href }])
  }
  setSlot('favicon', list)
}
function clearFavicon(): void {
  if (!favicon.value) return
  confirmDelete('将移除站点图标标签。', () => writeFavicon(''))
}

// ---------- 分享图片（Open Graph / Twitter 只管配图） ----------

function shareValue(kind: 'property' | 'name', key: string): string {
  const e = parts.value.share.find((x) => String(attrsOf(x)[kind] ?? '') === key)
  return e ? String(attrsOf(e).content ?? '') : ''
}
const ogImage = computed(() => shareValue('property', 'og:image'))

function setShareImage(raw: string): void {
  const v = raw.trim()
  const abs = v ? (hasScheme(v) ? v : toAbsolute(withBase(v, base()), siteUrl.value)) : ''
  const list: HeadConfig[] = []
  if (abs) {
    list.push(['meta', { property: 'og:image', content: abs }])
    list.push(['meta', { name: 'twitter:image', content: abs }])
    // 有配图用大图卡片；标题与描述由平台回退到 <title> / meta description
    list.push(['meta', { name: 'twitter:card', content: 'summary_large_image' }])
  }
  setSlot('share', list)
}
/** og:image 相对地址 → 补全为完整地址 */
function fixShareImage(): void {
  setShareImage(ogImage.value)
}
function ogThumb(): string | null {
  let p = ogImage.value
  const origin = siteUrl.value.replace(/\/+$/, '')
  if (origin && p.startsWith(origin)) p = p.slice(origin.length)
  return thumbOf(p)
}
/** 分享图必须是完整地址（微信 / Facebook 不识别相对路径） */
const ogImageNeedsOrigin = computed(() => !!ogImage.value && !hasScheme(ogImage.value))

function clearShareImage(): void {
  if (!ogImage.value) return
  confirmDelete('将移除分享图标签，链接分享出去不再显示配图。', () => setShareImage(''))
}

// ---------- 统计与脚本（一整段文本，粘贴即用） ----------

const scriptKey = computed(() => serializeScripts(parts.value.script))
const scriptText = ref(scriptKey.value)
/** 自己写入触发的变更不需要回灌 textarea，否则每敲一个字都会被格式化打断 */
let selfWrite = false
watch(
  scriptKey,
  (v) => {
    if (!selfWrite && v !== scriptText.value) scriptText.value = v
  },
  { flush: 'sync' }
)
function writeScripts(text: string, normalize = false): void {
  selfWrite = true
  try {
    const parsed = parseScriptSnippets(text)
    // 用户可能把 JSON-LD 也粘进统计框：要归位到结构化数据槽位，
    // 否则它会以 script 身份插进来，和已有的结构化数据并存成两份。
    const ld = parsed.filter((e) => slotOf(e) === 'jsonld')
    setSlot('script', parsed.filter((e) => slotOf(e) === 'script'))
    if (ld.length) setSlot('jsonld', ld)
    if (normalize) scriptText.value = serializeScripts(parts.value.script)
  } finally {
    selfWrite = false
  }
}
function onScriptInput(v: string): void {
  scriptText.value = v
  writeScripts(v)
}

const tracked = computed(() => detectTrackingIds(scriptText.value))

const idDrafts = ref<Record<string, string>>({})
function idKey(kind: string, id: string): string {
  return `${kind}:${id}`
}
function idValue(kind: 'gtag' | 'baidu', id: string): string {
  return idDrafts.value[idKey(kind, id)] ?? id
}
function onIdInput(kind: 'gtag' | 'baidu', id: string, v: string): void {
  idDrafts.value[idKey(kind, id)] = v
}
function commitId(kind: 'gtag' | 'baidu', oldId: string): void {
  const key = idKey(kind, oldId)
  const next = (idDrafts.value[key] ?? '').trim()
  delete idDrafts.value[key]
  if (!next || next === oldId) return
  scriptText.value = replaceTrackingId(scriptText.value, kind, oldId, next)
  writeScripts(scriptText.value, true)
}

// ---------- 结构化数据 JSON-LD（与统计脚本分开：这是数据不是脚本） ----------

const jsonldKey = computed(() => serializeJsonLd(parts.value.jsonld))
const jsonldText = ref(jsonldKey.value)
/** 正在输入但还没通过校验：配置里仍是上一版合法值，只在界面上标红 */
const jsonldInvalid = computed(
  () => jsonldText.value.trim() !== '' && parseJsonLd(jsonldText.value) === null
)
/** 自己写入触发的变更不需要回灌 textarea，否则每敲一个字都会被格式化打断 */
let selfJsonLd = false
watch(
  jsonldKey,
  (v) => {
    if (!selfJsonLd && v !== jsonldText.value) jsonldText.value = v
  },
  { flush: 'sync' }
)
function onJsonLdInput(v: string): void {
  jsonldText.value = v
  const parsed = parseJsonLd(v)
  // 非法 JSON：既不写回也不清空 —— 半截括号绝不能把线上结构化数据抹掉
  if (parsed === null) return
  selfJsonLd = true
  try {
    setSlot('jsonld', parsed)
  } finally {
    selfJsonLd = false
  }
}

// ---------- 图片库选择 ----------

const imgShow = ref(false)
const imgTarget = ref<'favicon' | 'og'>('favicon')
function pickImage(target: 'favicon' | 'og'): void {
  imgTarget.value = target
  imgShow.value = true
}
function onImagePicked(url: string): void {
  if (imgTarget.value === 'favicon') {
    writeFavicon(hasScheme(url) ? url : withBase(url, base()))
  } else {
    setShareImage(url)
  }
}
</script>

<template>
  <div class="head-editor">
    <!-- <div class="auto-note">
      <span class="auto-dot"></span>
      <span>
        <code>&lt;title&gt;</code>、页面描述、viewport、charset 由 VitePress 依据「基础信息」自动生成，无需在此配置；分享标题与描述各平台也会自动取它们。下面只放它不管的部分。
      </span>
    </div> -->

    <div v-if="conflicts.length" class="conflict-bar">
      <span>检测到重复配置：{{ conflicts.map((c) => c.label).join('、') }} —— 与自动生成的标签冲突，实际不会生效。</span>
      <button type="button" class="link" @click="removeConflicts">移除重复项</button>
    </div>

    <NForm label-placement="left" label-align="right" label-width="110px" class="head-form">
      <!-- 站点图标 -->
      <NFormItem label="站点图标">
        <div class="slot-body">
          <div class="tile-wrap">
            <button
              type="button"
              class="icon-tile icon-tile--lg"
              :class="{ filled: !!favThumb() }"
              title="点击从图片库选择站点图标"
              @click="pickImage('favicon')"
            >
              <img v-if="favThumb()" :src="favThumb()!" alt="站点图标" />
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6">
                <rect x="3" y="3" width="18" height="18" rx="4" />
                <circle cx="9" cy="9" r="2" />
                <path d="m21 15-4.5-4.5L7 20" />
              </svg>
            </button>
            <button v-if="favicon" type="button" class="row-del tile-del" title="清除站点图标" @click="clearFavicon">×</button>
          </div>
          <div class="f-note">浏览器标签页与收藏夹图标：favicon.ico</div>
        </div>
      </NFormItem>

      <!-- 分享图片 -->
      <NFormItem label="分享图片">
        <div class="slot-body">
          <div class="tile-wrap">
            <button
              type="button"
              class="icon-tile icon-tile--lg"
              :class="{ filled: !!ogThumb() }"
              title="点击从图片库选择分享图"
              @click="pickImage('og')"
            >
              <img v-if="ogThumb()" :src="ogThumb()!" alt="分享图预览" />
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6">
                <rect x="3" y="3" width="18" height="18" rx="4" />
                <circle cx="9" cy="9" r="2" />
                <path d="m21 15-4.5-4.5L7 20" />
              </svg>
            </button>
            <button v-if="ogImage" type="button" class="row-del tile-del" title="移除分享图" @click="clearShareImage">×</button>
          </div>
          <div class="f-note">
            <template v-if="ogImageNeedsOrigin">
              目前是相对地址，微信 / Facebook 无法识别。
              <button type="button" class="link" @click="fixShareImage">补全为完整地址</button>
            </template>
            <template v-else>
              建议 1200×630，不大于 5MB；留空则各平台取页面截图。
            </template>
          </div>
        </div>
      </NFormItem>

      <!-- 统计与脚本 -->
      <NFormItem label="统计与脚本">
        <div class="slot-body script-body">
          <NInput
            :value="scriptText"
            type="textarea"
            :rows="3"
            class="script-input"
            placeholder="从统计平台整段复制 <script>…</script> 粘贴到这里，可一次粘多段；不带标签的按内联脚本处理。"
            @update:value="(v: string) => onScriptInput(v)"
          />

          <div v-if="tracked.gtag.length || tracked.baidu.length" class="track-list">
            <div v-for="id in tracked.gtag" :key="'g-' + id" class="track-row">
              <span class="kind-badge">Google Analytics</span>
              <NInput
                size="small"
                class="track-id"
                :value="idValue('gtag', id)"
                placeholder="G-XXXXXXX"
                @update:value="(v: string) => onIdInput('gtag', id, v)"
                @blur="commitId('gtag', id)"
              />
              <span class="f-note">改这里会同时更新加载器与配置两处</span>
            </div>
            <div v-for="id in tracked.baidu" :key="'b-' + id" class="track-row">
              <span class="kind-badge baidu">百度统计</span>
              <NInput
                size="small"
                class="track-id"
                :value="idValue('baidu', id)"
                placeholder="hm.js? 后面的 ID"
                @update:value="(v: string) => onIdInput('baidu', id, v)"
                @blur="commitId('baidu', id)"
              />
              <span class="f-note">改这里会同步更新统计代码</span>
            </div>
          </div>
        </div>
      </NFormItem>

      <!-- 结构化数据 JSON-LD：与统计脚本分开（这是数据不是脚本，改坏直接影响搜索收录） -->
      <NFormItem label="结构化数据">
        <div class="slot-body script-body">
          <NInput
            :value="jsonldText"
            type="textarea"
            :rows="4"
            class="script-input"
            placeholder='JSON-LD 结构化数据，如 {"@context":"https://schema.org","@type":"Organization",…}；可一次粘多段顶层 JSON。'
            @update:value="(v: string) => onJsonLdInput(v)"
          />
          <div v-if="jsonldInvalid" class="f-note warning">
            不是合法 JSON：已暂停写回，配置里的结构化数据保持不变，改对后自动保存。
          </div>
          <div v-else class="f-note">搜索引擎读取的结构化数据；格式非法时不写回，避免误清空。</div>
        </div>
      </NFormItem>
    </NForm>

    <!-- 未归类标签只提示不编辑：原样保留，与侧边栏「只增不删」同一精神 -->
    <div v-if="others.length" class="auto-note">
      <span class="auto-dot"></span>
      <span>配置里另有 {{ others.length }} 个未归类的 head 标签，已原样保留；本工具不再提供它们的编辑入口。</span>
    </div>

    <ImageManagerModal v-model:show="imgShow" @insert="onImagePicked" />
  </div>
</template>

<style scoped>
.head-editor {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

/* 顶部说明与冲突提示 */
.auto-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--soft);
  color: var(--text3);
  font-size: 12px;
  line-height: 1.6;
}
.auto-dot {
  width: 6px;
  height: 6px;
  margin-top: 6px;
  border-radius: 50%;
  background: var(--primary);
  flex-shrink: 0;
}
.conflict-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 9px 12px;
  border-left: 3px solid var(--warning);
  background: #fdf7ed;
  color: var(--warning);
  font-size: 12px;
  line-height: 1.6;
}

/* 表单布局（与 SiteConfigView 其它分组一致：左标签 + 右内容） */
.head-form {
  width: 100%;
}
.slot-body {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
}
.slot-body code,
.auto-note code {
  font-family: Consolas, 'Cascadia Code', monospace;
  background: var(--soft);
  padding: 0 3px;
  border-radius: 4px;
}

/* 图标位（站点图标 / 分享图片共用） */
.tile-wrap {
  position: relative;
  flex-shrink: 0;
}
.tile-del {
  position: absolute;
  top: -7px;
  right: -7px;
}
.f-note {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text4);
}
.f-note.warning {
  color: var(--warning);
}
.icon-tile {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border: 1px dashed var(--border);
  border-radius: 8px;
  background: var(--soft);
  color: var(--text4);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  overflow: hidden;
  padding: 0;
  transition: 0.15s;
}
.icon-tile:hover {
  border-color: var(--primary);
  color: var(--primary);
}
.icon-tile.filled {
  border-style: solid;
  background: #fff;
}
.icon-tile--lg {
  width: 56px;
  height: 56px;
}
.icon-tile img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.row-del {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: #fff;
  color: var(--text4);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  transition: 0.15s;
}
.row-del:hover {
  border-color: var(--error);
  color: var(--error);
}
.link {
  border: 0;
  background: none;
  padding: 0;
  color: var(--primary-active);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}
.link:hover {
  text-decoration: underline;
}

/* 统计与脚本 */
.script-body {
  flex-direction: column;
}
.script-input :deep(textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
}
.track-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px dashed var(--border2);
}
.track-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.track-id {
  width: 220px;
  flex-shrink: 0;
}
.kind-badge {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11.5px;
  line-height: 1.4;
  background: var(--primary-soft);
  color: var(--primary-active);
  flex-shrink: 0;
}
.kind-badge.baidu {
  background: #eaf2ff;
  color: #1d5fd1;
}

@media (max-width: 760px) {
  .slot-body {
    flex-wrap: wrap;
  }
  .track-row {
    flex-wrap: wrap;
  }
  .track-id {
    width: 100%;
  }
}
</style>
