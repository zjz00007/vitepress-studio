<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  NAlert,
  NButton,
  NCheckbox,
  NCheckboxGroup,
  NCollapse,
  NCollapseItem,
  NCode,
  NModal,
  NSpin,
  NTag,
  createDiscreteApi
} from 'naive-ui'
import { api, ApiError } from '../api'
import { loadAll } from '../store'
import { reportSmoke } from '../lib/smoke'
import type { DiffEntry, MigratePreviewResponse, StudioFeatures } from '../../../shared/types'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ (e: 'update:show', v: boolean): void }>()

const { message, dialog } = createDiscreteApi(['message', 'dialog'])

const preview = ref<MigratePreviewResponse | null>(null)
const loading = ref(false)
const applying = ref(false)

const selectedKeys = ref<string[]>([])
const activeFeatures = ref<string[]>([])
const wantManaged = ref(false)

const KEY_LABELS: Record<string, string> = {
  title: '站点标题',
  titleTemplate: '标题模板',
  description: '站点描述',
  lang: '界面语言',
  base: '部署路径',
  siteUrl: '站点网址',
  head: 'Head 标签',
  cleanUrls: '简洁网址',
  ignoreDeadLinks: '忽略失效链接',
  appearance: '深色模式策略',
  lastUpdated: '最后更新时间',
  themeConfig: '主题配置（导航 / 侧边栏 / Logo 等）'
}
const keyLabel = (k: string): string => KEY_LABELS[k] ?? k

const dynamicSelected = computed(() =>
  (preview.value?.adopt ?? []).filter((a) => a.dynamic && selectedKeys.value.includes(a.key))
)
const anyFeatureOn = computed(() => activeFeatures.value.length > 0)
const siteUrlMissing = computed(() => {
  const p = preview.value
  if (!p) return false
  const f = p.proposed.features
  const on = anyFeatureOn.value || !!(f && Object.keys(f).length > 0)
  return on && !p.proposed.siteUrl
})

/** Studio 版已被用户实现顶掉/跳过的能力说明（如实告知，不给无效勾选框） */
const ownedNotes = computed(() => {
  const p = preview.value
  if (!p) return [] as string[]
  const notes: string[] = []
  if (p.featuresOwned.llms) notes.push('你的构建已生成 llms.txt，Studio 不会覆盖它（如需改由 Studio 管理，先移除对应构建逻辑）')
  if (p.featuresOwned.seo) notes.push('你的 transformHead 已输出页面 head：Studio 仅补齐缺失项，重复项以你的配置为准')
  if (p.featuresOwned.sitemap) notes.push('你的配置已自带 sitemap，Studio 版会被跳过，不会覆盖你的 sitemap')
  return notes
})

/** 勾选框只在「Studio 版真能产生新效果」时出现 */
function showFeature(k: 'llms' | 'seo' | 'sitemap'): boolean {
  const p = preview.value
  if (!p || !p.featuresHint[k]) return false
  // llms / sitemap 在已有实现下是纯空操作；seo 仍可补齐缺失的 og/twitter 标签
  if (k !== 'seo' && p.featuresOwned[k]) return false
  return true
}

async function refreshPreview(): Promise<void> {
  loading.value = true
  try {
    const prev = preview.value?.proposed?.features
    // 未勾选的开关沿用磁盘上的既有值，避免只切一个 feature 就把其它 feature 抹掉
    const llms = activeFeatures.value.includes('llms') ? { enabled: true } : prev?.llms
    const seo = activeFeatures.value.includes('seo')
      ? { perPageMeta: true, autoDescription: true }
      : prev?.seo
    const sitemap = activeFeatures.value.includes('sitemap')
      ? { enabled: true, lastmodFromFile: true }
      : prev?.sitemap
    const features: StudioFeatures | undefined = anyFeatureOn.value
      ? { ...(llms ? { llms } : {}), ...(seo ? { seo } : {}), ...(sitemap ? { sitemap } : {}) }
      : undefined
    preview.value = await api.migratePreview({
      keys: selectedKeys.value,
      features,
      enableManaged: wantManaged.value
    })
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    loading.value = false
  }
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let initializing = false
function scheduleRefresh(): void {
  if (initializing) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => void refreshPreview(), 250)
}

watch(selectedKeys, scheduleRefresh, { deep: true })
watch(activeFeatures, scheduleRefresh, { deep: true })
watch(wantManaged, scheduleRefresh)

watch(
  () => props.show,
  async (v) => {
    if (!v) {
      preview.value = null
      return
    }
    loading.value = true
    initializing = true
    try {
      preview.value = await api.migratePreview({ enableManaged: true })
      if (preview.value.evaluated) {
        selectedKeys.value = [...preview.value.selected]
        wantManaged.value = preview.value.enableManaged
        const h = preview.value.featuresHint
        const o = preview.value.featuresOwned
        // 只预勾选 Studio 版真能产生新效果的开关（已有等价实现的会是空操作）
        activeFeatures.value = (['llms', 'seo', 'sitemap'] as const).filter(
          (k) => h[k] && (k === 'seo' || !o[k])
        )
        // 首次探测到 features 建议时刷新一次，把开关并入 proposed
        if (activeFeatures.value.length > 0) await refreshPreview()
      }
    } catch (e) {
      message.error((e as Error).message)
      emit('update:show', false)
    } finally {
      initializing = false
      loading.value = false
    }
  }
)

async function confirmApply(): Promise<void> {
  const p = preview.value
  if (!p || p.selected.length === 0 || p.attachError) return
  applying.value = true
  try {
    const res = await api.migrateApply({
      keys: p.selected,
      after: p.after,
      proposed: p.proposed,
      configHash: p.configHash,
      enableManaged: p.enableManaged
    })
    const attachText =
      res.attachMode === 'managed' ? '并启用托管' : res.attachMode === 'inject' ? '并注入配置合并入口' : ''
    const sr = reportSmoke(res.smoke)
    message.success(
      `已接管 ${p.selected.length} 个字段${attachText}（备份 ${res.backupId}，可在「备份回滚」一键恢复），到「站点配置 / 导航 / 侧边栏」继续编辑` +
        sr.note
    )
    if (sr.alert) dialog.error(sr.alert)
    emit('update:show', false)
    await loadAll()
  } catch (e) {
    message.error((e as Error).message)
    if (e instanceof ApiError && e.status === 409) emit('update:show', false)
  } finally {
    applying.value = false
  }
}

function diffLabel(d: DiffEntry): string {
  if (d.type === 'add') return '新增'
  if (d.type === 'remove') return '删除'
  return '变更'
}

function diffValue(v: unknown): string {
  if (v === undefined) return '（无）'
  if (typeof v === 'string') return v
  try {
    const s = JSON.stringify(v)
    return s.length > 120 ? s.slice(0, 120) + '…' : s
  } catch {
    return String(v)
  }
}
</script>

<template>
  <NModal
    :show="props.show"
    preset="card"
    title="迁移接管：把已有站点的配置吸收进 Studio"
    style="width: 860px; max-width: 94vw"
    :bordered="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div v-if="loading && !preview" style="display: flex; justify-content: center; padding: 48px 0">
      <NSpin description="正在求值站点配置…" />
    </div>

    <template v-else-if="preview && !preview.evaluated">
      <NAlert type="error" title="配置求值失败" style="margin-bottom: 12px">
        {{ preview.reason }}
      </NAlert>
      <div style="font-size: 12px; color: var(--text3)">
        求值依赖目标项目自带的 esbuild（vitepress 必然间接安装）。若配置文件写法特殊，
        可改用顶部警告条的「遮蔽键接管」（仅处理字面量键），或手动把字段复制进 Studio。
      </div>
    </template>

    <template v-else-if="preview">
      <NAlert type="info" style="margin-bottom: 12px">
        已对 <b class="mono">{{ preview.configRelPath }}</b> 求值快照{{ preview.method === 'import' ? '（Node 原生加载兜底，仅列出托管键）' : '' }}。
        勾选要交给 Studio 管理的字段——接管后在 Studio 里编辑即可生效；<b>未勾选的字段原样保留、照常工作</b>（混合接管）。
        写入前自动备份，可随时回滚。
      </NAlert>

      <NAlert v-if="preview.attachError" type="error" title="无法建立配置合并入口" style="margin-bottom: 12px">
        {{ preview.attachError }}
        接管后 studio.config.json 必须被配置文件读到，否则刚接管的字段会凭空失效，因此本次写入已禁止。
        请改用顶部警告条的「遮蔽键接管」，或按提示手动加上合并入口后重试。
      </NAlert>
      <div v-if="!preview.attachError" class="small muted" style="margin: -4px 0 12px">
        <template v-if="preview.attachMode === 'managed'">生效方式：托管包装（零侵入遮蔽原配置，删除包装即可完全脱离）。</template>
        <template v-else-if="preview.attachMode === 'injected'">生效方式：配置文件里已有的 <span class="mono">...studioConfig</span> 合并入口。</template>
        <template v-else>生效方式：写入时在配置文件补上 <span class="mono">import studioConfig …</span> 与 <span class="mono">...studioConfig,</span> 合并入口（已并入「改写后的配置文件」）。</template>
      </div>

      <NAlert
        v-if="!preview.attachError && preview.attachMode === 'inject' && activeFeatures.length > 0"
        type="warning"
        style="margin-bottom: 12px"
      >
        托管未启用时 features 运行时（llms.txt / 页面级 SEO / sitemap）没有运行载体，下面勾选的增强功能<b>不会生效</b>
        ——这些能力目前仍由你自己的配置实现。如需 Studio 版接管，请勾选下方的「同时启用托管模式」。
      </NAlert>

      <div class="card-sub" style="margin-bottom: 6px">可接管的字段</div>
      <div v-if="preview.adopt.length === 0" style="font-size: 13px; color: var(--text3); margin-bottom: 12px">
        没有可自动接管的字段
      </div>
      <NCheckboxGroup v-else v-model:value="selectedKeys" class="adopt-group">
        <label v-for="a in preview.adopt" :key="a.key" class="adopt-row" :class="{ warn: a.dynamic }">
          <NCheckbox :value="a.key" />
          <span class="adopt-name mono">{{ a.key }}</span>
          <span class="adopt-label">{{ KEY_LABELS[a.key] ?? '' }}</span>
          <NTag v-if="a.dynamic" size="tiny" type="warning" :bordered="false">动态生成</NTag>
          <span class="adopt-summary mono">{{ a.summary }}</span>
        </label>
      </NCheckboxGroup>
      <NAlert v-if="dynamicSelected.length > 0" type="warning" style="margin: 8px 0 12px">
        <b>{{ dynamicSelected.map((d) => d.key).join('、') }}</b> 的值由代码运行时计算生成
        （如函数产出的侧边栏、模板字符串）。接管后冻结为静态快照：源文件里的生成逻辑不再执行，
        今后新增文章需在 Studio 侧边栏编辑器里手动收录。若想保留动态生成，取消勾选即可（字段留在原文件照常生效）。
      </NAlert>

      <template v-if="preview.manual.length > 0">
        <div class="card-sub" style="margin: 10px 0 6px">无法自动接管（保留在原文件）</div>
        <div v-for="m in preview.manual" :key="m.key" class="keep-row">
          <span class="mono">{{ m.key }}</span><span class="small muted">{{ m.reason }}</span>
        </div>
      </template>

      <NCollapse v-if="preview.keep.length > 0" style="margin-top: 10px">
        <NCollapseItem :title="`不接管、留在原文件的字段（${preview.keep.length} 个，托管合并后照常生效）`" name="keep">
          <div v-for="k in preview.keep" :key="k.key" class="keep-row">
            <span class="mono">{{ k.key }}</span>
            <NTag size="tiny" :type="k.kind === 'hook' ? 'info' : 'default'" :bordered="false">
              {{ k.kind === 'hook' ? '构建钩子' : '暂不管理' }}
            </NTag>
            <span class="small muted">{{ k.note }}</span>
          </div>
        </NCollapseItem>
      </NCollapse>

      <div class="card-sub" style="margin: 14px 0 6px">Studio 增强功能</div>
      <NCheckboxGroup v-model:value="activeFeatures" style="display: flex; gap: 18px; flex-wrap: wrap">
        <NCheckbox v-if="showFeature('llms')" value="llms">检测到 llms 生成逻辑 → 启用 Studio llms.txt</NCheckbox>
        <NCheckbox v-if="showFeature('seo')" value="seo">检测到页面级 SEO 钩子 → 启用 Studio canonical/og + 自动摘要（重复项以你的配置为准）</NCheckbox>
        <NCheckbox v-if="showFeature('sitemap')" value="sitemap">检测到 sitemap 配置 → 启用 Studio sitemap</NCheckbox>
        <span
          v-if="!showFeature('llms') && !showFeature('seo') && !showFeature('sitemap')"
          class="small muted"
        >
          {{ preview.featuresHint.llms || preview.featuresHint.seo || preview.featuresHint.sitemap
            ? '以下能力你的配置已自带，无需重复开启'
            : '未检测到手写 SEO / llms / sitemap 逻辑，可按需在「站点配置 → SEO 增强」开启' }}
        </span>
      </NCheckboxGroup>
      <div v-if="ownedNotes.length > 0" class="small muted" style="margin-top: 6px">
        <div v-for="n in ownedNotes" :key="n">· {{ n }}</div>
      </div>
      <div v-if="siteUrlMissing" style="margin-top: 6px; font-size: 12px; color: var(--warning)">
        canonical / og / sitemap 依赖站点网址：接管后请到「站点配置」填写「站点网址」。
      </div>

      <NCheckbox v-if="preview.canManage && !preview.alreadyManaged" v-model:checked="wantManaged" style="margin-top: 12px">
        同时启用托管模式（生成 config/index.* 包装，零侵入遮蔽原配置；取消则改为在配置文件里注入合并入口）
      </NCheckbox>
      <NTag v-else-if="preview.alreadyManaged" size="small" type="success" :bordered="false" style="margin-top: 12px">
        已是托管模式
      </NTag>

      <div class="card-sub" style="margin: 14px 0 6px">studio.config.json 变更预览</div>
      <div v-if="preview.diff.length === 0" style="font-size: 13px; color: var(--text3); margin-bottom: 10px">无变更</div>
      <div v-else class="mig-diff">
        <div v-for="d in preview.diff" :key="d.path" class="mig-diff-row">
          <span class="tag" :class="d.type === 'add' ? 'green' : d.type === 'remove' ? 'red' : ''">{{ diffLabel(d) }}</span>
          <span class="mono mig-diff-path">{{ d.path }}</span>
          <span class="mig-diff-val">{{ diffValue(d.before) }}</span>
          <span>→</span>
          <span class="mig-diff-val">{{ diffValue(d.after) }}</span>
        </div>
      </div>

      <NCollapse style="margin-top: 10px">
        <NCollapseItem title="查看改写后的配置文件" name="file">
          <NCode :code="preview.after" language="ts" word-wrap show-line-numbers />
        </NCollapseItem>
        <NCollapseItem v-if="preview.enableManaged && preview.wrapperContent" title="查看将生成的托管包装" name="wrapper">
          <NCode :code="preview.wrapperContent" language="ts" style="font-size: 12px" />
        </NCollapseItem>
      </NCollapse>
    </template>

    <template #footer>
      <div style="display: flex; justify-content: flex-end; align-items: center; gap: 10px">
        <span v-if="loading && preview" class="small muted">重新预览中…</span>
        <NButton :disabled="applying || loading" @click="emit('update:show', false)">取消</NButton>
        <NButton
          type="primary"
          :loading="applying"
          :disabled="!preview || !preview.evaluated || !!preview.attachError || preview.selected.length === 0 || loading"
          @click="confirmApply"
        >
          确认接管并写入
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.adopt-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.adopt-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 13px;
}
.adopt-row.warn {
  border-color: var(--warning, #f0a020);
}
.adopt-name {
  font-weight: 600;
  min-width: 110px;
}
.adopt-label {
  color: var(--text2);
}
.adopt-summary {
  color: var(--text3);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}
.keep-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  padding: 3px 0;
  flex-wrap: wrap;
}
.mig-diff {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  max-height: 240px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.8;
}
.mig-diff-row {
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
}
.mig-diff-path {
  color: var(--text2);
  min-width: 140px;
}
.mig-diff-val {
  color: var(--text3);
  word-break: break-all;
}
</style>
