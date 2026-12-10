import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import { stripBom } from './files.js'
import type { StudioConfig } from '../shared/types.js'
import { findBrokenLinks } from './links.js'
import { isPathInside } from './pathUtils.js'

export interface DiagnosticItem {
  /** 严重度 */
  severity: 'error' | 'warning' | 'info'
  /** 问题类型 */
  kind: 'broken-link' | 'missing-title' | 'missing-description' | 'invalid-frontmatter' | 'robots' | 'sitemap'
  file?: string
  message: string
  /** 是否支持一键修复 */
  fixable: boolean
}

export interface DiagnosticReport {
  items: DiagnosticItem[]
  pageCount: number
}

export function diagnoseProject(srcDirAbs: string, config: StudioConfig): DiagnosticReport {
  const items: DiagnosticItem[] = []

  // 1. 失效链接（nav + sidebar）
  for (const b of findBrokenLinks(config, srcDirAbs)) {
    items.push({
      severity: 'error',
      kind: 'broken-link',
      message: `${b.where} 中的链接 ${b.link}（${b.text}）指向不存在的文档`,
      fixable: false
    })
  }

  // 2. 逐页检查 Frontmatter
  let pageCount = 0
  const files = collectMarkdown(srcDirAbs)
  for (const file of files) {
    const rel = path.relative(srcDirAbs, file).replace(/\\/g, '/')
    const isIndex = /(^|\/)index\.md$/i.test(rel)
    if (!isIndex) pageCount++
    let data: Record<string, unknown>
    try {
      data = matter(stripBom(fs.readFileSync(file, 'utf-8'))).data as Record<string, unknown>
    } catch (e) {
      items.push({
        severity: 'error',
        kind: 'invalid-frontmatter',
        file: rel,
        message: `Frontmatter 解析失败：${(e as Error).message}`,
        fixable: false
      })
      continue
    }
    if (typeof data.title !== 'string' || !data.title.trim()) {
      items.push({
        severity: 'warning',
        kind: 'missing-title',
        file: rel,
        message: '缺少 Frontmatter title，侧边栏将回退到一级标题或文件名',
        fixable: true
      })
    }
    if (typeof data.description !== 'string' || !data.description.trim()) {
      items.push({
        severity: 'info',
        kind: 'missing-description',
        file: rel,
        message: '缺少页面描述，SEO 分享卡片将使用默认站点描述',
        fixable: false
      })
    }
  }

  // 3. robots.txt：存在性 + Sitemap 地址是否和站点网址一致
  //    构建增强里启用 robots.txt 时会在构建结束生成 dist/robots.txt，源文件缺失不算问题
  const robotsRel = 'public/robots.txt'
  const robotsAbs = path.join(srcDirAbs, 'public', 'robots.txt')
  const robotsFeature = config.features?.robots?.enabled === true
  if (!fs.existsSync(robotsAbs)) {
    if (!robotsFeature) {
      items.push({
        severity: 'info',
        kind: 'robots',
        file: robotsRel,
        message: '未找到 robots.txt；可在 public/robots.txt 添加，或在「功能扩展 → 构建增强」启用 robots.txt',
        fixable: false
      })
    }
  } else {
    try {
      const robots = fs.readFileSync(robotsAbs, 'utf-8')
      const sitemaps = [...robots.matchAll(/^\s*Sitemap:\s*(\S+)/gim)].map((m) => m[1])
      const siteUrl = (config.siteUrl ?? '').replace(/\/+$/, '')
      if (siteUrl) {
        const expected = `${siteUrl}/sitemap.xml`
        for (const url of sitemaps) {
          if (url.replace(/\/+$/, '') !== expected) {
            items.push({
              severity: 'warning',
              kind: 'sitemap',
              file: robotsRel,
              message: `robots.txt 的 Sitemap 地址（${url}）与站点网址（${siteUrl}）不一致`,
              fixable: false
            })
          }
        }
        if (sitemaps.length === 0) {
          items.push({
            severity: 'info',
            kind: 'sitemap',
            file: robotsRel,
            message: 'robots.txt 未声明 Sitemap，搜索引擎可能更晚发现 sitemap.xml',
            fixable: false
          })
        }
      }
    } catch {
      // robots.txt 不是 Markdown，读取失败不阻断其它诊断
    }
  }

  return { items, pageCount }
}

/**
 * 一键修复：仅为可安全自动处理的项执行修复 ——
 * 缺失 title 时以一级标题（其次文件名）补入 Frontmatter，其余项仅提示。
 */
export function fixDiagnostics(
  srcDirAbs: string,
  items: DiagnosticItem[],
  beforeWrite?: (abs: string) => void
): { fixed: number; skipped: number } {
  let fixed = 0
  let skipped = 0
  for (const item of items) {
    if (!item.fixable || item.kind !== 'missing-title' || !item.file) {
      skipped++
      continue
    }
    const abs = path.resolve(srcDirAbs, item.file)
    // 只修复 srcDir 内的 Markdown，防止伪造诊断项写到项目外
    if (!isPathInside(srcDirAbs, abs) || !/\.(md|markdown)$/i.test(abs)) {
      skipped++
      continue
    }
    try {
      const raw = fs.readFileSync(abs, 'utf-8')
      const parsed = matter(raw)
      if (typeof parsed.data.title === 'string' && parsed.data.title.trim()) {
        skipped++
        continue
      }
      const h1 = /^#\s+(.+)$/m.exec(parsed.content)
      const fallback = path.basename(item.file).replace(/\.(md|markdown)$/i, '')
      const title = (h1?.[1] ?? fallback).trim()
      const next = matter.stringify(parsed.content, { ...parsed.data, title })
      beforeWrite?.(abs)
      fs.writeFileSync(abs, next, 'utf-8')
      fixed++
    } catch {
      skipped++
    }
  }
  return { fixed, skipped }
}

function collectMarkdown(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > 15) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.vitepress' || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full, depth + 1)
      else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) out.push(full)
    }
  }
  walk(root, 0)
  return out
}
