<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  NAlert,
  NButton,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NSelect,
  NTag,
  createDiscreteApi
} from 'naive-ui'
import { api } from '../api'
import { useStudio } from '../store'
import ServerOnlyGate from '../components/ServerOnlyGate.vue'
import type { AuthUser, Role } from '../../../shared/auth'

const { dialog, message } = createDiscreteApi(['message', 'dialog'])
const studio = useStudio()

const users = ref<AuthUser[]>([])
const loading = ref(false)
const currentUser = computed(() => studio.authUser)
const adminCount = computed(() => users.value.filter((u) => u.role === 'admin').length)
const editorCount = computed(() => users.value.filter((u) => u.role === 'editor').length)

const roleOptions = [
  { label: '管理员', value: 'admin' },
  { label: '编辑', value: 'editor' }
]

function roleLabel(role: Role): string {
  return role === 'admin' ? '管理员' : '编辑'
}

function fmtTime(ts: string | null): string {
  if (!ts) return '—'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString('zh-CN', { hour12: false })
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await api.listUsers()
    users.value = res.users
  } catch (e) {
    message.error((e as Error).message)
  } finally {
    loading.value = false
  }
}

// ---------- 新建账号 ----------

const createShow = ref(false)
const creating = ref(false)
const createError = ref('')
const createForm = reactive({
  username: '',
  displayName: '',
  password: '',
  role: 'editor' as Role
})

function openCreate(): void {
  createForm.username = ''
  createForm.displayName = ''
  createForm.password = ''
  createForm.role = 'editor'
  createError.value = ''
  createShow.value = true
}

async function submitCreate(): Promise<void> {
  if (creating.value) return
  createError.value = ''
  creating.value = true
  try {
    await api.createUser({
      username: createForm.username.trim(),
      displayName: createForm.displayName.trim() || undefined,
      password: createForm.password,
      role: createForm.role
    })
    message.success('账号已创建')
    createShow.value = false
    await load()
  } catch (e) {
    createError.value = (e as Error).message
  } finally {
    creating.value = false
  }
}

// ---------- 启用 / 禁用 / 角色 ----------

async function toggleDisabled(user: AuthUser): Promise<void> {
  const next = !user.disabled
  const action = async (): Promise<void> => {
    try {
      await api.updateUser(user.id, { disabled: next })
      message.success(next ? `已禁用 ${user.username}` : `已启用 ${user.username}`)
      await load()
    } catch (e) {
      message.error((e as Error).message)
    }
  }
  if (next) {
    dialog.warning({
      title: '禁用账号？',
      content: `禁用后 ${user.username} 会立即退出登录，且无法再进入后台。`,
      positiveText: '禁用',
      negativeText: '取消',
      onPositiveClick: action
    })
    return
  }
  await action()
}

async function changeRole(user: AuthUser, role: Role): Promise<void> {
  if (user.role === role) return
  try {
    await api.updateUser(user.id, { role })
    message.success(`已将 ${user.username} 设为${roleLabel(role)}`)
    await load()
  } catch (e) {
    message.error((e as Error).message)
  }
}

function onRoleChange(user: AuthUser, value: string | number | null): void {
  if (value === 'admin' || value === 'editor') void changeRole(user, value)
}

async function removeUser(user: AuthUser): Promise<void> {
  dialog.warning({
    title: '删除账号？',
    content: `将永久删除 ${user.username}，该账号的所有会话会立即失效。此操作不可撤销。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await api.deleteUser(user.id)
        message.success(`已删除 ${user.username}`)
        await load()
      } catch (e) {
        message.error((e as Error).message)
      }
    }
  })
}

// ---------- 重置密码 ----------

const resetShow = ref(false)
const resetTarget = ref<AuthUser | null>(null)
const resetPassword = ref('')
const resetting = ref(false)
const resetError = ref('')

function openReset(user: AuthUser): void {
  resetTarget.value = user
  resetPassword.value = ''
  resetError.value = ''
  resetShow.value = true
}

async function submitReset(): Promise<void> {
  if (!resetTarget.value || resetting.value) return
  resetError.value = ''
  resetting.value = true
  try {
    await api.resetUserPassword(resetTarget.value.id, { newPassword: resetPassword.value })
    message.success(`已重置 ${resetTarget.value.username} 的密码，旧会话已失效`)
    resetShow.value = false
  } catch (e) {
    resetError.value = (e as Error).message
  } finally {
    resetting.value = false
  }
}

// 本地模式没有 /api/users：不发请求，直接渲染说明页（见 ServerOnlyGate）
onMounted(() => {
  if (studio.authEnabled) void load()
})
</script>

<template>
  <ServerOnlyGate
    v-if="!studio.authEnabled"
    feature="账号管理"
    summary="管理后台账号、角色与登录权限"
  />
  <div v-else>
    <div class="grid g3">
      <div class="stat">
        <div class="stat-label">账号总数</div>
        <div class="stat-value">{{ users.length }}</div>
        <div class="stat-foot">包含管理员与编辑</div>
      </div>
      <div class="stat">
        <div class="stat-label">管理员</div>
        <div class="stat-value">{{ adminCount }}</div>
        <div class="stat-foot">可改配置、部署、账号管理</div>
      </div>
      <div class="stat">
        <div class="stat-label">编辑</div>
        <div class="stat-value">{{ editorCount }}</div>
        <div class="stat-foot">可写内容、栏目、媒体、构建发布</div>
      </div>
    </div>

    <div class="card list-card mt16">
      <div class="toolbar">
        <span class="small muted">账号与权限</span>
        <div class="spacer" />
        <NButton size="small" :loading="loading" @click="load">刷新</NButton>
        <NButton size="small" type="primary" @click="openCreate">新建账号</NButton>
      </div>

      <NEmpty v-if="!loading && users.length === 0" description="还没有账号" class="empty-block" />
      <div v-else class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>用户名</th>
              <th>显示名</th>
              <th style="width: 150px">角色</th>
              <th style="width: 90px">状态</th>
              <th style="width: 170px">最近登录</th>
              <th style="width: 190px; text-align: right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in users" :key="u.id">
              <td>
                <div class="cell-main">
                  {{ u.username }}
                  <NTag v-if="u.id === currentUser?.id" size="small" :bordered="false" type="success">
                    当前账号
                  </NTag>
                </div>
                <div class="cell-path">{{ u.id }}</div>
              </td>
              <td>{{ u.displayName }}</td>
              <td>
                <NSelect
                  v-if="u.id !== currentUser?.id"
                  size="small"
                  :value="u.role"
                  :options="roleOptions"
                  :disabled="u.disabled"
                  @update:value="(value) => onRoleChange(u, value)"
                />
                <NTag v-else size="small" :bordered="false" type="info">{{ roleLabel(u.role) }}</NTag>
              </td>
              <td>
                <NTag size="small" :bordered="false" :type="u.disabled ? 'error' : 'success'">
                  {{ u.disabled ? '已禁用' : '正常' }}
                </NTag>
              </td>
              <td class="small muted">{{ fmtTime(u.lastLoginAt) }}</td>
              <td>
                <div class="ops">
                  <button v-if="u.id !== currentUser?.id" type="button" class="link" @click="openReset(u)">
                    重置密码
                  </button>
                  <button
                    v-if="u.id !== currentUser?.id"
                    type="button"
                    class="link"
                    @click="toggleDisabled(u)"
                  >
                    {{ u.disabled ? '启用' : '禁用' }}
                  </button>
                  <button
                    v-if="u.id !== currentUser?.id"
                    type="button"
                    class="link danger"
                    @click="removeUser(u)"
                  >
                    删除
                  </button>
                  <span v-if="u.id === currentUser?.id" class="small muted">在右上角修改密码</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-foot">
        <div class="hint">
          最后一个管理员不能被删除、禁用或降级；编辑不能进入站点配置、部署、备份与账号管理。
        </div>
      </div>
    </div>

    <!-- 新建账号 -->
    <NModal
      v-model:show="createShow"
      preset="card"
      title="新建账号"
      style="width: 440px; max-width: calc(100vw - 32px)"
      :mask-closable="!creating"
    >
      <NAlert v-if="createError" type="error" :bordered="false" style="margin-bottom: 14px">
        {{ createError }}
      </NAlert>
      <NForm label-placement="top" :show-feedback="false" @submit.prevent="submitCreate">
        <NFormItem label="用户名">
          <NInput v-model:value="createForm.username" placeholder="3~32 位字母、数字、点、下划线或连字符" />
        </NFormItem>
        <NFormItem label="显示名">
          <NInput v-model:value="createForm.displayName" placeholder="可选，默认与用户名相同" />
        </NFormItem>
        <NFormItem label="初始密码">
          <NInput
            v-model:value="createForm.password"
            type="password"
            show-password-on="click"
            placeholder="至少 6 位"
          />
        </NFormItem>
        <NFormItem label="角色">
          <NSelect v-model:value="createForm.role" :options="roleOptions" />
        </NFormItem>
        <div class="modal-actions" style="margin-top: 16px">
          <NButton :disabled="creating" @click="createShow = false">取消</NButton>
          <NButton attr-type="submit" type="primary" :loading="creating">创建</NButton>
        </div>
      </NForm>
    </NModal>

    <!-- 重置密码 -->
    <NModal
      v-model:show="resetShow"
      preset="card"
      :title="resetTarget ? `重置 ${resetTarget.username} 的密码` : '重置密码'"
      style="width: 420px; max-width: calc(100vw - 32px)"
      :mask-closable="!resetting"
    >
      <NAlert v-if="resetError" type="error" :bordered="false" style="margin-bottom: 14px">
        {{ resetError }}
      </NAlert>
      <NForm label-placement="top" :show-feedback="false" @submit.prevent="submitReset">
        <NFormItem label="新密码">
          <NInput
            v-model:value="resetPassword"
            type="password"
            show-password-on="click"
            placeholder="至少 6 位；保存后该账号所有会话失效"
          />
        </NFormItem>
        <div class="modal-actions" style="margin-top: 16px">
          <NButton :disabled="resetting" @click="resetShow = false">取消</NButton>
          <NButton attr-type="submit" type="primary" :loading="resetting">重置</NButton>
        </div>
      </NForm>
    </NModal>
  </div>
</template>
