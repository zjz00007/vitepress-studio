<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  NCard,
  NDynamicInput,
  NFormItem,
  NInput,
  NInputNumber,
  NSelect,
  NSwitch
} from 'naive-ui'
const props = defineProps<{
  frontmatter: Record<string, unknown>
}>()

const layoutOptions = [
  { label: 'doc（默认文档布局）', value: 'doc' },
  { label: 'page（独立页，无文章目录/上下篇）', value: 'page' },
  { label: 'false（关闭默认主题布局）', value: 'false' },
  { label: '自定义布局', value: 'custom' }
]

const layoutMode = computed(() => {
  const v = props.frontmatter.layout
  if (v === false) return 'false'
  if (v === 'page') return 'page'
  if (typeof v === 'string' && v !== 'doc') return 'custom'
  return 'doc'
})

const layoutHint = computed(() => {
  if (layoutMode.value === 'doc') {
    return '标准文档页：导航栏 + 侧边栏 + 正文 + 右侧大纲 + 上下篇/编辑链接 + 页脚。'
  }
  if (layoutMode.value === 'page') {
    return '独立页：保留导航栏和页脚，去掉右侧大纲、上下篇等文章区域；侧边栏仍取决于侧边栏配置，可再关闭下方「显示侧边栏」。'
  }
  if (layoutMode.value === 'false') {
    return '完全关闭默认主题外壳，只渲染 Markdown 内容，没有导航栏、侧边栏和页脚。'
  }
  return '使用 theme 中全局注册的自定义布局组件；组件内需要自己渲染 <Content /> 才能显示 Markdown 正文。'
})

const customLayout = computed(() => {
  const v = props.frontmatter.layout
  return typeof v === 'string' && v !== 'doc' && v !== 'page' ? v : ''
})

function onLayoutMode(v: string): void {
  if (v === 'doc') delete props.frontmatter.layout
  else if (v === 'false') props.frontmatter.layout = false
  else if (v === 'page') props.frontmatter.layout = 'page'
  else props.frontmatter.layout = customLayout.value || 'custom'
}

const outlineModeOptions = [
  { label: '跟随站点配置', value: 'inherit' },
  { label: '关闭大纲', value: 'off' },
  { label: '单级标题', value: 'single' },
  { label: '标题区间', value: 'range' },
  { label: 'deep（全部层级）', value: 'deep' }
]

function outlineMode(): string {
  const v = props.frontmatter.outline
  if (v === false) return 'off'
  if (v === 'deep') return 'deep'
  if (Array.isArray(v)) return 'range'
  if (typeof v === 'number') return 'single'
  return 'inherit'
}

function outlineSingle(): number {
  const v = props.frontmatter.outline
  return typeof v === 'number' ? v : 2
}

function outlineRange(): [number, number] {
  const v = props.frontmatter.outline
  if (Array.isArray(v) && v.length === 2) return [Number(v[0]) || 2, Number(v[1]) || 3]
  return [2, 3]
}

function setOutlineMode(mode: string): void {
  if (mode === 'inherit') delete props.frontmatter.outline
  else if (mode === 'off') props.frontmatter.outline = false
  else if (mode === 'deep') props.frontmatter.outline = 'deep'
  else if (mode === 'single') props.frontmatter.outline = outlineSingle() || 2
  else props.frontmatter.outline = outlineRange()
}

function setOutlineSingle(v: number | null): void {
  props.frontmatter.outline = v ?? 2
}

function setOutlineRange(index: 0 | 1, v: number | null): void {
  const cur = outlineRange()
  cur[index] = v ?? cur[index]
  props.frontmatter.outline = cur
}

function str(key: string): string {
  const v = props.frontmatter[key]
  return typeof v === 'string' ? v : ''
}

function set(key: string, value: unknown): void {
  if (value === '' || value === undefined || value === null) {
    delete props.frontmatter[key]
  } else {
    props.frontmatter[key] = value
  }
}

function boolVal(key: string, fallback: boolean): boolean {
  const v = props.frontmatter[key]
  return typeof v === 'boolean' ? v : fallback
}

/** 布尔开关：与默认值一致时删除键，保持 frontmatter 干净 */
function setBool(key: string, value: boolean, fallback: boolean): void {
  if (value === fallback) delete props.frontmatter[key]
  else props.frontmatter[key] = value
}

function asideValue(): string {
  const v = props.frontmatter.aside
  if (v === 'left') return 'left'
  if (v === false) return 'false'
  return 'true'
}

function setAside(v: string): void {
  if (v === 'true') delete props.frontmatter.aside
  else props.frontmatter.aside = v === 'false' ? false : 'left'
}

function titleTemplateValue(): string {
  return typeof props.frontmatter.titleTemplate === 'string' ? props.frontmatter.titleTemplate : ''
}

function onTitleTemplateDisable(off: boolean): void {
  if (off) props.frontmatter.titleTemplate = false
  else delete props.frontmatter.titleTemplate
}

/** 自定义字段（排除已表单化的键）；用本地 ref 作数据源，避免新增空字段被 computed 丢弃 */
const reservedKeys = [
  'title', 'titleTemplate', 'description', 'layout', 'draft',
  'navbar', 'sidebar', 'aside', 'outline', 'lastUpdated',
  'editLink', 'footer', 'pageClass', 'search'
]
const customFields = ref<Array<{ key: string; value: string }>>([])

function rebuildCustomFields(): void {
  const out: Array<{ key: string; value: string }> = []
  for (const [k, v] of Object.entries(props.frontmatter)) {
    if (reservedKeys.includes(k)) continue
    out.push({ key: k, value: typeof v === 'string' ? v : JSON.stringify(v) })
  }
  customFields.value = out
}
rebuildCustomFields()

/** 编辑某一行某个输入（NDynamicInput 不会因内部输入自动 re-emit，显式重建并提交） */
function onCustomFieldEdit(index: number, field: 'key' | 'value', v: string): void {
  const list = customFields.value.map((x) => ({ key: x.key, value: x.value }))
  if (!list[index]) return
  list[index][field] = v
  onCustomUpdate(list)
}

function onCustomUpdate(list: Array<{ key: string; value: string }>): void {
  // 保留用户正在编辑的行（含尚未填写字段名的空行，便于继续输入）
  customFields.value = list.map((x) => ({ key: x.key ?? '', value: x.value ?? '' }))

  // 全量重建自定义字段写入 frontmatter（空字段名不落盘）
  for (const k of Object.keys(props.frontmatter)) {
    if (!reservedKeys.includes(k)) delete props.frontmatter[k]
  }
  for (const { key, value } of list) {
    if (!key.trim()) continue
    let parsed: unknown = value
    try {
      if (value.startsWith('{') || value.startsWith('[')) parsed = JSON.parse(value)
    } catch { /* 保持字符串 */ }
    props.frontmatter[key.trim()] = parsed
  }
}
</script>

<template>
  <div style="display: flex; flex-direction: column; gap: 12px">
    <NCard title="页面属性" size="small">
      <div class="fm-save-hint">这里的修改属于当前 Markdown 文件，点顶部「保存文档」保存。</div>
      <NFormItem label="页面标题">
        <NInput :value="str('title')" placeholder="留空则浏览器标签页显示站点标题" @update:value="(v: string) => set('title', v)" />
      </NFormItem>
      <NFormItem label="标题后缀">
        <div class="fm-inline">
          <NInput
            :value="titleTemplateValue()"
            :disabled="frontmatter.titleTemplate === false"
            placeholder="留空跟随站点配置"
            @update:value="(v: string) => set('titleTemplate', v)"
          />
          <span class="fm-note">
            <NSwitch
              size="small"
              :value="frontmatter.titleTemplate === false"
              @update:value="onTitleTemplateDisable"
            />
            禁用后缀
          </span>
        </div>
      </NFormItem>
      <NFormItem label="页面描述">
        <NInput
          :value="str('description')"
          type="textarea"
          :rows="3"
          placeholder="用于 SEO 与分享卡片"
          @update:value="(v: string) => set('description', v)"
        />
      </NFormItem>
      <NFormItem label="布局类型">
        <div class="fm-col">
          <NSelect :value="layoutMode" :options="layoutOptions" @update:value="onLayoutMode" />
          <NInput
            v-if="layoutMode === 'custom'"
            :value="customLayout"
            placeholder="自定义布局名称（需在 theme 中注册）"
            @update:value="(v: string) => { frontmatter.layout = v || 'custom' }"
          />
          <div class="fm-hint">{{ layoutHint }}</div>
        </div>
      </NFormItem>
      <NFormItem label="页面大纲">
        <div class="fm-inline">
          <NSelect
            :value="outlineMode()"
            :options="outlineModeOptions"
            style="width: 160px"
            @update:value="setOutlineMode"
          />
          <NInputNumber
            v-if="outlineMode() === 'single'"
            :value="outlineSingle()"
            :min="1"
            :max="6"
            style="width: 90px"
            @update:value="setOutlineSingle"
          />
          <template v-if="outlineMode() === 'range'">
            <NInputNumber
              :value="outlineRange()[0]"
              :min="1"
              :max="6"
              style="width: 80px"
              @update:value="(v: number | null) => setOutlineRange(0, v)"
            />
            <span class="fm-sep">-</span>
            <NInputNumber
              :value="outlineRange()[1]"
              :min="1"
              :max="6"
              style="width: 80px"
              @update:value="(v: number | null) => setOutlineRange(1, v)"
            />
          </template>
        </div>
      </NFormItem>
    </NCard>

    <NCard title="页面显示" size="small">
      <div class="fm-grid">
        <NFormItem label="显示导航栏">
          <NSwitch
            :value="boolVal('navbar', true)"
            @update:value="(v: boolean) => setBool('navbar', v, true)"
          />
        </NFormItem>
        <NFormItem label="显示侧边栏">
          <NSwitch
            :value="boolVal('sidebar', true)"
            @update:value="(v: boolean) => setBool('sidebar', v, true)"
          />
        </NFormItem>
        <NFormItem label="目录栏">
          <NSelect
            :value="asideValue()"
            :options="[
              { label: '右侧（默认）', value: 'true' },
              { label: '隐藏', value: 'false' },
              { label: '左侧', value: 'left' }
            ]"
            @update:value="setAside"
          />
        </NFormItem>
        <NFormItem label="显示编辑链接">
          <NSwitch
            :value="boolVal('editLink', true)"
            @update:value="(v: boolean) => setBool('editLink', v, true)"
          />
        </NFormItem>
        <NFormItem label="显示页脚">
          <NSwitch
            :value="boolVal('footer', true)"
            @update:value="(v: boolean) => setBool('footer', v, true)"
          />
        </NFormItem>
        <NFormItem label="最后更新时间">
          <NSwitch
            :value="boolVal('lastUpdated', true)"
            @update:value="(v: boolean) => setBool('lastUpdated', v, true)"
          />
        </NFormItem>
        <NFormItem label="参与搜索">
          <NSwitch
            :value="boolVal('search', true)"
            @update:value="(v: boolean) => setBool('search', v, true)"
          />
        </NFormItem>
        <NFormItem label="页面 class">
          <NInput
            :value="str('pageClass')"
            placeholder="附加到页面根元素的 CSS 类名"
            @update:value="(v: string) => set('pageClass', v)"
          />
        </NFormItem>
      </div>
    </NCard>

    <NCard title="自定义字段" size="small">
      <NDynamicInput :value="customFields" :on-create="() => ({ key: '', value: '' })" @update:value="onCustomUpdate">
        <template #default="{ value, index }">
          <div style="display: flex; gap: 8px; width: 100%">
            <NInput :value="value.key" size="small" placeholder="字段名" style="width: 120px" @update:value="(v: string) => onCustomFieldEdit(index, 'key', v)" />
            <NInput :value="value.value" size="small" placeholder="值（对象/数组请填合法 JSON）" @update:value="(v: string) => onCustomFieldEdit(index, 'value', v)" />
          </div>
        </template>
      </NDynamicInput>
    </NCard>
  </div>
</template>

<style scoped>
.fm-inline {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}
.fm-inline > :deep(.n-input) {
  flex: 1;
  min-width: 0;
  max-width: 320px;
}
.fm-note {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text4);
  white-space: nowrap;
}
.fm-col {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: 320px;
}
.fm-hint {
  font-size: 12px;
  line-height: 1.55;
  color: var(--text4);
}
.fm-save-hint {
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--soft);
  color: var(--text3);
  font-size: 12px;
  line-height: 1.5;
}
.fm-sep {
  color: var(--text4);
}
.fm-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 20px;
}
</style>
