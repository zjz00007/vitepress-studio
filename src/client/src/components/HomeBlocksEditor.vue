<script setup lang="ts">
/**
 * 首页区块编辑器（写 studio.config.features.homeBlocks，走全局 diff 保存流）。
 * 区块类型：cta 横幅 / cards 链接卡片组 / gallery 图片墙。
 * 每类只保留 1 组（固定卡片，不做多组排序/新增），条目仍可在组内上下移动。
 * 打开时若检测到同类多组：卡片组 / 图片墙合并条目到第一组，CTA 保留第一组；
 * 去重结果会出现在保存前的 diff 预览里。落盘时 cleanConfig 自动剥离 __uid。
 */
import { onMounted, ref } from 'vue'
import { NButton, NInput } from 'naive-ui'
import draggable from 'vuedraggable'
import ImageManagerModal from './ImageManagerModal.vue'
import PageSelectorModal from './PageSelectorModal.vue'
import { ensureFeatures, markDirty, useStudio } from '../store'
import { nextNavUid } from '../lib/nav'
import { api } from '../api'
import { HOME_SECTION_IDS, HOME_SECTION_LABELS, normalizeHomeOrder } from '../../../shared/homeLayout'
import type {
  HomeBlock,
  HomeCardItem,
  HomeCardsBlock,
  HomeCtaBlock,
  HomeGalleryBlock,
  HomeSectionId
} from '../../../shared/types'

type WithUid<T> = T & { __uid?: number }

/** 版式顺序用对象包一层：vuedraggable 的 item-key 需要唯一字段，字符串数组不好当 key */
interface OrderRow { id: HomeSectionId }

const studio = useStudio()
const emit = defineEmits<{ (e: 'open-feature', id: 'homeBlocks' | 'pricing'): void }>()

const ctaBlocks = ref<WithUid<HomeCtaBlock>[]>([])
const cardBlocks = ref<WithUid<HomeCardsBlock>[]>([])
const galleryBlocks = ref<WithUid<HomeGalleryBlock>[]>([])
const orderRows = ref<OrderRow[]>(HOME_SECTION_IDS.map((id) => ({ id })))

onMounted(() => {
  const t = ensureFeatures()
  // 顺序先归一：旧配置没有 homeOrder / 含未知 id 时得到完整的默认顺序
  orderRows.value = normalizeHomeOrder(t.homeOrder).map((id) => ({ id }))
  const blocks = Array.isArray(t.homeBlocks) ? (t.homeBlocks as WithUid<HomeBlock>[]) : []

  const cta = blocks.filter((b): b is WithUid<HomeCtaBlock> => b.type === 'cta')
  const cards = blocks.filter((b): b is WithUid<HomeCardsBlock> => b.type === 'cards')
  const gallery = blocks.filter((b): b is WithUid<HomeGalleryBlock> => b.type === 'gallery')

  if (cta[0]) {
    if (!cta[0].__uid) cta[0].__uid = nextNavUid()
    ctaBlocks.value.push(cta[0])
  }
  if (cards[0]) {
    if (!cards[0].__uid) cards[0].__uid = nextNavUid()
    // 同类多组 → 合并条目，保留一个卡片组
    if (cards.length > 1) cards[0].items = cards.flatMap((b) => (Array.isArray(b.items) ? b.items : []))
    cardBlocks.value.push(cards[0])
  }
  if (gallery[0]) {
    if (!gallery[0].__uid) gallery[0].__uid = nextNavUid()
    if (gallery.length > 1) gallery[0].items = gallery.flatMap((b) => (Array.isArray(b.items) ? b.items : []))
    galleryBlocks.value.push(gallery[0])
  }

  // 检测到重复组时立即归一为「每类一组」，让保存前的 diff 如实反映删除
  const kept = ctaBlocks.value.length + cardBlocks.value.length + galleryBlocks.value.length
  if (blocks.length !== kept) touch()
})

function orderedBlocks(): HomeBlock[] {
  const byType: Record<'cta' | 'cards' | 'gallery', HomeBlock[]> = {
    cta: ctaBlocks.value,
    cards: cardBlocks.value,
    gallery: galleryBlocks.value
  }
  const out: HomeBlock[] = []
  for (const row of orderRows.value) {
    if (row.id !== 'pricing') out.push(...byType[row.id])
  }
  return out
}

function touch(): void {
  // homeBlocks 的数组顺序跟随版式，方便直接看配置文件；渲染顺序以 homeOrder 为准
  ensureFeatures().homeBlocks = orderedBlocks()
  markDirty()
}

// ---------- 页面版式（四个区块的渲染顺序） ----------

function persistOrder(): void {
  ensureFeatures().homeOrder = orderRows.value.map((row) => row.id)
  touch()
}

function moveSection(i: number, dir: -1 | 1): void {
  const j = i + dir
  if (j < 0 || j >= orderRows.value.length) return
  const tmp = orderRows.value[i]
  orderRows.value[i] = orderRows.value[j]
  orderRows.value[j] = tmp
  persistOrder()
}

function sectionStatus(id: HomeSectionId): { text: string; on: boolean } {
  if (id === 'pricing') {
    const pricing = studio.config.features?.pricing
    if (!pricing?.enabled) return { text: '未启用', on: false }
    const count = (pricing.plans ?? []).filter(
      (p) => p && (p.name || p.price || (p.features?.length ?? 0) > 0)
    ).length
    return count ? { text: `${count} 个套餐`, on: true } : { text: '无有效套餐', on: false }
  }
  const list = id === 'cta' ? ctaBlocks : id === 'cards' ? cardBlocks : galleryBlocks
  return list.value.length ? { text: '已添加', on: true } : { text: '未添加', on: false }
}

/** 跳到对应功能面板（CTA/卡片组/图片墙都在「首页区块」，价格方案是独立面板） */
function openFeature(id: HomeSectionId): void {
  emit('open-feature', id === 'pricing' ? 'pricing' : 'homeBlocks')
}

function addBlock(type: HomeBlock['type']): void {
  if (type === 'cta' && ctaBlocks.value.length) return
  if (type === 'cards' && cardBlocks.value.length) return
  if (type === 'gallery' && galleryBlocks.value.length) return
  const uid = nextNavUid()
  if (type === 'cta') {
    ctaBlocks.value.push({ __uid: uid, type: 'cta', title: '', description: '', primaryText: '', primaryLink: '', secondaryText: '', secondaryLink: '' })
  } else if (type === 'cards') {
    cardBlocks.value.push({ __uid: uid, type: 'cards', title: '', items: [{ title: '' }] })
  } else {
    galleryBlocks.value.push({ __uid: uid, type: 'gallery', title: '', items: [{ image: '' }] })
  }
  touch()
}

function removeBlock(list: unknown[], i: number): void {
  list.splice(i, 1)
  touch()
}

function moveItem(list: unknown[], j: number, dir: -1 | 1): void {
  const k = j + dir
  if (k < 0 || k >= list.length) return
  const tmp = list[j]
  list[j] = list[k]
  list[k] = tmp
  touch()
}

function addItem(b: HomeCardsBlock | HomeGalleryBlock): void {
  if (b.type === 'cards') b.items.push({ title: '' })
  else b.items.push({ image: '' })
  touch()
}

function removeItem(b: HomeCardsBlock | HomeGalleryBlock, j: number): void {
  b.items.splice(j, 1)
  touch()
}

// ---------- 图片选择（卡片图标 / 墙图片共用一个弹窗，按目标定位） ----------
const imageShow = ref(false)
let imageTarget: { b: HomeBlock; j: number; key: 'icon' | 'image' } | null = null
function openImagePicker(b: HomeBlock, j: number, key: 'icon' | 'image'): void {
  imageTarget = { b, j, key }
  imageShow.value = true
}
function onImagePicked(url: string): void {
  const t = imageTarget
  if (!t) return
  if (t.b.type === 'cards' && t.key === 'icon') (t.b.items[t.j] as { icon?: string }).icon = url
  else if (t.b.type === 'gallery' && t.key === 'image') (t.b.items[t.j] as { image?: string }).image = url
  imageTarget = null
  touch()
}
function thumbOf(src?: string): string | null {
  if (!src) return null
  if (/^(https?:|data:)/.test(src)) return src
  if (!src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
}
/** 图标是图片路径还是 Emoji / 文本 */
function isImageIcon(icon?: string): boolean {
  if (!icon) return false
  if (/^(https?:\/\/|data:)/i.test(icon)) return true
  return icon.startsWith('/') && /\.(png|jpe?g|gif|svg|webp|avif)(\?.*)?$/i.test(icon)
}
function iconText(c: HomeCardItem): string {
  return c.icon && !isImageIcon(c.icon) ? c.icon : ''
}
function setIconText(c: HomeCardItem, v: string): void {
  const s = v.trim()
  // 输入图片路径时按图片图标保存，否则按 Emoji / 文本渲染
  if (/^(https?:\/\/|\/)/i.test(s) && /\.(png|jpe?g|gif|svg|webp|avif)(\?.*)?$/i.test(s)) c.icon = s
  else c.icon = v || undefined
  touch()
}
function clearIcon(c: HomeCardItem): void {
  c.icon = undefined
  touch()
}

// ---------- 页面链接选择 ----------
const pickerShow = ref(false)
let pickerTarget: { obj: Record<string, unknown>; key: string } | null = null
function openPicker(obj: Record<string, unknown>, key: string): void {
  pickerTarget = { obj, key }
  pickerShow.value = true
}
function onPicked(route: string): void {
  const t = pickerTarget
  // PageSelectorModal 已返回完整链接（站内 /xxx，外链 / mailto 原样）——不能再补 '/'，
  // 否则自定义网址会被写成 /https://… 这种死链
  if (t) t.obj[t.key] = route
  pickerTarget = null
  touch()
}
</script>

<template>
  <div>
    <!-- ============ 页面版式（四个区块的渲染顺序） ============ -->
    <div class="card layout-card">
      <div class="card-title">
        页面版式
        <span class="card-sub">拖动调整首页区块顺序；官方 Hero / 特性区固定在最前</span>
      </div>
      <draggable v-model="orderRows" item-key="id" handle=".order-drag" animation="150" @end="persistOrder">
        <template #item="{ element, index }">
          <div class="order-row">
            <span class="order-drag" title="拖拽调整顺序" aria-hidden="true">⋮⋮</span>
            <span class="order-index">{{ String(index + 1).padStart(2, '0') }}</span>
            <span class="order-name">{{ HOME_SECTION_LABELS[element.id] }}</span>
            <span class="order-status" :class="{ on: sectionStatus(element.id).on }">
              {{ sectionStatus(element.id).text }}
            </span>
            <div class="spacer" />
            <NButton size="tiny" quaternary title="上移" :disabled="index === 0" @click="moveSection(index, -1)">↑</NButton>
            <NButton size="tiny" quaternary title="下移" :disabled="index === orderRows.length - 1" @click="moveSection(index, 1)">↓</NButton>
            <NButton size="tiny" quaternary @click="openFeature(element.id)">去编辑</NButton>
          </div>
        </template>
      </draggable>
      <div class="hint layout-hint">只影响 Studio 区块之间的顺序；未启用或没有内容的区块会自动跳过。</div>
    </div>

    <!-- ============ CTA 横幅 ============ -->
    <div class="card">
      <div class="card-title">CTA 横幅 <span class="card-sub">行动号召区：标题 + 说明 + 主/次按钮</span></div>
      <template v-if="ctaBlocks.length">
        <div v-for="b in ctaBlocks" :key="b.__uid" class="block-card">
          <div class="block-head">
            <span class="block-type">CTA 横幅</span>
            <div class="spacer" />
            <NButton size="tiny" quaternary type="error" @click="removeBlock(ctaBlocks, 0)">移除</NButton>
          </div>
          <div class="block-body">
            <div class="form-item">
              <label class="form-label">标题</label>
              <NInput :value="b.title" size="small" placeholder="例如：准备好开始了吗？" @update:value="(v: string) => { b.title = v; touch() }" />
            </div>
            <div class="form-item">
              <label class="form-label">描述</label>
              <NInput :value="b.description" size="small" type="textarea" :rows="2" placeholder="一段引导文案（可选）" @update:value="(v: string) => { b.description = v; touch() }" />
            </div>
            <div class="form-item">
              <label class="form-label">主按钮</label>
              <div class="link-controls">
                <NInput :value="b.primaryText" size="small" placeholder="按钮文字" @update:value="(v: string) => { b.primaryText = v; touch() }" />
                <NInput :value="b.primaryLink" size="small" placeholder="链接 /contact" @update:value="(v: string) => { b.primaryLink = v; touch() }" />
                <NButton size="tiny" @click="openPicker(b as Record<string, unknown>, 'primaryLink')">选页面</NButton>
              </div>
            </div>
            <div class="form-item">
              <label class="form-label">次按钮</label>
              <div class="link-controls">
                <NInput :value="b.secondaryText" size="small" placeholder="按钮文字（可选）" @update:value="(v: string) => { b.secondaryText = v; touch() }" />
                <NInput :value="b.secondaryLink" size="small" placeholder="链接（可选）" @update:value="(v: string) => { b.secondaryLink = v; touch() }" />
                <NButton size="tiny" @click="openPicker(b as Record<string, unknown>, 'secondaryLink')">选页面</NButton>
              </div>
            </div>
          </div>
        </div>
      </template>
      <template v-else>
        <div class="hint block-empty">还没有 CTA 横幅，适合放「立即咨询」「免费试用」等行动号召。</div>
        <NButton size="small" dashed @click="addBlock('cta')">+ 添加 CTA 横幅</NButton>
      </template>
    </div>

    <!-- ============ 卡片组 ============ -->
    <div class="card">
      <div class="card-title">卡片组 <span class="card-sub">链接卡片集合：图标 + 标题 + 描述 + 链接</span></div>
      <template v-if="cardBlocks.length">
        <div v-for="b in cardBlocks" :key="b.__uid" class="block-card">
          <div class="block-head">
            <span class="block-type">{{ b.title || '卡片组' }}</span>
            <div class="spacer" />
            <NButton size="tiny" quaternary type="error" @click="removeBlock(cardBlocks, 0)">移除</NButton>
          </div>
          <div class="block-body">
            <div class="form-item">
              <label class="form-label">区块标题</label>
              <NInput :value="b.title" size="small" placeholder="例如：工具推荐（可选）" @update:value="(v: string) => { b.title = v; touch() }" />
            </div>
            <div v-for="(c, j) in b.items" :key="j" class="item-card item-row">
              <div class="item-media card-media">
                <button
                  type="button"
                  class="item-tile"
                  :class="{ filled: isImageIcon(c.icon) }"
                  title="从图片库选择图标（留空则显示文字首字）"
                  @click="openImagePicker(b, j, 'icon')"
                >
                  <img v-if="isImageIcon(c.icon)" :src="thumbOf(c.icon) ?? undefined" alt="" />
                  <span v-else-if="iconText(c)" class="item-emoji">{{ iconText(c) }}</span>
                  <span v-else>{{ (c.title || '?').slice(0, 1) }}</span>
                </button>
                <NInput
                  :value="iconText(c)"
                  size="tiny"
                  placeholder="Emoji / 图标"
                  title="输入 Emoji 或图标 HTML；点上方图片块可从图片库选择图片图标"
                  @update:value="(v: string) => setIconText(c, v)"
                />
                <NButton v-if="c.icon" size="tiny" quaternary type="error" @click="clearIcon(c)">清除</NButton>
                <div class="item-tools">
                  <NButton size="tiny" quaternary title="上移" :disabled="j === 0" @click="moveItem(b.items, j, -1)">↑</NButton>
                  <NButton size="tiny" quaternary title="下移" :disabled="j === b.items.length - 1" @click="moveItem(b.items, j, 1)">↓</NButton>
                  <NButton size="tiny" quaternary type="error" title="删除" @click="removeItem(b, j)">×</NButton>
                </div>
              </div>
              <div class="item-fields item-fields-rows">
                <div class="form-item">
                  <label class="form-label">标题</label>
                  <NInput :value="c.title" size="small" placeholder="卡片标题" @update:value="(v: string) => { c.title = v; touch() }" />
                </div>
                <div class="form-item">
                  <label class="form-label">链接</label>
                  <span class="input-with-btn">
                    <NInput :value="c.link" size="small" placeholder="链接（可选）" @update:value="(v: string) => { c.link = v; touch() }" />
                    <NButton size="tiny" @click="openPicker(c as Record<string, unknown>, 'link')">选页面</NButton>
                  </span>
                </div>
                <div class="form-item">
                  <label class="form-label">描述</label>
                  <NInput :value="c.details" size="small" placeholder="一句话描述（可选）" @update:value="(v: string) => { c.details = v; touch() }" />
                </div>
              </div>
            </div>
            <NButton size="small" dashed @click="addItem(b)">+ 添加卡片</NButton>
          </div>
        </div>
      </template>
      <template v-else>
        <div class="hint block-empty">还没有卡片组，适合放工具推荐、产品入口等链接集合。</div>
        <NButton size="small" dashed @click="addBlock('cards')">+ 添加卡片组</NButton>
      </template>
    </div>

    <!-- ============ 图片墙 ============ -->
    <div class="card">
      <div class="card-title">图片墙 <span class="card-sub">图片网格：图片 + 说明 + 跳转页面</span></div>
      <template v-if="galleryBlocks.length">
        <div v-for="b in galleryBlocks" :key="b.__uid" class="block-card">
          <div class="block-head">
            <span class="block-type">{{ b.title || '图片墙' }}</span>
            <div class="spacer" />
            <NButton size="tiny" quaternary type="error" @click="removeBlock(galleryBlocks, 0)">移除</NButton>
          </div>
          <div class="block-body">
            <div class="form-item">
              <label class="form-label">区块标题</label>
              <NInput :value="b.title" size="small" placeholder="例如：客户案例（可选）" @update:value="(v: string) => { b.title = v; touch() }" />
            </div>
            <div v-for="(g, j) in b.items" :key="j" class="item-card item-row">
              <div class="item-media">
                <button
                  type="button"
                  class="item-tile"
                  :class="{ filled: !!thumbOf(g.image) }"
                  title="从图片库选择图片"
                  @click="openImagePicker(b, j, 'image')"
                >
                  <img v-if="thumbOf(g.image)" :src="thumbOf(g.image)!" alt="" />
                  <span v-else>+</span>
                </button>
                <div class="item-tools">
                  <NButton size="tiny" quaternary title="上移" :disabled="j === 0" @click="moveItem(b.items, j, -1)">↑</NButton>
                  <NButton size="tiny" quaternary title="下移" :disabled="j === b.items.length - 1" @click="moveItem(b.items, j, 1)">↓</NButton>
                  <NButton size="tiny" quaternary type="error" title="删除" @click="removeItem(b, j)">×</NButton>
                </div>
              </div>
              <div class="item-fields item-fields-rows">
                <div class="form-item">
                  <label class="form-label">说明</label>
                  <NInput
                    :value="g.alt"
                    size="small"
                    placeholder="图片说明（可选，显示在图片底部）"
                    @update:value="(v: string) => { g.alt = v || undefined; touch() }"
                  />
                </div>
                <div class="form-item">
                  <label class="form-label">链接</label>
                  <div class="gallery-link">
                    <NButton size="tiny" @click="openPicker(g as Record<string, unknown>, 'link')">{{ g.link ? '更换页面' : '选择页面' }}</NButton>
                    <span v-if="g.link" class="picked-link" :title="g.link">{{ g.link }}</span>
                  </div>
                </div>
              </div>
            </div>
            <NButton size="small" dashed @click="addItem(b)">+ 添加图片</NButton>
          </div>
        </div>
      </template>
      <template v-else>
        <div class="hint block-empty">还没有图片墙，适合放客户案例、活动照片等网格展示。</div>
        <NButton size="small" dashed @click="addBlock('gallery')">+ 添加图片墙</NButton>
      </template>
    </div>

    <ImageManagerModal v-model:show="imageShow" @insert="onImagePicked" />
    <PageSelectorModal v-model:show="pickerShow" @select="onPicked" />
  </div>
</template>

<style scoped>
.layout-hint { margin-top: 10px; }
.order-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  margin-bottom: 6px;
  border: 1px solid var(--border2);
  border-radius: 8px;
  background: #fff;
}
.order-drag {
  flex-shrink: 0;
  cursor: grab;
  color: var(--text4);
  font-size: 16px;
  line-height: 1;
  letter-spacing: -2px;
  user-select: none;
}
.order-drag:active { cursor: grabbing; }
.order-index {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
  color: var(--text4);
}
.order-name { font-size: 13px; font-weight: 600; color: var(--text2); }
.order-status { font-size: 11px; color: var(--text4); white-space: nowrap; }
.order-status.on { color: var(--primary); }
.block-empty { padding: 8px 0 12px; }
.block-card {
  border: 1px solid var(--border);
  border-radius: var(--r10);
  margin-bottom: 12px;
  overflow: hidden;
}
.block-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  background: var(--soft);
  border-bottom: 1px solid var(--border2);
}
.block-type {
  font-size: 13px;
  font-weight: 600;
  color: var(--text2);
}
.block-body { padding: 12px 14px; }
.form-item {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.form-label {
  width: 72px;
  flex-shrink: 0;
  margin: 0;
  text-align: right;
  font-size: 13px;
  color: var(--text2);
}
.form-item > :deep(.n-input),
.form-item > .input-with-btn { flex: 1; min-width: 0; }
.item-fields-rows { display: flex; flex-direction: column; gap: 10px; }
.item-fields-rows .form-item { margin-bottom: 0; }
/* 条目：左侧只放图片选择，右侧整个表单 */
.item-row { display: flex; align-items: flex-start; gap: 12px; }
.item-media { display: flex; flex-direction: column; align-items: center; gap: 6px; flex-shrink: 0; }
.card-media { width: 120px; }
.card-media > :deep(.n-input) { width: 100%; }
.item-emoji {
  font-size: 24px;
  line-height: 1;
  font-family: "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif;
}
.item-tools { display: flex; gap: 2px; }
.item-row .item-fields-rows,
.item-row .gallery-link { flex: 1; min-width: 0; }
.item-row .gallery-link { align-self: center; }
.gallery-link { display: flex; align-items: center; gap: 8px; min-width: 0; }
.picked-link { font-size: 12px; color: var(--text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}
.link-controls > :deep(.n-input) { flex: 1; min-width: 0; }
.item-card {
  border: 1px solid var(--border2);
  border-radius: 8px;
  padding: 9px 10px 12px;
  margin-bottom: 8px;
  background: var(--soft);
}
.input-with-btn { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; }
.input-with-btn > :deep(.n-input) { flex: 1; min-width: 0; }
.item-tile {
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px dashed #d5d9de;
  border-radius: 8px;
  background: var(--soft);
  color: var(--text4);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: pointer;
  font-size: 16px;
}
.item-row .item-tile { width: 56px; height: 56px; font-size: 22px; }
.item-tile:hover { border-color: var(--primary); color: var(--primary); }
.item-tile.filled { border-style: solid; border-color: var(--border); background: #fff; }
.item-tile img { width: 100%; height: 100%; object-fit: cover; }
.spacer { flex: 1; }
</style>
