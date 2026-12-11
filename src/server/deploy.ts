import fs from 'node:fs'
import path from 'node:path'
import { BackupManager } from './backup.js'

export type DeployPlatform = 'github-pages' | 'vercel' | 'netlify'

export interface DeployTarget {
  platform: DeployPlatform
  /** 相对项目根的写入文件列表 */
  files: Array<{ path: string; content: string }>
  /** 生成内容可用、但部署后可能失效的提醒 */
  warnings?: string[]
}

export function buildDeployConfig(
  root: string,
  srcDir: string,
  base: string,
  platform: DeployPlatform
): DeployTarget {
  const pkgName = readPackageName(root) ?? 'docs'

  if (platform === 'github-pages') {
    // base 需要与仓库名匹配；未显式配置时按 /<repo>/ 推导
    const hasExplicitBase = Boolean(base) && base !== '/'
    const effectiveBase = hasExplicitBase ? base : `/${pkgName}/`
    // VitePress 不读取任何 BASE_PATH 环境变量，真正生效的是配置里的 base。
    // 这里只能提醒用户去站点配置里改，不能在 workflow 里凭空设置。
    const warnings = hasExplicitBase
      ? undefined
      : [`站点部署路径 base 当前为 "/"，GitHub Pages 项目站点通常需要 "${effectiveBase}"，否则发布后子路径资源会 404。请先在「站点配置 → 部署路径 base」中设置。`]
    const yml = `# 由 VitePress Studio 生成
name: Deploy ${pkgName} site to Pages

on:
  push:
    branches: [main]

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx vitepress build ${srcDir}
      - uses: actions/configure-pages@v4
      - uses: actions/upload-pages-artifact@v3
        with:
          path: ${srcDir}/.vitepress/dist
  deploy:
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    needs: build
    steps:
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
`
    return {
      platform,
      files: [{ path: '.github/workflows/deploy.yml', content: yml }],
      warnings
    }
  }

  if (platform === 'vercel') {
    const json = `{
  "buildCommand": "npx vitepress build ${srcDir}",
  "outputDirectory": "${srcDir}/.vitepress/dist",
  "cleanUrls": true
}
`
    return { platform, files: [{ path: 'vercel.json', content: json }] }
  }

  const toml = `# 由 VitePress Studio 生成
[build]
  command = "npx vitepress build ${srcDir}"
  publish = "${srcDir}/.vitepress/dist"

[build.environment]
  NODE_VERSION = "22"
`
  return { platform, files: [{ path: 'netlify.toml', content: toml }] }
}

/** 将部署配置写入项目根（写入前备份） */
export function applyDeployConfig(root: string, backup: BackupManager, target: DeployTarget): Array<string> {
  const written: string[] = []
  for (const f of target.files) {
    const abs = path.join(root, f.path)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    backup.create([abs])
    fs.writeFileSync(abs, f.content, 'utf-8')
    written.push(f.path)
  }
  return written
}

function readPackageName(root: string): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')) as { name?: string }
    if (!pkg.name) return null
    // GitHub Pages 仓库名：去掉 scope 与 .gitignore 习惯后缀
    return pkg.name.replace(/^@[^/]+\//, '').replace(/\.git$/, '')
  } catch {
    return null
  }
}
