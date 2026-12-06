<script setup lang="ts">
/**
 * 首页区块编辑器（写 studio.config.theme.homeBlocks，走全局 diff 保存流）。
 * 区块类型：cta 横幅 / cards 链接卡片组 / gallery 图片墙；
 * 每类区块一个独立 card，便于识别组件集合；同类可拖拽排序，
 * 落盘顺序固定为 CTA 横幅 → 卡片组 → 图片墙。条目行内可上下移。
 * 落盘时 cleanConfig 自动剥离 __uid。
 */
import { onMounted, ref } from 'vue'
import draggable from 'vuedraggable'
import { NButton, NInput } from 'naive-ui'
import ImageManagerModal from './ImageManagerModal.vue'
import PageSelectorModal from './PageSelectorModal.vue'
import { ensureTheme, markDirty } from '../store'
import { nextNavUid } from '../lib/nav'
import { api } from '../api'
import type {
  HomeBlock,
  HomeCardsBlock,
  HomeCtaBlock,
  HomeGalleryBlock
} from '../../../shared/types'

type WithUid<T> = T & { __uid?: number }

const ctaBlocks = ref<WithUid<HomeCtaBlock>[]>([])
const cardBlocks = ref<WithUid<HomeCardsBlock>[]>([])
const galleryBlocks = ref<WithUid<HomeGalleryBlock>[]>([])

onMounted(() => {
  const t = ensureTheme()
  if (!Array.isArray(t.homeBlocks)) t.homeBlocks = []
  for (const b of t.homeBlocks) {
    const item = b as WithUid<HomeBlock>
    if (!item.__uid) item.__uid = nextNavUid()
    if (b.type === 'cta') ctaBlocks.value.push(b as WithUid<HomeCtaBlock>)
    else if (b.type === 'cards') cardBlocks.value.push(b as WithUid<HomeCardsBlock>)
    else if (b.type === 'gallery') galleryBlocks.value.push(b as WithUid<HomeGalleryBlock>)
  }
})

function touch(): void {
  ensureTheme().homeBlocks = [...ctaBlocks.value, ...cardBlocks.value, ...galleryBlocks.value] as HomeBlock[]
  markDirty()
}

function addBlock(type: HomeBlock['type']): void {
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

// ---------- 页面链接选择 ----------
const pickerShow = ref(false)
let pickerTarget: { obj: Record<string, unknown>; key: string } | null = null
function openPicker(obj: Record<string, unknown>, key: string): void {
  pickerTarget = { obj, key }
  pickerShow.value = true
}
function onPicked(route: string): void {
  const t = pickerTarget
  if (t) t.obj[t.key] = route.startsWith('/') ? route : '/' + route
  pickerTarget = null
  touch()
}
</script>

<template>
  <div>
    <!-- ============ CTA 横幅 ============ -->
    <div class="card">
      <div class="card-title">CTA 横幅 <span class="card-sub">行动号召区：标题 + 说明 + 主/次按钮</span></div>
      <draggable v-if="ctaBlocks.length" :list="ctaBlocks" item-key="__uid" handle=".block-drag" animation="200" @end="touch">
        <template #item="{ element: b, index: i }">
          <div class="block-card">
            <div class="block-head">
              <button type="button" class="block-drag" title="拖拽排序">⠿</button>
              <span class="row-index">{{ i + 1 }}</span>
              <span class="block-type">CTA 横幅 {{ i + 1 }}</span>
              <div class="spacer" />
              <NButton size="tiny" quaternary type="error" @click="removeBlock(ctaBlocks, i)">删除</NButton>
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
      </draggable>
      <div v-else class="hint block-empty">还没有 CTA 横幅，适合放「立即咨询」「免费试用」等行动号召。</div>
      <NButton size="small" dashed @click="addBlock('cta')">+ 添加 CTA 横幅</NButton>
    </div>

    <!-- ============ 卡片组 ============ -->
    <div class="card">
      <div class="card-title">卡片组 <span class="card-sub">链接卡片集合：图标 + 标题 + 描述 + 链接</span></div>
      <draggable v-if="cardBlocks.length" :list="cardBlocks" item-key="__uid" handle=".block-drag" animation="200" @end="touch">
        <template #item="{ element: b, index: i }">
          <div class="block-card">
            <div class="block-head">
              <button type="button" class="block-drag" title="拖拽排序">⠿</button>
              <span class="row-index">{{ i + 1 }}</span>
              <span class="block-type">{{ b.title || '卡片组 ' + (i + 1) }}</span>
              <div class="spacer" />
              <NButton size="tiny" quaternary type="error" @click="removeBlock(cardBlocks, i)">删除</NButton>
            </div>
            <div class="block-body">
              <div class="form-item">
                <label class="form-label">区块标题</label>
                <NInput :value="b.title" size="small" placeholder="例如：工具推荐（可选）" @update:value="(v: string) => { b.title = v; touch() }" />
              </div>
              <div v-for="(c, j) in b.items" :key="j" class="item-card item-row">
                <div class="item-media">
                  <button
                    type="button"
                    class="item-tile"
                    :class="{ filled: !!thumbOf(c.icon) }"
                    title="从图片库选择图标（留空则显示文字首字）"
                    @click="openImagePicker(b, j, 'icon')"
                  >
                    <img v-if="thumbOf(c.icon)" :src="thumbOf(c.icon)!" alt="" />
                    <span v-else>{{ (c.title || '?').slice(0, 1) }}</span>
                  </button>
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
      </draggable>
      <div v-else class="hint block-empty">还没有卡片组，适合放工具推荐、产品入口等链接集合。</div>
      <NButton size="small" dashed @click="addBlock('cards')">+ 添加卡片组</NButton>
    </div>

    <!-- ============ 图片墙 ============ -->
    <div class="card">
      <div class="card-title">图片墙 <span class="card-sub">图片网格：图片 + 选择跳转页面</span></div>
      <draggable v-if="galleryBlocks.length" :list="galleryBlocks" item-key="__uid" handle=".block-drag" animation="200" @end="touch">
        <template #item="{ element: b, index: i }">
          <div class="block-card">
            <div class="block-head">
              <button type="button" class="block-drag" title="拖拽排序">⠿</button>
              <span class="row-index">{{ i + 1 }}</span>
              <span class="block-type">{{ b.title || '图片墙 ' + (i + 1) }}</span>
              <div class="spacer" />
              <NButton size="tiny" quaternary type="error" @click="removeBlock(galleryBlocks, i)">删除</NButton>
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
                <div class="gallery-link">
                  <NButton size="tiny" @click="openPicker(g as Record<string, unknown>, 'link')">{{ g.link ? '更换页面' : '选择页面' }}</NButton>
                  <span v-if="g.link" class="picked-link" :title="g.link">{{ g.link }}</span>
                </div>
              </div>
              <NButton size="small" dashed @click="addItem(b)">+ 添加图片</NButton>
            </div>
          </div>
        </template>
      </draggable>
      <div v-else class="hint block-empty">还没有图片墙，适合放客户案例、活动照片等网格展示。</div>
      <NButton size="small" dashed @click="addBlock('gallery')">+ 添加图片墙</NButton>
    </div>

    <ImageManagerModal v-model:show="imageShow" @insert="onImagePicked" />
    <PageSelectorModal v-model:show="pickerShow" @select="onPicked" />
  </div>
</template>

<style scoped>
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
.block-drag {
  border: none;
  background: none;
  color: var(--text4);
  cursor: grab;
  font-size: 14px;
  padding: 0 2px;
}
.block-drag:hover { color: var(--primary); }
.block-type {
  font-size: 13px;
  font-weight: 600;
  color: var(--text2);
}
.block-body { padding: 12px 14px; }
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
