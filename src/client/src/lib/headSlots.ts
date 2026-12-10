import type { HeadConfig } from '../../../shared/types'

/**
 * <head> 标签的语义槽位模型（HeadEditor 的数据层）。
 *
 * VitePress 的 head 是无 ID 的元组数组，无法直接对应表单，这里按「用途」
 * 给每条打上槽位归属，让结构化卡片能把已有条目归位：
 *
 *   favicon 站点图标      link[rel~=icon]
 *   share   分享图片      meta[og:image] / meta[twitter:image] / meta[twitter:card]
 *   script  统计与脚本    script（除 JSON-LD 外）
 *   jsonld  结构化数据    script[type=application/ld+json]
 *   other   其他标签      其余一律原样保留（不认识的绝不动）
 *
 * JSON-LD 单独开槽是因为它是**数据不是脚本**：混在「统计与脚本」的 textarea 里，
 * 用户改统计代码时极易顺手改坏，而且同一个文本框里塞着两种完全不同的语言
 * （JS 与 JSON），格式化/校验规则也对不上。
 *
 * 分享卡片不再单独配置标题 / 描述 / 内容类型 / 卡片样式：抓取不到 og:title、
 * og:description 时各平台会回退到 VitePress 自动生成的 <title> 与
 * meta description，站点级再填一份只会跟着站点标题过期。og:type 默认就是
 * website；twitter:card 由「有没有分享图」决定，都不需要用户选择。
 *
 * 写回统一走 replaceSlot：保持未识别条目的相对顺序，被更新槽位的条目
 * 占据原首个位置，新增条目追加到末尾 —— diff 结果可预测。
 */

export type SlotId = 'favicon' | 'share' | 'script' | 'jsonld' | 'keywords' | 'other'

/** JSON-LD 结构化数据的 script type */
export const JSONLD_TYPE = 'application/ld+json'

/**
 * 分享槽位真正托管的 key；其余 og:* / twitter:* 落到 other，仍可见可编辑。
 * og:image 的附属标签一起托管：换图 / 清图时宽高与 alt 必须跟着变，
 * 留在 other 里会变成指向旧图的陈旧值。
 */
const SHARE_KEYS = new Set([
  'og:image',
  'twitter:image',
  'twitter:card',
  'og:image:width',
  'og:image:height',
  'og:image:alt'
])

/** 取属性对象（HeadConfig 第二元恒为对象） */
export function attrsOf(entry: HeadConfig): Record<string, string> {
  return entry[1] as Record<string, string>
}

/** 取标签内容（第三元，无则空串） */
export function bodyOf(entry: HeadConfig): string {
  return entry.length >= 3 ? ((entry as [string, Record<string, string>, string])[2] ?? '') : ''
}

/** 写标签内容（无第三元时补一元） */
export function setBody(entry: HeadConfig, value: string): void {
  const tuple = entry as [string, Record<string, string>, string?]
  tuple[2] = value
}

// ---------- 归属判定 ----------

export function slotOf(entry: HeadConfig): SlotId {
  const tag = String(entry[0] ?? '').toLowerCase()
  const a = attrsOf(entry)
  if (tag === 'link') {
    const rel = String(a.rel ?? '')
    if (rel.split(/\s+/).some((t) => /icon$/i.test(t))) return 'favicon'
  }
  if (tag === 'meta') {
    const name = String(a.name ?? '')
    if (name === 'keywords') return 'keywords'
    const property = String(a.property ?? '')
    const key = property || name
    if (SHARE_KEYS.has(key)) return 'share'
  }
  if (tag === 'script') {
    // 必须先判 type：JSON-LD 是结构化数据，混进统计脚本 textarea 会一起被改坏
    const type = String(a.type ?? '').toLowerCase()
    if (type === JSONLD_TYPE) return 'jsonld'
    return 'script'
  }
  return 'other'
}

export function partition(head: HeadConfig[]): Record<SlotId, HeadConfig[]> {
  const out: Record<SlotId, HeadConfig[]> = {
    favicon: [],
    share: [],
    script: [],
    jsonld: [],
    keywords: [],
    other: []
  }
  for (const e of head) out[slotOf(e)].push(e)
  return out
}

/**
 * 替换某个槽位的全部条目，其余条目保持原相对顺序。
 * 该槽位原本不存在条目时，新条目追加到末尾。
 */
export function replaceSlot(head: HeadConfig[], slot: SlotId, next: HeadConfig[]): HeadConfig[] {
  const out: HeadConfig[] = []
  let inserted = false
  for (const e of head) {
    if (slotOf(e) === slot) {
      if (!inserted) {
        out.push(...next)
        inserted = true
      }
    } else {
      out.push(e)
    }
  }
  if (!inserted) out.push(...next)
  return out
}

// ---------- 与 VitePress 自动生成冲突的条目 ----------

export interface ConflictItem {
  index: number
  label: string
}

/**
 * VitePress 会依据 config 自动生成 <title> / meta description / viewport /
 * charset / generator。head 里再写一份：
 *  - description 是**会生效的**：构建时 head 里有它就不自动生成（静态 HTML 照抄
 *    手写值，内容为空 → 页面描述为空），客户端 hydration 才改回 siteData.description
 *    （app/composables/head.js），所以「浏览器里看着正常、源码是空的」；
 *  - viewport / charset / generator 属于重复标签，title 更会输出两个。
 * 因此这类条目按冲突提示用户移除，保存时另会丢弃空的 description（见服务端
 * stripEmptyDescriptionMeta）。
 */
export function findConflicts(head: HeadConfig[]): ConflictItem[] {
  const out: ConflictItem[] = []
  head.forEach((e, i) => {
    const tag = String(e[0] ?? '').toLowerCase()
    const a = attrsOf(e)
    if (tag === 'title') out.push({ index: i, label: '<title>' })
    else if (tag === 'meta') {
      const name = String(a.name ?? '')
      if (name === 'description') out.push({ index: i, label: 'meta description' })
      else if (name === 'viewport') out.push({ index: i, label: 'meta viewport' })
      else if (name === 'generator') out.push({ index: i, label: 'meta generator' })
      else if ('charset' in a || name === 'charset') out.push({ index: i, label: 'meta charset' })
    }
  })
  return out
}

// ---------- 统计与脚本：整段文本 <-> HeadConfig[] ----------

/** gtag('config', 'G-XXX') */
export const GTAG_CONFIG_RE = /gtag\(\s*['"]config['"]\s*,\s*['"]([^'"]+)['"]/
/** hm.baidu.com/hm.js?XXXX */
export const BAIDU_ID_RE = /hm\.baidu\.com\/hm\.js\?([0-9A-Za-z_-]+)/

const GTAG_CONFIG_SRC = GTAG_CONFIG_RE.source
const BAIDU_ID_SRC = BAIDU_ID_RE.source

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function uniq(list: string[]): string[] {
  return [...new Set(list)]
}

/** 从整段脚本文本里识别统计平台跟踪 ID（用于「改一处同步两处」提示） */
export function detectTrackingIds(text: string): { gtag: string[]; baidu: string[] } {
  const gtag = [...text.matchAll(new RegExp(GTAG_CONFIG_SRC, 'g'))].map((m) => m[1])
  const baidu = [...text.matchAll(new RegExp(BAIDU_ID_SRC, 'g'))].map((m) => m[1])
  return { gtag: uniq(gtag), baidu: uniq(baidu) }
}

/**
 * 同步替换跟踪 ID。gtag 会同时改加载器 src 与配置脚本两处 ——
 * 只改一处线上统计就断了，而且不报错。
 */
export function replaceTrackingId(text: string, kind: 'gtag' | 'baidu', oldId: string, newId: string): string {
  if (!oldId || !newId || oldId === newId) return text
  const o = esc(oldId)
  if (kind === 'gtag') {
    const loader = new RegExp(`(googletagmanager\\.com/gtag/js\\?id=)${o}(?=[^0-9A-Za-z_-]|$)`, 'g')
    const config = new RegExp(`(gtag\\(\\s*['"]config['"]\\s*,\\s*['"])${o}(['"])`, 'g')
    return text
      .replace(loader, (_m, p1: string) => `${p1}${newId}`)
      .replace(config, (_m, p1: string, p2: string) => `${p1}${newId}${p2}`)
  }
  const baidu = new RegExp(`(hm\\.baidu\\.com/hm\\.js\\?)${o}(?=[^0-9A-Za-z_-]|$)`, 'g')
  return text.replace(baidu, (_m, p1: string) => `${p1}${newId}`)
}

function attrString(a: Record<string, string>): string {
  return Object.entries(a)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => (v === k ? ` ${k}` : ` ${k}="${String(v).replace(/"/g, '&quot;')}"`))
    .join('')
}

/** script 槽位 → 可直接编辑的源码文本（供 textarea 展示）；JSON-LD 不属于这里 */
export function serializeScripts(entries: HeadConfig[]): string {
  const out: string[] = []
  for (const e of entries) {
    if (String(e[0] ?? '').toLowerCase() !== 'script') continue
    const a = attrsOf(e)
    if (String(a.type ?? '').toLowerCase() === JSONLD_TYPE) continue
    const open = `<script${attrString(a)}`
    out.push(a.src ? `${open}></script>` : `${open}>${bodyOf(e)}</script>`)
  }
  return out.join('\n')
}

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    out[m[1]] = m[2] ?? m[3] ?? m[4] ?? ''
  }
  if (/\basync\b/i.test(raw)) out.async = 'async'
  if (/\bdefer\b/i.test(raw)) out.defer = 'defer'
  return out
}

/**
 * 解析用户粘贴的 <script>…</script> 片段（可多段）。
 * 没有标签包裹时按内联代码处理。
 */
export function parseScriptSnippets(text: string): HeadConfig[] {
  const out: HeadConfig[] = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const attrs = parseAttrs(m[1] ?? '')
    const code = (m[2] ?? '').trim()
    if (attrs.src) out.push(['script', attrs])
    else if (code) out.push(['script', attrs, code])
  }
  if (!out.length && text.trim()) out.push(['script', {}, text.trim()])
  return out
}

// ---------- 结构化数据（JSON-LD）：整段文本 <-> HeadConfig[] ----------

/** JSON-LD 槽位 → 可直接编辑的源码文本（多段之间换行分隔） */
export function serializeJsonLd(entries: HeadConfig[]): string {
  const blocks: string[] = []
  for (const e of entries) {
    const body = bodyOf(e).trim()
    if (body) blocks.push(body)
  }
  return blocks.join('\n')
}

/**
 * 把「多个顶层 JSON 值首尾相接地拼在一起」的文本按顶层边界切开。
 * 必须自己扫：JSON 里的 `{` `}` 可能出现在字符串里，按大括号计数会被带偏。
 */
function splitTopLevel(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let inStr = false
  let esc = false
  let start = -1
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') {
      inStr = true
      continue
    }
    if (c === '{' || c === '[') {
      if (depth === 0) start = i
      depth++
      continue
    }
    if (c === '}' || c === ']') {
      depth--
      if (depth === 0 && start >= 0) {
        out.push(text.slice(start, i + 1))
        start = -1
      }
    }
  }
  return out
}

/**
 * 解析用户粘贴的 JSON-LD 文本。**返回 null 表示非法 —— 调用方必须据此拒绝写入**，
 * 否则一个手滑的半截括号就把线上结构化数据清空了（搜索引擎排名直接掉）。
 *
 * 校验但不重新序列化：存回去的是原文，diff 才可预测（不会一打开编辑器就冒出
 * 一堆「格式被改写」的假变更）。空文本 → 空数组（清空是合法操作）。
 */
export function parseJsonLd(text: string): HeadConfig[] | null {
  const t = text.trim()
  if (!t) return []
  const parts = splitTopLevel(t)
  if (!parts.length) return null
  // 切分必须覆盖全文：中间夹了非 JSON 的字符要报错，不能静默丢掉
  const strip = (s: string): string => s.replace(/\s+/g, '')
  if (strip(parts.join('')) !== strip(t)) return null

  const out: HeadConfig[] = []
  for (const p of parts) {
    let v: unknown
    try {
      v = JSON.parse(p)
    } catch {
      return null
    }
    const arr = Array.isArray(v) ? v : [v]
    // JSON-LD 顶层必须是对象或对象数组；字符串/数字/null 都不是
    if (!arr.length || !arr.every((o) => typeof o === 'object' && o !== null)) return null
    out.push(['script', { type: JSONLD_TYPE }, p])
  }
  return out.length ? out : null
}

// ---------- 路径工具 ----------

function normalizeBase(base?: string): string {
  if (!base || base === '/') return ''
  return base.endsWith('/') ? base.slice(0, -1) : base
}

function isAbsoluteUrl(p: string): boolean {
  return /^(https?:)?\/\//i.test(p)
}

/** 站点引用路径 → 拼上 base（VitePress 不会替 head 里的路径补 base） */
export function withBase(p: string, base?: string): string {
  const b = normalizeBase(base)
  if (!b || !p || isAbsoluteUrl(p)) return p
  const rel = p.startsWith('/') ? p : `/${p}`
  if (rel === b || rel.startsWith(`${b}/`)) return rel
  return `${b}${rel}`
}

/** 去掉 base 前缀，还原为 public/ 下的真实路径（缩略图用） */
export function stripBase(p: string, base?: string): string {
  const b = normalizeBase(base)
  if (b && (p === b || p.startsWith(`${b}/`))) return p.slice(b.length) || '/'
  return p
}

/** 站点引用路径 → 完整地址（og:image 必须绝对地址） */
export function toAbsolute(p: string, siteUrl?: string): string {
  if (!p || isAbsoluteUrl(p)) return p
  const origin = (siteUrl ?? '').trim().replace(/\/+$/, '')
  if (!origin) return p
  return `${origin}${p.startsWith('/') ? p : `/${p}`}`
}

/** 分享地址类 key（改站点网址时需要跟着改前缀） */
const REBASE_KEYS = new Set(['og:image', 'twitter:image', 'og:url'])

/**
 * 站点网址变更后，把已写入的分享地址按新域名改写。
 * 传入 prev / next（均已是去尾斜杠的形态）。
 */
export function rebaseShareUrls(head: HeadConfig[], prev: string, next: string): HeadConfig[] {
  if (prev === next) return head
  const out: HeadConfig[] = []
  for (const e of head) {
    if (String(e[0] ?? '').toLowerCase() !== 'meta') {
      out.push(e)
      continue
    }
    const a = attrsOf(e)
    const key = String(a.property ?? a.name ?? '')
    if (!REBASE_KEYS.has(key)) {
      out.push(e)
      continue
    }
    const content = String(a.content ?? '')
    let changed = content
    if (prev && content.startsWith(prev)) changed = next + content.slice(prev.length)
    else if (!prev && next && content.startsWith('/')) changed = toAbsolute(content, next)
    if (changed === content) {
      out.push(e)
      continue
    }
    if (!changed) continue // 分享图被清空后不留空标签
    out.push(['meta', { ...a, content: changed }])
  }
  return out
}

// ---------- 展示 ----------

/** 条目的一行摘要，用于列表展示 */
export function summarize(entry: HeadConfig): string {
  const tag = String(entry[0] ?? '')
  const a = attrsOf(entry)
  const body = bodyOf(entry).replace(/\s+/g, ' ').trim()
  if (tag === 'meta') {
    const key = a.property ?? a.name ?? a.httpEquiv ?? ''
    // meta 的内容在 content 属性上，不在元组第三元
    const value = a.content ?? body
    return value ? `${key}=${value}` : key
  }
  if (tag === 'link') return `${a.rel ?? ''} → ${a.href ?? ''}`
  if (tag === 'script') return a.src ? a.src : body.slice(0, 90)
  return body || Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')
}
