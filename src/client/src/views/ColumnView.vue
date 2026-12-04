<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { NButton, NEmpty, NInput, NModal, createDiscreteApi } from 'naive-ui'
import { api } from '../api'
import { markDirty, navigate, refreshFiles, refreshPages, useStudio } from '../store'
import ConfigSaveBar from '../components/ConfigSaveBar.vue'
import type { ColumnEntry } from '../../../shared/types'

const { dialog, message } = createDiscreteApi(['message', 'dialog'])
const studio = useStudio()

// ---------- 栏目列表 ----------

const columns = ref<ColumnEntry[]>([])
const loading = ref(false)

async function loadColumns(): Promise<void> {
  loading.value = true
  try {
    // 服务端只读磁盘配置；把本地待保存的中文名映射叠加回去，
    // 否则「新建栏目 / 行内改名」后列表会显示空名称（保存前生效、保存后一致）。
    const labels = studio.config.columns ?? {}
    columns.value = (await api.listColumns()).columns.map((c) => ({
      ...c,
      label: labels[c.dir]?.label ?? c.label
    }))
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    loading.value = false
  }
}

onMounted(() => void loadColumns())

/** 栏目显示名：中文映射名优先，否则目录名 */
function displayName(c: ColumnEntry): string {
  return c.label ?? c.dir.split('/').pop() ?? c.dir
}

/** 行内修改中文名：写入 config.columns 映射，经底部「保存」diff 确认落盘 */
const labelDrafts = ref<Record<string, string>>({})

function draftOf(c: ColumnEntry): string {
  // 不在读取时填充草稿：否则服务端 label 为 null 时会永久缓存空串，
  // 保存成功 / 放弃修改后输入框仍显示空名称。
  return labelDrafts.value[c.dir] ?? c.label ?? ''
}

function onLabelInput(c: ColumnEntry, v: string): void {
  labelDrafts.value[c.dir] = v
}

function applyLabel(c: ColumnEntry): void {
  const v = (labelDrafts.value[c.dir] ?? '').trim()
  const original = c.label ?? ''
  if (v === original) return
  if (!v) {
    message.warning('栏目名不能为空（若要移除中文绑定，请直接填目录名或到配置中删除映射）')
    labelDrafts.value[c.dir] = original
    return
  }
  if (!studio.config.columns) studio.config.columns = {}
  studio.config.columns[c.dir] = { label: v }
  c.label = v
  markDirty()
  message.info('栏目名已修改，点击底部「保存」确认写入')
}

// 保存 / 放弃后配置已回到磁盘状态：清掉行内草稿并重新拉取，避免显示旧值
watch(
  () => studio.dirty,
  (dirty) => {
    if (!dirty) {
      labelDrafts.value = {}
      void loadColumns()
    }
  }
)

// ---------- 新建栏目（弹窗） ----------

const createVisible = ref(false)
const createForm = ref({ label: '', slug: '' })
const creating = ref(false)

function openCreate(): void {
  createForm.value = { label: '', slug: '' }
  createVisible.value = true
}

async function createColumn(): Promise<void> {
  const label = createForm.value.label.trim()
  if (!label) return void message.warning('请填写栏目名')
  const slug = createForm.value.slug.trim().toLowerCase()
  if (!slug) return void message.warning('请填写目录名')
  if (!/^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?$/.test(slug)) {
    return void message.warning('目录名只能使用小写字母、数字和连字符，且不能以连字符开头或结尾')
  }
  if (columns.value.some((c) => c.dir === slug)) return void message.warning(`目录 ${slug} 已存在`)
  creating.value = true
  try {
    const res = await api.createColumn({ label, slug })
    // 中文名同时写入待保存配置映射（下拉/侧边栏新分组显示中文名的前提）
    if (!studio.config.columns) studio.config.columns = {}
    studio.config.columns[res.dir] = { label }
    markDirty()
    await refreshPages()
    await refreshFiles()
    await loadColumns()
    createVisible.value = false
    message.success(`已创建栏目 ${res.dir}，中文名已绑定，点底部「保存」后全局生效`)
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    creating.value = false
  }
}

// ---------- 删除栏目 ----------

function deleteColumn(c: ColumnEntry): void {
  dialog.warning({
    title: '删除栏目确认',
    content: `将删除栏目目录 ${c.dir}/ 及其栏目页 index.md。栏目内还有文章时服务端会拒绝删除；此操作可在文件系统手动恢复，但工具不做回收站。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await api.deleteColumn(c.dir)
        await refreshPages()
        await refreshFiles()
        await loadColumns()
        message.success(`已删除栏目 ${c.dir}`)
      } catch (e) {
        message.error((e as Error).message)
      }
    }
  })
}
</script>

<template>
  <div>
    <div class="card list-card">
      <div class="toolbar">
        <span class="small muted">栏目即文档目录，目录名保持英文以确保路由稳定</span>
        <div class="spacer" />
        <span class="small muted">共 {{ columns.length }} 个栏目 · 栏目页由系统自动生成</span>
        <NButton size="small" :loading="loading" @click="loadColumns">刷新</NButton>
        <NButton size="small" type="primary" @click="openCreate">新建栏目</NButton>
      </div>

      <NEmpty
        v-if="columns.length === 0 && !loading"
        description="还没有栏目：可先「新建栏目」，或在文章创建时选择目录"
        class="empty-block"
      />
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>栏目名称</th>
              <th style="width: 140px">目录</th>
              <th style="width: 90px">文章数</th>
              <th style="width: 110px">栏目页</th>
              <th style="width: 86px; text-align: right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in columns" :key="c.dir">
              <td>
                <NInput
                  :value="draftOf(c)"
                  size="small"
                  :placeholder="displayName(c)"
                  style="width: 180px"
                  @update:value="(v: string) => onLabelInput(c, v)"
                  @blur="applyLabel(c)"
                  @keyup.enter="applyLabel(c)"
                />
              </td>
              <td class="cell-path">/{{ c.dir }}/</td>
              <td>{{ c.articles }}</td>
              <td>
                <span class="tag" :class="c.hasIndex ? 'green' : 'orange'">
                  {{ c.hasIndex ? '已有栏目页' : '无栏目页' }}
                </span>
              </td>
              <td>
                <div class="ops">
                  <button type="button" class="link" @click="navigate('content')">查看</button>
                  <button type="button" class="link danger" @click="deleteColumn(c)">删除</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-foot">
        <div class="hint">栏目名（中文）修改后点底部「保存」确认写入；目录名与路由绑定，不可重命名。</div>
      </div>
    </div>

    <ConfigSaveBar />

    <!-- 新建栏目弹窗 -->
    <NModal
      v-model:show="createVisible"
      preset="card"
      title="新建栏目"
      style="width: 480px"
      :bordered="false"
    >
      <div class="form-item">
        <label class="form-label"><span style="color: var(--error); margin-right: 3px">*</span>栏目名（中文）</label>
        <NInput
          v-model:value="createForm.label"
          placeholder="如：产品动态"
          maxlength="30"
          @keyup.enter="createColumn"
        />
      </div>
      <div class="form-item" style="margin-bottom: 0">
        <label class="form-label"><span style="color: var(--error); margin-right: 3px">*</span>目录名</label>
        <NInput
          v-model:value="createForm.slug"
          placeholder="如 news（小写字母、数字、连字符）"
          maxlength="60"
          @keyup.enter="createColumn"
        />
        <div class="hint">
          目录名与路由绑定，创建后不可重命名；保持英文以确保路由稳定。创建后将生成栏目目录与栏目页 index.md（含文章列表区块），文件操作立即生效；中文名需点底部「保存」确认写入。
        </div>
      </div>
      <template #footer>
        <div class="modal-actions">
          <NButton size="small" @click="createVisible = false">取消</NButton>
          <NButton size="small" type="primary" :loading="creating" @click="createColumn">创建栏目</NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>
