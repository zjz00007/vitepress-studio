<script setup lang="ts">
/**
 * 价格方案编辑器（写 studio.config.features.pricing，走全局 diff 保存流）。
 * 一个区块包含：标题 / 副标题 + 若干套餐卡片；套餐内可配置价格、按钮与权益清单。
 * 权益项 included=false 表示「未包含」，站点上显示为灰色减号。
 */
import { computed, ref } from 'vue'
import { NButton, NCheckbox, NInput, NSwitch, createDiscreteApi } from 'naive-ui'
import ImageManagerModal from './ImageManagerModal.vue'
import PageSelectorModal from './PageSelectorModal.vue'
import { ensureFeatures, markDirty, useStudio } from '../store'
import { api } from '../api'
import type { StudioPricingPlan } from '../../../shared/types'

const { dialog } = createDiscreteApi(['dialog'])
const emit = defineEmits<{ (e: 'open-feature', id: 'homeBlocks'): void }>()
const studio = useStudio()
const pricing = computed(() => studio.config.features?.pricing)
const plans = computed<StudioPricingPlan[]>(() => pricing.value?.plans ?? [])

function ensurePricing() {
  const f = ensureFeatures()
  if (!f.pricing) f.pricing = {}
  if (!Array.isArray(f.pricing.plans)) f.pricing.plans = []
  return f.pricing
}

function touch(): void {
  markDirty()
}

// ---------- 套餐增删 / 排序 ----------

function addPlan(): void {
  ensurePricing().plans!.push({ name: '', features: [] })
  touch()
}

function removePlan(i: number): void {
  dialog.warning({
    title: '删除这个套餐？',
    content: '删除后还需点底部「保存」才会写入站点配置。',
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => {
      ensurePricing().plans!.splice(i, 1)
      touch()
    }
  })
}

function movePlan(i: number, dir: -1 | 1): void {
  const list = ensurePricing().plans!
  const j = i + dir
  if (j < 0 || j >= list.length) return
  const tmp = list[i]
  list[i] = list[j]
  list[j] = tmp
  touch()
}

function setRecommended(plan: StudioPricingPlan, on: boolean): void {
  plan.recommended = on
  if (on && !plan.recommendedText) plan.recommendedText = '推荐'
  touch()
}

// ---------- 权益项 ----------

function addFeature(plan: StudioPricingPlan): void {
  if (!Array.isArray(plan.features)) plan.features = []
  plan.features.push({ text: '', included: true })
  touch()
}

function removeFeature(plan: StudioPricingPlan, i: number): void {
  plan.features?.splice(i, 1)
  touch()
}

function setFeatureIncluded(plan: StudioPricingPlan, i: number, on: boolean): void {
  const item = plan.features?.[i]
  if (item) item.included = on
  touch()
}

// ---------- 图标选择（图片 / Emoji·文本分流） ----------

const imageShow = ref(false)
let imagePlan: StudioPricingPlan | null = null

function openImagePicker(plan: StudioPricingPlan): void {
  imagePlan = plan
  imageShow.value = true
}

function onImagePicked(url: string): void {
  if (imagePlan) {
    imagePlan.icon = url
    imagePlan = null
    touch()
  }
}

function thumbOf(src?: string): string | null {
  if (!src) return null
  if (/^(https?:|data:)/.test(src)) return src
  if (!src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
}

function isImageIcon(icon?: string): boolean {
  if (!icon) return false
  if (/^(https?:\/\/|data:)/i.test(icon)) return true
  return icon.startsWith('/') && /\.(png|jpe?g|gif|svg|webp|avif)(\?.*)?$/i.test(icon)
}

function iconText(plan: StudioPricingPlan): string {
  return plan.icon && !isImageIcon(plan.icon) ? plan.icon : ''
}

function setIconText(plan: StudioPricingPlan, v: string): void {
  const s = v.trim()
  if (/^(https?:\/\/|\/)/i.test(s) && /\.(png|jpe?g|gif|svg|webp|avif)(\?.*)?$/i.test(s)) plan.icon = s
  else plan.icon = v || undefined
  touch()
}

function clearIcon(plan: StudioPricingPlan): void {
  delete plan.icon
  touch()
}

// ---------- 页面链接选择 ----------

const pickerShow = ref(false)
let pickerPlan: StudioPricingPlan | null = null

function openPicker(plan: StudioPricingPlan): void {
  pickerPlan = plan
  pickerShow.value = true
}

function onPicked(route: string): void {
  if (pickerPlan) {
    // PageSelectorModal 已返回完整链接（站内 /xxx，外链原样），不再补前缀
    pickerPlan.buttonLink = route
    pickerPlan = null
    touch()
  }
}
</script>

<template>
  <div>
    <div class="layout-tip">
      <span>价格方案在首页中的位置，可在「首页区块 → 页面版式」里与其他区块一起调整。</span>
      <NButton size="tiny" @click="emit('open-feature', 'homeBlocks')">调整位置</NButton>
    </div>

    <div class="card">
      <div class="card-title">区块文案 <span class="card-sub">展示在套餐卡片上方</span></div>
      <div class="form-item">
        <label class="form-label">主标题</label>
        <NInput
          :value="pricing?.title"
          size="small"
          placeholder="例如：按需选购，选择适合你的方案"
          @update:value="(v: string) => { ensurePricing().title = v; touch() }"
        />
      </div>
      <div class="form-item">
        <label class="form-label">副标题</label>
        <NInput
          :value="pricing?.description"
          size="small"
          type="textarea"
          :rows="2"
          placeholder="一段补充说明（可选）"
          @update:value="(v: string) => { ensurePricing().description = v; touch() }"
        />
      </div>
    </div>

    <div v-for="(plan, i) in plans" :key="i" class="card plan-card">
      <div class="plan-head">
        <span class="plan-badge">{{ i + 1 }}</span>
        <span class="plan-name">{{ plan.name || '未命名套餐' }}</span>
        <span v-if="plan.recommended" class="plan-flag">推荐</span>
        <div class="spacer" />
        <NButton size="tiny" quaternary title="上移" :disabled="i === 0" @click="movePlan(i, -1)">↑</NButton>
        <NButton size="tiny" quaternary title="下移" :disabled="i === plans.length - 1" @click="movePlan(i, 1)">↓</NButton>
        <NButton size="tiny" quaternary type="error" @click="removePlan(i)">删除</NButton>
      </div>

      <div class="plan-body">
        <div class="form-item">
          <label class="form-label">套餐名称</label>
          <NInput
            :value="plan.name"
            size="small"
            placeholder="例如：专业版"
            @update:value="(v: string) => { plan.name = v; touch() }"
          />
        </div>
        <div class="form-item">
          <label class="form-label">图标</label>
          <div class="icon-control">
            <button
              type="button"
              class="item-tile"
              :class="{ filled: isImageIcon(plan.icon) }"
              title="从图片库选择图标"
              @click="openImagePicker(plan)"
            >
              <img v-if="isImageIcon(plan.icon)" :src="thumbOf(plan.icon) ?? undefined" alt="" />
              <span v-else-if="iconText(plan)" class="item-emoji">{{ iconText(plan) }}</span>
              <span v-else>+</span>
            </button>
            <NInput
              :value="iconText(plan)"
              size="small"
              placeholder="Emoji / 图标（点左侧图片块可选图）"
              @update:value="(v: string) => setIconText(plan, v)"
            />
            <NButton v-if="plan.icon" size="tiny" quaternary type="error" @click="clearIcon(plan)">清除</NButton>
          </div>
        </div>
        <div class="form-item">
          <label class="form-label">适用说明</label>
          <NInput
            :value="plan.description"
            size="small"
            placeholder="例如：适用于中型业务规模的应用"
            @update:value="(v: string) => { plan.description = v; touch() }"
          />
        </div>
        <div class="form-item">
          <label class="form-label">价格</label>
          <div class="price-control">
            <NInput
              :value="plan.price"
              size="small"
              placeholder="例如：¥ 199 / 免费"
              @update:value="(v: string) => { plan.price = v; touch() }"
            />
            <NInput
              :value="plan.priceSuffix"
              size="small"
              placeholder="后缀，例如 / 月"
              @update:value="(v: string) => { plan.priceSuffix = v; touch() }"
            />
          </div>
        </div>
        <div class="form-item">
          <label class="form-label">价格说明</label>
          <NInput
            :value="plan.note"
            size="small"
            placeholder="例如：按年付 ¥ 1990，立省 2 个月"
            @update:value="(v: string) => { plan.note = v; touch() }"
          />
        </div>
        <div class="form-item">
          <label class="form-label">按钮</label>
          <div class="link-controls">
            <NInput
              :value="plan.buttonText"
              size="small"
              placeholder="按钮文字，例如：订阅专业版"
              @update:value="(v: string) => { plan.buttonText = v; touch() }"
            />
            <NInput
              :value="plan.buttonLink"
              size="small"
              placeholder="链接 /contact"
              @update:value="(v: string) => { plan.buttonLink = v; touch() }"
            />
            <NButton size="tiny" @click="openPicker(plan)">选页面</NButton>
          </div>
        </div>
        <div class="form-item">
          <label class="form-label">推荐档</label>
          <div class="recommend-control">
            <NSwitch size="small" :value="plan.recommended === true" @update:value="(v: boolean) => setRecommended(plan, v)" />
            <NInput
              v-if="plan.recommended"
              :value="plan.recommendedText"
              size="small"
              placeholder="角标文字，缺省「推荐」"
              @update:value="(v: string) => { plan.recommendedText = v; touch() }"
            />
            <span v-else class="hint">开启后该套餐以品牌色高亮并显示角标。</span>
          </div>
        </div>

        <div class="features-head">
          <span class="form-label">权益清单</span>
          <span class="hint">勾选 = 包含；取消勾选 = 显示为未包含。</span>
        </div>
        <div v-for="(item, fi) in plan.features ?? []" :key="fi" class="feature-row">
          <NCheckbox
            size="small"
            :checked="item.included !== false"
            @update:checked="(v: boolean) => setFeatureIncluded(plan, fi, v)"
          />
          <NInput
            :value="item.text"
            size="small"
            placeholder="例如：500 万 Token / 月"
            @update:value="(v: string) => { item.text = v; touch() }"
          />
          <NButton size="tiny" quaternary type="error" title="删除" @click="removeFeature(plan, fi)">×</NButton>
        </div>
        <NButton size="small" dashed @click="addFeature(plan)">+ 添加权益</NButton>
      </div>
    </div>

    <div v-if="!plans.length" class="hint plan-empty">还没有套餐，添加套餐后即可配置价格与权益。</div>
    <NButton size="small" dashed @click="addPlan">+ 添加套餐</NButton>

    <ImageManagerModal v-model:show="imageShow" @insert="onImagePicked" />
    <PageSelectorModal v-model:show="pickerShow" @select="onPicked" />
  </div>
</template>

<style scoped>
.layout-tip {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding: 9px 12px;
  border: 1px solid var(--border2);
  border-radius: 8px;
  background: var(--soft);
  font-size: 12px;
  color: var(--text2);
}
.plan-card { padding-bottom: 14px; }
.plan-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  margin: 0 -14px 12px;
  background: var(--soft);
  border-bottom: 1px solid var(--border2);
}
.plan-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #e8eaee;
  color: var(--text3);
  font-size: 11px;
  flex-shrink: 0;
}
.plan-name { font-size: 13px; font-weight: 600; color: var(--text2); }
.plan-flag {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--primary-soft);
  color: var(--primary-active);
  font-size: 11px;
  font-weight: 600;
}
.plan-body { padding: 0 2px; }
.plan-empty { padding: 10px 0 12px; }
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
.form-item > .icon-control,
.form-item > .price-control,
.form-item > .link-controls,
.form-item > .recommend-control { flex: 1; min-width: 0; }
.icon-control,
.price-control,
.link-controls,
.recommend-control { display: flex; align-items: center; gap: 8px; }
.icon-control > :deep(.n-input),
.price-control > :deep(.n-input),
.link-controls > :deep(.n-input),
.recommend-control > :deep(.n-input) { flex: 1; min-width: 0; }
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
  flex-shrink: 0;
}
.item-tile:hover { border-color: var(--primary); color: var(--primary); }
.item-tile.filled { border-style: solid; border-color: var(--border); background: #fff; }
.item-tile img { width: 100%; height: 100%; object-fit: cover; }
.item-emoji {
  font-size: 22px;
  line-height: 1;
  font-family: "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif;
}
.features-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 18px 0 10px;
  padding-top: 14px;
  border-top: 1px solid var(--border2);
}
.feature-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.feature-row > :deep(.n-input) { flex: 1; min-width: 0; }
.spacer { flex: 1; }
</style>
