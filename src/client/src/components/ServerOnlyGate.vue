<script setup lang="ts">
/**
 * 本地模式下「账号管理 / 审计管理」的占位说明。
 *
 * 原因：这两个功能依赖服务端模式的账号体系（/api/users、/api/audit 只在 --server 时注册），
 * 本地模式直接渲染真实视图会打到不存在的路由，弹出「未找到: GET /api/users」，
 * 用户会误以为系统坏了。这里在发请求之前就拦住，并说清楚怎么启用。
 */
import { NButton } from 'naive-ui'
import { navigate } from '../store'

defineProps<{
  /** 功能名，用于标题（账号管理 / 审计管理） */
  feature: string
  /** 一句话说明这个功能在服务端模式下做什么 */
  summary: string
}>()
</script>

<template>
  <div class="server-gate">
    <div class="gate-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <rect x="4" y="10" width="16" height="10" rx="2" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3" />
        <circle cx="12" cy="15" r="1" />
      </svg>
    </div>

    <h2 class="gate-title">{{ feature }}需要服务端部署</h2>
    <p class="gate-lead">
      当前是<strong>本地模式</strong>：Studio 只在本机运行，没有登录与多账号，所有操作都只对你本机可见，
      因此不需要账号管理，也没有审计记录。{{ summary }}属于服务端部署后的能力。
    </p>

    <div class="gate-paths">
      <div class="gate-path">
        <div class="path-title">Docker 部署（推荐，像传统 CMS 一样用）</div>
        <code class="path-cmd">docker compose up -d</code>
        <div class="path-note">部署后浏览器登录即可修改内容，不必再把文件传到服务器。</div>
      </div>
      <div class="gate-path">
        <div class="path-title">已有服务器，直接用 Node 启动（不用 Docker）</div>
        <code class="path-cmd">npx -y vitepress-studio --server --cwd &lt;站点目录&gt;</code>
        <code class="path-cmd">node bin/vp-studio.mjs --server --cwd &lt;站点目录&gt;</code>
        <div class="path-note">
          npx 方式需先把包发布到 npm；源码运行时把 bin 换成实际路径。加 --server 才会启用账号体系、会话与审计（数据存 SQLite）。
        </div>
      </div>
    </div>

    <p class="gate-hint">完整部署步骤见项目内的 <code>SERVER-DEPLOY.md</code>。</p>

    <NButton class="gate-back" @click="navigate('project')">返回项目概览</NButton>
  </div>
</template>

<style scoped>
.server-gate {
  max-width: 720px;
  margin: 32px auto 0;
  padding: 40px 36px 34px;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--r10);
  box-shadow: var(--shadow);
  text-align: center;
}
.gate-icon {
  width: 48px;
  height: 48px;
  margin: 0 auto 16px;
  border-radius: 50%;
  background: var(--primary-soft);
  color: var(--primary);
  display: flex;
  align-items: center;
  justify-content: center;
}
.gate-icon svg {
  width: 24px;
  height: 24px;
}
.gate-title {
  margin: 0 0 10px;
  font-size: 18px;
  font-weight: 600;
  color: var(--text);
}
.gate-lead {
  margin: 0 auto 22px;
  max-width: 560px;
  font-size: 13px;
  line-height: 1.75;
  color: var(--text2);
}
.gate-lead strong {
  color: var(--text);
}
.gate-paths {
  display: grid;
  gap: 12px;
  margin-bottom: 16px;
  text-align: left;
}
.gate-path {
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--r10);
  background: var(--soft);
}
.path-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  margin-bottom: 8px;
}
.path-cmd {
  display: block;
  padding: 8px 10px;
  border-radius: 6px;
  background: #f2f3f5;
  color: var(--text);
  font-family: var(--mono, ui-monospace, SFMono-Regular, Consolas, monospace);
  font-size: 12px;
  line-height: 1.5;
  overflow-x: auto;
  white-space: nowrap;
}
.path-cmd + .path-cmd {
  margin-top: 6px;
}
.path-note {
  margin-top: 8px;
  font-size: 12px;
  color: var(--text4);
  line-height: 1.6;
}
.gate-hint {
  margin: 0 0 18px;
  font-size: 12px;
  color: var(--text4);
}
.gate-hint code {
  color: var(--text2);
}
.gate-back {
  min-width: 132px;
}
</style>
