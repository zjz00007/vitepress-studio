<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  NAlert,
  NButton,
  NCheckbox,
  NCheckboxGroup,
  NCollapse,
  NCollapseItem,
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
  if (p.featuresOwned.llms) notes.push('已自带 llms.txt，Studio 不会覆盖')
  if (p.featuresOwned.seo) notes.push('已有 transformHead，Studio 仅补缺失的 head 标签')
  if (p.featuresOwned.sitemap) notes.push('已自带 sitemap，Studio 不会覆盖')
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
      `已接管 ${p.selected.length} 个字段${attachText}，备份 ${res.backupId} 可在「备份管理」回滚` + sr.note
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
    title="迁移接管已有站点"
    style="width: 860px; max-width: 94vw"
    :bordered="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div class="mig-content">
      <div v-if="loading && !preview" class="mig-loading">
        <NSpin description="正在读取站点配置…" />
      </div>

      <template v-else-if="preview && !preview.evaluated">
        <NAlert type="error" title="配置读取失败">
          {{ preview.reason }}
        </NAlert>
        <div class="mig-note">
          若配置文件写法特殊，可改用顶部警告条的「遮蔽键接管」，或手动把字段复制进 Studio。
        </div>
      </template>

      <template v-else-if="preview">
        <NAlert type="info">
          已读取 <b class="mono">{{ preview.configRelPath }}</b>。勾选要交给 Studio 管理的字段；
          <b>未勾选的保持原样</b>。写入前自动备份，可随时回滚。
        </NAlert>

        <NAlert v-if="preview.attachError" type="error" title="无法建立配置合并入口">
          {{ preview.attachError }}
          为避免接管字段失效，本次已禁止写入。请改用顶部警告条的「遮蔽键接管」，或手动添加合并入口后重试。
        </NAlert>
        <div v-if="!preview.attachError" class="mig-note">
          <template v-if="preview.attachMode === 'managed'">生效方式：托管包装（删除包装即可脱离）。</template>
          <template v-else-if="preview.attachMode === 'injected'">生效方式：配置文件中的 <span class="mono">...studioConfig</span> 合并入口。</template>
          <template v-else>生效方式：写入时自动补上 <span class="mono">...studioConfig</span> 合并入口。</template>
        </div>

        <NAlert
          v-if="!preview.attachError && preview.attachMode === 'inject' && activeFeatures.length > 0"
          type="warning"
        >
          托管未启用时，llms.txt / SEO / sitemap 没有运行载体，下方增强功能<b>不会生效</b>。
          如需启用，请勾选「同时启用托管模式」。
        </NAlert>

        <div class="mig-section">可接管的字段</div>
        <div v-if="preview.adopt.length === 0" class="mig-note">没有可自动接管的字段</div>
        <NCheckboxGroup v-else v-model:value="selectedKeys" class="adopt-group">
          <label v-for="a in preview.adopt" :key="a.key" class="adopt-row" :class="{ warn: a.dynamic }">
            <NCheckbox :value="a.key" />
            <span class="adopt-name mono">{{ a.key }}</span>
            <span class="adopt-label">{{ KEY_LABELS[a.key] ?? '' }}</span>
            <NTag v-if="a.dynamic" size="tiny" type="warning" :bordered="false">动态生成</NTag>
            <span class="adopt-summary mono">{{ a.summary }}</span>
          </label>
        </NCheckboxGroup>
        <NAlert v-if="dynamicSelected.length > 0" type="warning">
          <b>{{ dynamicSelected.map((d) => d.key).join('、') }}</b> 由代码动态生成。接管后会冻结为静态快照，
          新增文章需在侧边栏编辑器手动收录；想保留动态生成请取消勾选。
        </NAlert>

        <template v-if="preview.manual.length > 0">
          <div class="mig-section">无法自动接管（保留在原文件）</div>
          <div v-for="m in preview.manual" :key="m.key" class="keep-row">
            <span class="mono">{{ m.key }}</span><span class="small muted">{{ m.reason }}</span>
          </div>
        </template>

        <NCollapse v-if="preview.keep.length > 0">
          <NCollapseItem :title="`不接管的字段（${preview.keep.length} 个，保留在原文件）`" name="keep">
            <div v-for="k in preview.keep" :key="k.key" class="keep-row">
              <span class="mono">{{ k.key }}</span>
              <NTag size="tiny" :type="k.kind === 'hook' ? 'info' : 'default'" :bordered="false">
                {{ k.kind === 'hook' ? '构建钩子' : '暂不管理' }}
              </NTag>
              <span class="small muted">{{ k.note }}</span>
            </div>
          </NCollapseItem>
        </NCollapse>

        <div class="mig-section">Studio 增强功能</div>
        <NCheckboxGroup v-model:value="activeFeatures" class="feature-group">
          <NCheckbox v-if="showFeature('llms')" value="llms">启用 Studio llms.txt</NCheckbox>
          <NCheckbox v-if="showFeature('seo')" value="seo">启用页面 canonical / og + 自动摘要</NCheckbox>
          <NCheckbox v-if="showFeature('sitemap')" value="sitemap">启用 Studio sitemap</NCheckbox>
          <span
            v-if="!showFeature('llms') && !showFeature('seo') && !showFeature('sitemap')"
            class="small muted"
          >
            {{ preview.featuresHint.llms || preview.featuresHint.seo || preview.featuresHint.sitemap
              ? '当前配置已自带这些能力'
              : '可按需在「站点配置 → SEO 增强」开启' }}
          </span>
        </NCheckboxGroup>
        <div v-if="ownedNotes.length > 0" class="small muted">
          <div v-for="n in ownedNotes" :key="n">· {{ n }}</div>
        </div>
        <div v-if="siteUrlMissing" class="mig-note mig-warning">
          这些功能依赖站点网址，接管后请在「站点配置」填写。
        </div>

        <NCheckbox v-if="preview.canManage && !preview.alreadyManaged" v-model:checked="wantManaged">
          同时启用托管模式（推荐；不勾选则注入合并入口）
        </NCheckbox>
        <NTag v-else-if="preview.alreadyManaged" size="small" type="success" :bordered="false">
          已是托管模式
        </NTag>

        <div class="mig-section">studio.config.json 变更预览</div>
        <div v-if="preview.diff.length === 0" class="mig-note">无变更</div>
        <div v-else class="mig-diff">
          <div v-for="d in preview.diff" :key="d.path" class="mig-diff-row">
            <span class="tag" :class="d.type === 'add' ? 'green' : d.type === 'remove' ? 'red' : ''">{{ diffLabel(d) }}</span>
            <span class="mono mig-diff-path">{{ d.path }}</span>
            <span class="mig-diff-val">{{ diffValue(d.before) }}</span>
            <span>→</span>
            <span class="mig-diff-val">{{ diffValue(d.after) }}</span>
          </div>
        </div>
      </template>
    </div>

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
.mig-content {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.mig-loading {
  display: flex;
  justify-content: center;
  padding: 48px 0;
}
.mig-section {
  margin: 2px 0 -4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
}
.mig-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text3);
}
.mig-warning {
  color: var(--warning);
}
.feature-group {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 18px;
}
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
