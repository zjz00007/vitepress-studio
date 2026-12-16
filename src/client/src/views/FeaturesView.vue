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
 * 面板按需挂载：`PANEL_COMPONENTS`（Record<FeatureId, Component>）是 id → 组件的唯一映射，
 * 同一时刻只实例化当前面板，且每个面板用 defineAsyncComponent 独立加载；此前用 v-show 把所有面板
 * 都挂载、又静态 import 进同一个路由 chunk，重型编辑器（CodeMirror 等）会被一起拉起来。
 * 加功能漏接面板会直接编译失败，不再靠模板字面量。
 *
 * 两类载体（见 shared/features.ts）：
 * - theme：首页区块 / 价格方案 / 富页脚 / 广告位，由生成的客户端主题文件承载（custom 主题需融合模式）；
 * - runtime：llms / seo / sitemap / robots，由托管包装内嵌运行时承载（仅托管模式）。
 *
 * 所有改动写 studio.config.features，走 ConfigSaveBar 的 diff 保存流。
 */
import { computed, defineAsyncComponent, h, nextTick, ref } from 'vue'
import type { Component } from 'vue'
import { NButton, NSelect, NSpin, NSwitch } from 'naive-ui'
import type { SelectGroupOption } from 'naive-ui'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'
import { markDirty, navigate, useStudio } from '../store'
import { useFeatureContext } from '../composables/featureState'
import {
  FEATURE_GROUPS,
  canUseCarrier,
  carrierDisabledReason,
  featureCountLabel,
  featureNavMeta,
  resolveFeatureState,
  setFeatureEnabled
} from '../../../shared/features'
import type { FeatureCarrier, FeatureGroup, FeatureIcon, FeatureId, FeatureMeta } from '../../../shared/features'
// 面板内容类样式集中在全局表：SFC scoped 样式无法作用到子组件内部
import '../styles/features.css'

const studio = useStudio()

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

/** 功能 id → 元数据 + 所属分组（左栏、详情头、移动端下拉共用一份） */
const FEATURE_INDEX = new Map<FeatureId, { meta: FeatureMeta; group: FeatureGroup }>()
for (const group of FEATURE_GROUPS) {
  for (const item of group.items) FEATURE_INDEX.set(item.id, { meta: item, group })
}
const ALL_FEATURES = FEATURE_GROUPS.flatMap((g) => g.items)

/** 项目状态 → 适用性上下文（与 App.vue 的保存前预检共用同一套判据） */
const featureCtx = useFeatureContext()

const activeId = ref<FeatureId>('homeBlocks')

/**
 * 面板按需加载：每个面板独立 chunk，同一时刻只下载当前面板。
 * 以前 8 个面板全部静态 import，全落在 FeaturesView 的路由 chunk 里，
 * 功能越加越多、首屏越慢；现在只有真正点开的面板才加载。
 */
const PANEL_LOADING: Component = {
  name: 'FeaturePanelLoading',
  render: () => h('div', { class: 'panel-loading' }, [h(NSpin, { size: 'small' })])
}

function asyncPanel(loader: () => Promise<{ default: Component }>): Component {
  return defineAsyncComponent({
    loader,
    loadingComponent: PANEL_LOADING,
    // 120ms 内加载完不闪加载态；发版后旧 chunk 404 时重试两次再报错
    delay: 120,
    timeout: 30000,
    onError(_error, retry, fail, attempts) {
      if (attempts <= 2) retry()
      else fail()
    }
  })
}

/**
 * 功能 id → 详情面板组件。
 * `Record<FeatureId, Component>` 就是编译期护栏：新增功能却忘了接面板时 tsc 直接报错，
 * 不会像模板里的 `v-show` 分支那样静默点进去一片空白。
 * 只挂载当前面板（非 v-show 全量挂载），且每个面板异步加载（见 asyncPanel）。
 */
const PANEL_COMPONENTS: Record<FeatureId, Component> = {
  homeBlocks: asyncPanel(() => import('../components/HomeBlocksEditor.vue')),
  pricing: asyncPanel(() => import('../components/PricingEditor.vue')),
  footer: asyncPanel(() => import('../components/features/FooterPanel.vue')),
  ads: asyncPanel(() => import('../components/features/AdsPanel.vue')),
  llms: asyncPanel(() => import('../components/features/LlmsPanel.vue')),
  seo: asyncPanel(() => import('../components/features/SeoPanel.vue')),
  sitemap: asyncPanel(() => import('../components/features/SitemapPanel.vue')),
  robots: asyncPanel(() => import('../components/features/RobotsPanel.vue'))
}
const activePanel = computed(() => PANEL_COMPONENTS[activeId.value])

const activeMeta = computed(() => FEATURE_INDEX.get(activeId.value)!.meta)
const activeAvailable = computed(() => canUseCarrier(activeMeta.value.carrier, featureCtx.value))
const activeState = computed(() => featureState(activeId.value))
/** 详情头主开关的值（只看 on；无内容时另由 effective 提示，不把开关画成未启用） */
const activeOn = computed(() => resolveFeatureState(studio.config, activeId.value).on)
/** 载体不可用且功能未启用时，正文只留前置条件说明；已启用则允许继续编辑（修好前置条件后自动生效） */
const showBody = computed(() => activeAvailable.value || activeOn.value)

const rootEl = ref<HTMLElement | null>(null)

// ---------- 状态判定 ----------

type FeatureState = 'on' | 'off' | 'blocked' | 'stale'

function featureState(id: FeatureId): FeatureState {
  const entry = FEATURE_INDEX.get(id)!
  // 唯一判据：shared/features.ts 的 resolveFeatureState（开关 / 有内容 的差异都在那里定义）
  const on = resolveFeatureState(studio.config, id).on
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
  const st = featureState(id)
  if (st === 'stale') return { text: '不生效', warn: true }
  if (st === 'blocked') return null
  // 数量 / 内容缺失警告统一由 shared/features.ts 派生（与左栏、详情头同一口径）
  return featureNavMeta(studio.config, id)
}

/** 左栏渲染模型：一次算好状态/次级信息/提示，模板不再逐项重复调用判定函数 */
const navGroups = computed(() =>
  FEATURE_GROUPS.map((g) => ({
    id: g.id,
    name: g.name,
    desc: g.desc,
    ready: groupReady(g.carrier),
    hint: groupShortHint(g.carrier),
    items: g.items.map((it) => {
      const meta = navMeta(it.id)
      return {
        id: it.id,
        name: it.name,
        icon: it.icon,
        state: featureState(it.id),
        metaText: meta?.text ?? null,
        warn: meta?.warn === true,
        title: navTitle(it)
      }
    })
  }))
)

const enabledCount = computed(
  () => ALL_FEATURES.filter((it) => resolveFeatureState(studio.config, it.id).on).length
)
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

/** 子面板请求切换到另一个功能（价格方案 ↔ 首页区块的版式调整入口） */
function openFeature(id: FeatureId): void {
  selectFeature(id)
}

function goFix(carrier: FeatureCarrier): void {
  navigate(carrier === 'theme' ? 'theme' : 'project')
}

function fixLabel(carrier: FeatureCarrier): string {
  return carrier === 'theme' ? '去启用融合模式' : '去启用托管'
}

// ---------- 详情头主控件（不同功能的数据模型不同，不做假统一开关） ----------

/** 带 enabled 的功能统一走 shared/features.setFeatureEnabled；homeBlocks / seo 用各自的编辑逻辑 */
function onMasterToggle(on: boolean): void {
  if (setFeatureEnabled(studio.config, activeId.value, on)) markDirty()
}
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
        <div v-for="g in navGroups" :key="g.id" class="nav-group">
          <div class="pane-head nav-group-head" :title="g.desc">
            <span>{{ g.name }}</span>
            <span v-if="!g.ready" class="nav-group-hint">{{ g.hint }}</span>
          </div>
          <button
            v-for="it in g.items"
            :key="it.id"
            type="button"
            class="side-item nav-item"
            :class="{ active: activeId === it.id }"
            :aria-current="activeId === it.id ? 'true' : undefined"
            :title="it.title"
            @click="selectFeature(it.id)"
          >
            <span class="nav-icon">
              <svg class="icon" viewBox="0 0 24 24" v-html="ICONS[it.icon]" />
            </span>
            <span class="side-name">{{ it.name }}</span>
            <span v-if="it.metaText" class="nav-meta" :class="{ warn: it.warn }">{{ it.metaText }}</span>
            <svg
              v-if="it.state === 'blocked'"
              class="icon nav-lock"
              viewBox="0 0 24 24"
              v-html="ICON_LOCK"
            />
            <i v-else class="nav-dot" :class="it.state" />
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
              v-if="activeMeta.master === 'switch'"
              :value="activeOn"
              :disabled="!activeAvailable"
              :title="activeAvailable ? '启用 / 关闭该功能' : '当前不可用'"
              @update:value="onMasterToggle"
            />
            <span v-else-if="activeMeta.master === 'count'" class="count-chip">
              {{ featureCountLabel(studio.config, activeId) }}
            </span>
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
          <!-- 只挂载当前功能的面板（面板映射由 PANEL_COMPONENTS 的 Record 类型兜住漏登记） -->
          <component :is="activePanel" @open-feature="openFeature" />
        </div>

        <div class="detail-save">
          <ConfigSaveBar />
        </div>
      </section>
    </div>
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

/* 面板容器（面板内部样式见 styles/features.css） */
.panels { padding: 10px 0 20px 0; }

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
}
</style>
