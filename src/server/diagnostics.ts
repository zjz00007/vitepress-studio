import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import { stripBom } from './files.js'
import type { DiagnosticItem, DiagnosticReport, StudioConfig } from '../shared/types.js'
import { findBrokenLinks } from './links.js'
import { isPathInside } from './pathUtils.js'

export type { DiagnosticItem, DiagnosticReport }

/** 并发读取上限：全量扫描不再一次性阻塞事件循环，也避免开过多文件句柄 */
const READ_CONCURRENCY = 32

/**
 * 项目诊断：失效链接 + 逐页 frontmatter + robots/sitemap。
 *
 * 扫描 1000+ 篇文章时不能再用「readFileSync + matter 同步跑完整个目录」——
 * 那会把 SSE / 构建轮询全部卡住。现在目录遍历与文件读取都走异步，
 * 并按固定并发分批解析（CPU 解析仍在主线程，但按批让出事件循环）。
 */
export async function diagnoseProject(
  srcDirAbs: string,
  config: StudioConfig
): Promise<DiagnosticReport> {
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
  const files = await collectMarkdown(srcDirAbs)
  for (let i = 0; i < files.length; i += READ_CONCURRENCY) {
    const chunk = files.slice(i, i + READ_CONCURRENCY)
    const parsed = await Promise.all(chunk.map((file) => inspectFile(srcDirAbs, file)))
    for (const entry of parsed) {
      if (!entry.isIndex) pageCount++
      if (entry.error !== undefined) {
        items.push({
          severity: 'error',
          kind: 'invalid-frontmatter',
          file: entry.rel,
          message: `Frontmatter 解析失败：${entry.error}`,
          fixable: false
        })
        continue
      }
      const data = entry.data ?? {}
      const layout = typeof data.layout === 'string' ? data.layout.trim().toLowerCase() : ''
      const title = typeof data.title === 'string' ? data.title.trim() : ''
      const stem = path.basename(entry.rel).replace(/\.(md|markdown)$/i, '')

      if (layout === 'home') {
        // 首页由 layout 渲染 hero/features，页面标题不参与展示；页面标题为空时
        // VitePress 会把 <title> 回退到站点名称。所以这里绝不能补 title ——
        // 能补出来的只有文件名（"index"），它会顶掉站点名称；用户若把
        // titleTemplate 设为 false，浏览器标题就只剩一个 "index"。
        if (title && title === stem) {
          items.push({
            severity: 'warning',
            kind: 'home-title',
            file: entry.rel,
            message: `首页 title 被写成了文件名「${title}」，会顶掉浏览器标题里的站点名称；可自动清除`,
            fixable: true
          })
        } else if (!title) {
          items.push({
            severity: 'info',
            kind: 'missing-title',
            file: entry.rel,
            message: '首页不显示页面标题，浏览器标题会回退到站点名称；无需补 title',
            fixable: false
          })
        }
      } else if (!title) {
        if (!entry.hasH1 && stem === 'index') {
          items.push({
            severity: 'warning',
            kind: 'missing-title',
            file: entry.rel,
            message: '缺少 Frontmatter title 且正文没有一级标题，文件名「index」不能作为标题，请手动填写',
            fixable: false
          })
        } else {
          items.push({
            severity: 'warning',
            kind: 'missing-title',
            file: entry.rel,
            message: '缺少 Frontmatter title，侧边栏将回退到一级标题或文件名',
            fixable: true
          })
        }
      }
      if (typeof data.description !== 'string' || !data.description.trim()) {
        items.push({
          severity: 'info',
          kind: 'missing-description',
          file: entry.rel,
          message: '缺少页面描述，SEO 分享卡片将使用默认站点描述',
          fixable: false
        })
      }
    }
  }

  // 3. robots.txt：存在性 + Sitemap 地址是否和站点网址一致
  //    构建增强里启用 robots.txt 时产物以 Studio 规则为准：源文件缺失不算问题，已存在也只提示一句不参与构建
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
  } else if (robotsFeature) {
    // 开关打开后构建产物以 Studio 规则为准，public/robots.txt 不会进入 dist/robots.txt
    items.push({
      severity: 'info',
      kind: 'robots',
      file: robotsRel,
      message: '已启用「功能扩展 → robots.txt」：构建产物以 Studio 规则为准，此文件不会进入 dist/robots.txt（源文件不受影响）',
      fixable: false
    })
  } else {
    try {
      const robots = await fs.promises.readFile(robotsAbs, 'utf-8')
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

interface InspectedFile {
  rel: string
  isIndex: boolean
  data?: Record<string, unknown>
  /** 正文是否有一级标题（缺失 title 时用它决定能否安全补全） */
  hasH1: boolean
  error?: string
}

async function inspectFile(srcDirAbs: string, file: string): Promise<InspectedFile> {
  const rel = path.relative(srcDirAbs, file).replace(/\\/g, '/')
  const isIndex = /(^|\/)index\.md$/i.test(rel)
  try {
    const raw = await fs.promises.readFile(file, 'utf-8')
    const parsed = matter(stripBom(raw))
    return {
      rel,
      isIndex,
      data: parsed.data as Record<string, unknown>,
      hasH1: /^#\s+\S/m.test(parsed.content)
    }
  } catch (e) {
    return { rel, isIndex, hasH1: false, error: (e as Error).message }
  }
}

/**
 * 一键修复：仅为可安全自动处理的项执行修复 ——
 * - `missing-title`：以一级标题（其次文件名）补入 Frontmatter；
 * - `home-title`：清除首页（layout: home）误写成文件名的 title，让 `<title>` 回退站点名称。
 *
 * 首页永远不补 title：首页不展示页面标题，补出来的只会是文件名（"index"），
 * 反而会把站点名称顶掉（titleTemplate:false 时浏览器标题就只剩 "index"）。
 *
 * 所有待写文件先规划、再一次性交给 beforeWrite 备份：逐文件调用会在修复
 * 30 篇时产生 30 份备份，且被「保留最近 20 次」的 prune 互相删掉，导致
 * 本次修复的部分文件无法回滚。
 */
export function fixDiagnostics(
  srcDirAbs: string,
  items: DiagnosticItem[],
  beforeWrite?: (absList: string[]) => void
): { fixed: number; skipped: number } {
  let skipped = 0
  const plans: Array<{ abs: string; content: string }> = []

  for (const item of items) {
    if (!item.fixable || (item.kind !== 'missing-title' && item.kind !== 'home-title') || !item.file) {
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
      // 与诊断扫描保持同一套 BOM 处理：否则 BOM 会进正文，H1 正则也匹配不到
      const raw = stripBom(fs.readFileSync(abs, 'utf-8'))
      const parsed = matter(raw)
      const layout = typeof parsed.data.layout === 'string' ? parsed.data.layout.trim().toLowerCase() : ''
      const existingTitle = typeof parsed.data.title === 'string' ? parsed.data.title.trim() : ''
      const stem = path.basename(item.file).replace(/\.(md|markdown)$/i, '')

      if (item.kind === 'home-title') {
        // 只清除「等于文件名」的误写：扫描后文件可能又被改过，别误删用户手写的标题
        if (existingTitle !== stem) {
          skipped++
          continue
        }
        const next = { ...parsed.data }
        delete next.title
        plans.push({ abs, content: matter.stringify(parsed.content, next) })
        continue
      }

      if (existingTitle) {
        skipped++
        continue
      }
      // 首页绝不补 title（会写成 "index" 并顶掉站点名称）
      if (layout === 'home') {
        skipped++
        continue
      }
      const h1 = /^#\s+(.+)$/m.exec(parsed.content)
      // 文件名 index 不是有效标题（栏目首页等），没有 H1 时交用户手动填写
      if (!h1 && stem === 'index') {
        skipped++
        continue
      }
      const title = (h1?.[1] ?? stem).trim()
      plans.push({ abs, content: matter.stringify(parsed.content, { ...parsed.data, title }) })
    } catch {
      skipped++
    }
  }

  if (plans.length === 0) return { fixed: 0, skipped }

  beforeWrite?.(plans.map((p) => p.abs))

  let fixed = 0
  for (const plan of plans) {
    try {
      fs.writeFileSync(plan.abs, plan.content, 'utf-8')
      fixed++
    } catch {
      skipped++
    }
  }
  return { fixed, skipped }
}

async function collectMarkdown(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 15) return
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    const subdirs: string[] = []
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.vitepress' || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) subdirs.push(full)
      else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) out.push(full)
    }
    await Promise.all(subdirs.map((sub) => walk(sub, depth + 1)))
  }
  await walk(root, 0)
  return out
}
