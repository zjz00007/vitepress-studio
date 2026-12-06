/**
 * 「把这些字段交给 Studio 管理」——把用户配置里的顶层字面量键迁入 studio.config.json。
 *
 * 背景：托管 / 注入模式下，用户 config.mts 的字面量键会整体遮蔽 Studio 的配置（合并顺序
 * 有意为之），于是首次接入的用户必然踩「在 Studio 里改了站点标题，实际站点却没反应」的坑。
 * 警告条上的一键接管走这里，分三步：
 *   1. 读取这些键的当前值（JSON 配置直接 parse；TS/JS 配置动态 import）
 *   2. 从配置源码里删除这些顶层字面量键（自建轻量扫描器，零依赖、不引解析器）
 *   3. 合并进 studio.config.json——**以站点当前生效值为准**（见 planShadowAdopt）
 *
 * 安全约定：只删「能确认是 export default 对象的直接属性」的键；定位不到就原样返回并报告
 * unremovable，绝不猜测性改写用户代码。写入前由调用方走备份 + diff 预览确认。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { StudioConfig } from '../shared/types.js'
import { deepDiff } from './diff.js'
import { STUDIO_CONFIG_KEYS, STUDIO_MANAGED_KEYS } from './studioConfig.js'

/** 既被 Studio 管理、又能写进 studio.config.json 的键（locales 只遮蔽、暂不接管） */
export const ADOPTABLE_KEYS: readonly string[] = STUDIO_CONFIG_KEYS.filter((k) =>
  STUDIO_MANAGED_KEYS.includes(k)
)

/** 从遮蔽键里挑出可接管的那部分 */
export function adoptableShadowed(shadowed: readonly string[]): string[] {
  const set = new Set(ADOPTABLE_KEYS)
  return shadowed.filter((k) => set.has(k))
}

export interface StripResult {
  /** 删除后的配置源码 */
  next: string
  /** 实际成功删除的键 */
  removed: string[]
}

// ---------------------------------------------------------------- 扫描器

type TokType = 'comment' | 'string' | 'template' | 'word' | 'number' | 'regex' | 'punct'

interface Token {
  type: TokType
  start: number
  end: number
  value?: string
  /** 字符串 / 模板是否正常闭合（未闭合说明源码已损坏，放弃改写） */
  terminated?: boolean
}

const OPEN_BRACKETS = new Set(['{', '(', '['])
const CLOSE_BRACKETS = new Set(['}', ')', ']'])

/** `/` 前是这些关键字时进入的是正则位置（否则是除法） */
const REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'case', 'do', 'else', 'yield', 'await'
])

/**
 * 极简 JS 词法扫描：跳过注释、字符串（含模板字符串的 ${} 嵌套）与正则字面量，
 * 只为定位属性声明，不做任何语义分析。
 * 正则字面量必须识别：`` /`([^`]+)`/ `` 这类内容里的反引号 / 引号会把朴素扫描器带偏，
 * 导致整文件被误判为「括号不闭合」而拒绝改写。
 */
function tokenize(src: string): Token[] {
  const tokens: Token[] = []
  const n = src.length
  let i = 0
  /** 最近一个有效（非注释）token，用于判定 `/` 是正则还是除法 */
  let lastSig: Token | null = null
  const push = (t: Token): void => {
    tokens.push(t)
    if (t.type !== 'comment') lastSig = t
  }
  const regexAllowed = (): boolean => {
    if (!lastSig) return true
    if (lastSig.type === 'punct') return lastSig.value !== ')' && lastSig.value !== ']'
    if (lastSig.type === 'word') return REGEX_KEYWORDS.has(lastSig.value ?? '')
    return false
  }
  while (i < n) {
    const c = src[i]
    // 注释
    if (c === '/' && src[i + 1] === '/') {
      let j = i
      while (j < n && src[j] !== '\n') j++
      tokens.push({ type: 'comment', start: i, end: j })
      i = j
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      let j = src.indexOf('*/', i + 2)
      j = j === -1 ? n : j + 2
      tokens.push({ type: 'comment', start: i, end: j })
      i = j
      continue
    }
    // 单/双引号字符串（换行即视为未闭合，交由上层校验兜底）
    if (c === '"' || c === "'") {
      let j = i + 1
      let terminated = false
      while (j < n) {
        if (src[j] === '\\') {
          j += 2
          continue
        }
        if (src[j] === c) {
          j++
          terminated = true
          break
        }
        if (src[j] === '\n') break
        j++
      }
      push({ type: 'string', start: i, end: j, terminated })
      i = j
      continue
    }
    // 模板字符串（${} 内可再嵌套字符串与花括号）
    if (c === '`') {
      let j = i + 1
      let terminated = false
      while (j < n) {
        if (src[j] === '\\') {
          j += 2
          continue
        }
        if (src[j] === '`') {
          j++
          terminated = true
          break
        }
        if (src[j] === '$' && src[j + 1] === '{') {
          let depth = 1
          j += 2
          while (j < n && depth > 0) {
            const ch = src[j]
            if (ch === '{') depth++
            else if (ch === '}') depth--
            else if (ch === '"' || ch === "'" || ch === '`') {
              const quote = ch
              j++
              while (j < n && src[j] !== quote) {
                if (src[j] === '\\') j++
                j++
              }
            }
            j++
          }
          continue
        }
        j++
      }
      push({ type: 'template', start: i, end: j, terminated })
      i = j
      continue
    }
    // 正则字面量（仅在 / 处于表达式起始位置时判定；整体跳过，内部括号引号不参与配对）
    if (c === '/' && regexAllowed()) {
      let j = i + 1
      let inClass = false
      let closed = false
      while (j < n) {
        const ch = src[j]
        if (ch === '\n') break
        if (ch === '\\') {
          j += 2
          continue
        }
        if (inClass) {
          if (ch === ']') inClass = false
          j++
          continue
        }
        if (ch === '[') {
          inClass = true
          j++
          continue
        }
        if (ch === '/') {
          j++
          closed = true
          break
        }
        j++
      }
      // 未闭合就退回按普通标点处理，交给 isBalanced 兜底
      if (closed) {
        while (j < n && /[\w$]/.test(src[j])) j++
        push({ type: 'regex', start: i, end: j })
        i = j
        continue
      }
    }
    if (/\s/.test(c)) {
      let j = i
      while (j < n && /\s/.test(src[j])) j++
      i = j
      continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i
      while (j < n && /[\w$]/.test(src[j])) j++
      push({ type: 'word', start: i, end: j, value: src.slice(i, j) })
      i = j
      continue
    }
    if (/[0-9]/.test(c)) {
      let j = i
      while (j < n && /[\w.]/.test(src[j])) j++
      push({ type: 'number', start: i, end: j, value: src.slice(i, j) })
      i = j
      continue
    }
    push({ type: 'punct', start: i, end: i + 1, value: c })
    i++
  }
  return tokens
}

/** 每个 token 之前的括号深度（{} () [] 统一计数） */
function bracketDepths(tokens: Token[]): number[] {
  const depths = new Array<number>(tokens.length)
  let depth = 0
  for (let i = 0; i < tokens.length; i++) {
    depths[i] = depth
    const t = tokens[i]
    if (t.type !== 'punct') continue
    if (OPEN_BRACKETS.has(t.value!)) depth++
    else if (CLOSE_BRACKETS.has(t.value!)) depth--
  }
  return depths
}

/** 跳过注释后的前一个有效 token */
function prevSignificant(tokens: Token[], idx: number): Token | null {
  for (let i = idx - 1; i >= 0; i--) {
    if (tokens[i].type !== 'comment') return tokens[i]
  }
  return null
}

/** 定位 `export default` / `module.exports =` 之后的第一个对象字面量 */
function findConfigObject(tokens: Token[]): { openIdx: number } | null {
  let anchor = -1
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type !== 'word') continue
    const prev = i > 0 ? tokens[i - 1] : null
    const prevWord = prev && prev.type === 'word' ? prev.value : null
    if (t.value === 'default' && prevWord === 'export') {
      anchor = i + 1
      break
    }
    const isModule =
      t.value === 'exports' &&
      ((prevWord === 'module') ||
        (prev?.type === 'punct' && prev.value === '.' && tokens[i - 2]?.type === 'word' && tokens[i - 2].value === 'module'))
    if (isModule && tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '=') {
      anchor = i + 2
      break
    }
  }
  if (anchor < 0) return null
  for (let i = anchor; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'comment' || t.type === 'string' || t.type === 'template') continue
    if (t.type === 'punct' && t.value === '{') return { openIdx: i }
    if (t.type === 'punct' && t.value === ';') return null
  }
  return null
}

/** 文件里最后一个顶层（深度 0）对象字面量的左花括号下标，找不到返回 -1 */
function lastTopLevelObject(tokens: Token[], depths: number[]): number {
  let idx = -1
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'punct' && t.value === '{' && depths[i] === 0) idx = i
  }
  return idx
}

/** 匹配给定左花括号的右花括号下标（依赖源码括号配对，已由 isBalanced 保证） */
function objectCloseIdx(tokens: Token[], depths: number[], openIdx: number): number {
  const target = depths[openIdx]
  for (let i = openIdx + 1; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type !== 'punct') continue
    if (t.value === '}' && depths[i] === target) return i
  }
  return tokens.length
}

/**
 * 挑出某个对象字面量的直接属性。
 * 同时用「token 区间」和「深度」约束：仅靠深度不足以区分同层的两个对象
 * （如 `const helpers = {...}` 与 `export default {...}` 的属性深度相同）。
 */
function pickInObject(
  tokens: Token[],
  depths: number[],
  candidates: PropStart[],
  openIdx: number
): PropStart[] {
  const closeIdx = objectCloseIdx(tokens, depths, openIdx)
  const propDepth = depths[openIdx] + 1
  return candidates.filter((c) => c.idx > openIdx && c.idx < closeIdx && c.depth === propDepth)
}

/** 目标对象：优先 `export default` / `module.exports =` 之后的第一个对象，否则文件里最后一个顶层对象 */
function targetObject(tokens: Token[], depths: number[]): { openIdx: number } | null {
  const exported = findConfigObject(tokens)
  if (exported) return exported
  const lastTop = lastTopLevelObject(tokens, depths)
  return lastTop >= 0 ? { openIdx: lastTop } : null
}

interface PropStart {
  key: string
  idx: number
  depth: number
}

/** 所有「word + :」且前一个有效 token 是 { 或 , 的候选属性（即对象字面量属性） */
function allPropStarts(tokens: Token[], depths: number[], wanted: Set<string>): PropStart[] {
  const out: PropStart[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type !== 'word' || !wanted.has(t.value!)) continue
    const next = tokens[i + 1]
    if (!next || next.type !== 'punct' || next.value !== ':') continue
    const prev = prevSignificant(tokens, i)
    if (!prev || prev.type !== 'punct' || (prev.value !== '{' && prev.value !== ',')) continue
    out.push({ key: t.value!, idx: i, depth: depths[i] })
  }
  return out
}

/**
 * 属性值的结束位置：从冒号往后扫，遇到与属性同层的 `,`（连逗号一起吃）、
 * 同层的闭括号（说明是最后一个属性，停在闭括号前），或同层的注释（注释属于对象、
 * 不属于该属性，不能顺手删掉）。
 */
function valueEnd(tokens: Token[], depths: number[], colonIdx: number, propDepth: number): { end: number } | null {
  let seenValue = false
  for (let i = colonIdx + 1; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'comment') {
      // 已经取到值之后才遇到同层注释 → 值到此为止
      if (seenValue && depths[i] === propDepth) return { end: t.start }
      continue
    }
    if (t.type !== 'punct') {
      seenValue = true
      continue
    }
    if (depths[i] === propDepth && t.value === ',') return { end: t.end }
    if (depths[i] === propDepth && CLOSE_BRACKETS.has(t.value!)) return { end: t.start }
    seenValue = true
  }
  return null
}

/** 区间 [a,b) 之间是否只有空白（用于判断两个属性是否相邻、可并成一段删除） */
function isBlankGap(src: string, a: number, b: number): boolean {
  for (let i = a; i < b; i++) {
    const c = src[i]
    if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') return false
  }
  return true
}

/**
 * 一段连续删除范围的最终边界（含前置缩进 / 换行与后置空白）。
 *
 * 换行的取舍必须「二选一」：
 * - 吃掉前置换行（前面不是注释）→ 后面就不再吃，否则上一行会和下一行黏在一起；
 * - 保留前置换行（前面是注释，吃掉会把 `})` 挤进注释行，直接变成语法错误）
 *   → 后面必须吃掉本行行尾的换行，否则会凭空多出一个空行。
 */
function removalSpan(src: string, start: number, end: number, prevIsComment: boolean): [number, number] {
  let s = start
  while (s > 0 && (src[s - 1] === ' ' || src[s - 1] === '\t')) s--
  const ateLeading = !prevIsComment && s > 0 && src[s - 1] === '\n'
  if (ateLeading) {
    s--
    if (s > 0 && src[s - 1] === '\r') s--
  }
  let e = end
  while (e < src.length && (src[e] === ' ' || src[e] === '\t')) e++
  if (!ateLeading) {
    if (src[e] === '\r' && src[e + 1] === '\n') e += 2
    else if (src[e] === '\n') e += 1
  }
  return [s, e]
}

function isBalanced(tokens: Token[]): boolean {
  let depth = 0
  for (const t of tokens) {
    if (t.type === 'string' || t.type === 'template') {
      if (!t.terminated) return false
      continue
    }
    if (t.type !== 'punct') continue
    if (OPEN_BRACKETS.has(t.value!)) depth++
    else if (CLOSE_BRACKETS.has(t.value!)) {
      depth--
      if (depth < 0) return false
    }
  }
  return depth === 0
}

/**
 * 从配置源码中删除指定的顶层字面量键。
 * 返回 next（删除后的源码）与 removed（确实删掉的键）；删不掉的键不返回，由调用方报告。
 */
export function stripShadowedKeys(src: string, keys: readonly string[]): StripResult {
  const wanted = new Set(keys)
  if (wanted.size === 0 || !src) return { next: src, removed: [] }

  const tokens = tokenize(src)
  if (!isBalanced(tokens)) throw new Error('配置文件存在未闭合的字符串或括号，已放弃自动改写')

  const depths = bracketDepths(tokens)
  const candidates = allPropStarts(tokens, depths, wanted)

  // 只认「目标对象的直接属性」，绝不越层删嵌套同名键、也不动同层其它对象
  let picked: PropStart[] = []
  const object = targetObject(tokens, depths)
  if (object) picked = pickInObject(tokens, depths, candidates, object.openIdx)
  if (picked.length === 0) return { next: src, removed: [] }

  const raw: Array<{ start: number; end: number; key: string; prevIsComment: boolean }> = []
  for (const prop of picked) {
    const end = valueEnd(tokens, depths, prop.idx + 1, prop.depth)
    if (!end) continue
    // 词法流里紧邻的前一个 token 是注释（中间只隔空白），删除时必须保留换行
    raw.push({
      start: tokens[prop.idx].start,
      end: end.end,
      key: prop.key,
      prevIsComment: tokens[prop.idx - 1]?.type === 'comment'
    })
  }
  if (raw.length === 0) return { next: src, removed: [] }

  raw.sort((a, b) => a.start - b.start)

  // 相邻属性（间隔只有空白）并成一段，换行取舍按整段统一决定：
  // 各删各的会重复吃同一条换行 → 范围重叠 → 删出语法错误
  interface Run {
    start: number
    end: number
    keys: string[]
    prevIsComment: boolean
  }
  const runs: Run[] = []
  for (const r of raw) {
    const last = runs[runs.length - 1]
    if (last && isBlankGap(src, last.end, r.start)) {
      if (r.end > last.end) last.end = r.end
      last.keys.push(r.key)
    } else {
      runs.push({ start: r.start, end: r.end, keys: [r.key], prevIsComment: r.prevIsComment })
    }
  }

  const removals: Array<{ start: number; end: number; keys: string[] }> = []
  for (const run of runs) {
    const [s, e] = removalSpan(src, run.start, run.end, run.prevIsComment)
    if (e <= s) continue
    removals.push({ start: s, end: e, keys: run.keys })
  }
  if (removals.length === 0) return { next: src, removed: [] }

  // 从后往前删，避免前面的删除让后面的下标失效
  removals.sort((a, b) => b.start - a.start)
  let next = src
  const removed: string[] = []
  for (const r of removals) {
    next = next.slice(0, r.start) + next.slice(r.end)
    removed.push(...r.keys)
  }

  const afterTokens = tokenize(next)
  if (!isBalanced(afterTokens)) throw new Error('删除后配置文件结构异常，已放弃自动改写')
  // 残留检查只针对目标对象本身：文件其它位置的同名键（辅助对象、嵌套字段）本来就该留着
  const afterDepths = bracketDepths(afterTokens)
  const afterObject = targetObject(afterTokens, afterDepths)
  if (afterObject) {
    const afterCandidates = allPropStarts(afterTokens, afterDepths, wanted)
    const leftovers = pickInObject(afterTokens, afterDepths, afterCandidates, afterObject.openIdx)
    if (leftovers.length > 0) {
      throw new Error(`删除后仍检测到字段: ${leftovers.map((l) => l.key).join(', ')}，已放弃自动改写`)
    }
  }

  return { next, removed }
}

// ---------------------------------------------------------------- 读取键值

/** 值能否安全写进 studio.config.json（函数 / 正则 / undefined 等会静默丢数据，直接判不可接管） */
export function isJsonSafe(value: unknown, depth = 0): boolean {
  if (depth > 12) return false
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every((v) => isJsonSafe(v, depth + 1))
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).every((v) => isJsonSafe(v, depth + 1))
  }
  return false
}

/**
 * 动态加载配置文件的 default 导出。
 *
 * VitePress 配置常写 `import x from './y.json'`（Vite / esbuild 允许省略导入属性），
 * 但 Node 的 ESM 加载器强制要求 `with { type: 'json' }`，直接 import 会抛
 * ERR_IMPORT_ATTRIBUTE_MISSING。这里补上属性后用同目录的临时副本重试：
 * 相对导入路径不变（同目录），扩展名不变（类型剥离规则一致），读完立即删除。
 */
async function importDefault(configAbsPath: string): Promise<unknown> {
  // 带 query 绕过 ESM 模块缓存，保证读到的是磁盘上的最新内容
  const url = `${pathToFileURL(configAbsPath).href}?adopt=${Date.now()}`
  try {
    const mod = (await import(url)) as { default?: unknown }
    return mod?.default
  } catch (e) {
    const code = (e as { code?: string }).code
    const msg = (e as Error).message
    if (code !== 'ERR_IMPORT_ATTRIBUTE_MISSING' && !msg.includes('needs an import attribute')) throw e
    return await importWithJsonAttributes(configAbsPath, msg)
  }
}

const TMP_PREFIX = '.studio-read-'
const TMP_TTL_MS = 10 * 60 * 1000

async function importWithJsonAttributes(configAbsPath: string, originalError: string): Promise<unknown> {
  const src = fs.readFileSync(configAbsPath, 'utf-8')
  const patched = src.replace(
    /(from\s+(['"])([^'"]+\.json)\2)(?!\s+(?:with|assert)\b)/g,
    "$1 with { type: 'json' }"
  )
  if (patched === src) throw new Error(`读取配置文件失败: ${originalError}`)

  const dir = path.dirname(configAbsPath)
  const now = Date.now()
  // 清掉上次异常退出残留的临时副本，避免越积越多
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(TMP_PREFIX)) continue
    try {
      const p = path.join(dir, f)
      if (now - fs.statSync(p).mtimeMs > TMP_TTL_MS) fs.unlinkSync(p)
    } catch { /* 忽略 */ }
  }

  const tmp = path.join(
    dir,
    `${TMP_PREFIX}${now}-${Math.random().toString(36).slice(2, 8)}${path.extname(configAbsPath)}`
  )
  fs.writeFileSync(tmp, patched, 'utf-8')
  try {
    const mod = (await import(`${pathToFileURL(tmp).href}?adopt=${now}`)) as { default?: unknown }
    return mod?.default
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch { /* 已被清理 */ }
  }
}

// ---------------------------------------------------------------- 迁移向导用的源码形态探测

export interface KeySourceInfo {
  key: string
  /** 值是否为纯字面量（无标识符 / 函数调用 / 模板插值）；false 表示运行时计算生成，接管即冻结为静态快照 */
  literal: boolean
}

const LITERAL_WORDS = new Set(['true', 'false', 'null'])
const LITERAL_PUNCT = new Set(['[', ']', '{', '}', ':', ','])

/**
 * 检查目标对象里若干键的值源码形态（literal / 动态计算）。
 * 判定保守：值区间里出现任何非常量词法（标识符、调用括号、`${}` 插值等）即算动态。
 */
export function inspectTopLevelKeys(src: string, keys: readonly string[]): Map<string, KeySourceInfo> {
  const out = new Map<string, KeySourceInfo>()
  const wanted = new Set(keys)
  if (wanted.size === 0 || !src) return out
  const tokens = tokenize(src)
  if (!isBalanced(tokens)) return out
  const depths = bracketDepths(tokens)
  const object = targetObject(tokens, depths)
  if (!object) return out
  const props = pickInObject(tokens, depths, allPropStarts(tokens, depths, wanted), object.openIdx)
  for (const prop of props) {
    const end = valueEnd(tokens, depths, prop.idx + 1, prop.depth)
    if (!end) continue
    let literal = true
    for (let i = prop.idx + 2; i < tokens.length && tokens[i].start < end.end; i++) {
      const t = tokens[i]
      if (t.type === 'comment') continue
      if (t.type === 'string' || t.type === 'number') continue
      if (t.type === 'template') {
        if (src.slice(t.start, t.end).includes('${')) {
          literal = false
          break
        }
        continue
      }
      if (t.type === 'word') {
        if (!LITERAL_WORDS.has(t.value!)) literal = false
        break
      }
      if (!LITERAL_PUNCT.has(t.value!)) literal = false
      if (!literal) break
    }
    out.set(prop.key, { key: prop.key, literal })
  }
  return out
}

/** 目标对象的全部直接键名 + 是否存在 spread（`...x`）；用于快照失败时的兜底分类 */
export function scanTopLevelKeys(src: string): { keys: string[]; hasSpread: boolean } {
  const keys: string[] = []
  let hasSpread = false
  try {
    const tokens = tokenize(src)
    if (!isBalanced(tokens)) return { keys, hasSpread }
    const depths = bracketDepths(tokens)
    const object = targetObject(tokens, depths)
    if (!object) return { keys, hasSpread }
    const closeIdx = objectCloseIdx(tokens, depths, object.openIdx)
    const propDepth = depths[object.openIdx] + 1
    for (let i = object.openIdx + 1; i < closeIdx; i++) {
      const t = tokens[i]
      if (depths[i] !== propDepth) continue
      if (t.type === 'punct' && t.value === '.') {
        if (tokens[i + 1]?.value === '.' && tokens[i + 2]?.value === '.') hasSpread = true
        continue
      }
      if (t.type !== 'word' && t.type !== 'string') continue
      const next = tokens[i + 1]
      if (next && next.type === 'punct' && next.value === ':') keys.push(t.value!)
    }
  } catch {
    /* 扫描失败按空结果处理 */
  }
  return { keys, hasSpread }
}

/**
 * 用分词器判断配置对象里真正会遮蔽 Studio 的顶层键。
 * `parsed=false` 表示定位不到配置对象（写法特殊 / 括号不配平），此时结果不可信，
 * 调用方应回退到保守的正则提示，而不是当作「没有遮蔽键」。
 */
export function detectShadowedConfigKeys(
  src: string,
  keys: readonly string[]
): { keys: string[]; parsed: boolean } {
  try {
    const tokens = tokenize(src)
    if (!isBalanced(tokens)) return { keys: [], parsed: false }
    if (!targetObject(tokens, bracketDepths(tokens))) return { keys: [], parsed: false }
  } catch {
    return { keys: [], parsed: false }
  }
  return { keys: [...inspectTopLevelKeys(src, keys).keys()], parsed: true }
}

/**
 * 读取配置文件中指定键的当前值。
 * JSON 配置直接 parse；TS/JS 配置动态 import（Node ≥ 22.18 原生类型剥离可加载 .ts/.mts）。
 * 读取失败会抛出带中文原因的错误，由接口转成用户可读的提示。
 */
export async function loadConfigValues(
  configAbsPath: string,
  keys: readonly string[]
): Promise<Record<string, unknown>> {
  let exported: unknown
  try {
    const ext = path.extname(configAbsPath).toLowerCase()
    exported =
      ext === '.json'
        ? JSON.parse(fs.readFileSync(configAbsPath, 'utf-8'))
        : await importDefault(configAbsPath)
  } catch (e) {
    const msg = (e as Error).message
    if (/ERR_UNKNOWN_FILE_EXTENSION|Unknown file extension|Cannot find module|ERR_MODULE_NOT_FOUND/.test(msg)) {
      throw new Error(
        '当前 Node 版本无法直接加载该配置文件（自动接管需要 Node ≥ 22.18），请手动把这些字段移到 Studio 管理的配置中'
      )
    }
    throw new Error(`读取配置文件失败: ${msg}`)
  }

  if (typeof exported === 'function') {
    exported = await (exported as (ctx: Record<string, unknown>) => unknown)({
      command: 'build',
      mode: 'production'
    })
  }
  if (typeof exported !== 'object' || exported === null || Array.isArray(exported)) {
    throw new Error('配置文件没有导出对象，无法自动接管')
  }

  const source = exported as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(source, k)) out[k] = source[k]
  }
  return out
}

// ---------- 合并规划 ----------

export interface ShadowAdoptPlan {
  /** 合并后的 studio.config.json 内容 */
  proposed: StudioConfig
  /** 实际写入 studio.config.json 的键 */
  adopted: string[]
  /** Studio 侧存过、但从未生效（被 config.mts 遮蔽）且与生效值不同的键，将被覆盖 */
  valueChanges: Array<{ key: string; live: unknown; studio: unknown }>
}

/**
 * 遮蔽键接管的合并规划：**一律以站点当前生效值为准**写入 Studio。
 *
 * 为什么是用户值而不是 Studio 值：托管包装是 `{ ...studioConfig, ...userConfig }`、
 * 注入模式是 `...studioConfig` 展开在前（见 buildWrapperContent 头注释「合并时用户配置的
 * 字面量键优先」），两种模式下 config.mts 的字面量键都胜出 —— 也就是说 config.mts 里
 * 那个值才是当前生效值，studio.config.json 里同名的值一直被遮蔽、从未生效过。
 *
 * 接管只是「把字段搬进 Studio」，必须是**站点表现零变化**的搬运动作，所以要搬生效的那个值。
 * 反过来用 Studio 的旧值会静默改掉站点表现，而且和产品其它地方的「用户值优先」原则相反
 * （head 标签去重丢 Studio 的、buildEnd 让用户的最后跑、迁移向导 record[k] = cfg[k]）。
 *
 * valueChanges 报的是「Studio 侧存过一个从未生效的值，这次会被生效值覆盖」——
 * 这条改动在 studio.config.json 的 diff 里能看到，单独提示是为了让用户明白那个旧值去哪了。
 */
export function planShadowAdopt(
  diskConfig: StudioConfig,
  values: Record<string, unknown>,
  removed: readonly string[]
): ShadowAdoptPlan {
  const proposed = { ...diskConfig } as StudioConfig
  const record = proposed as unknown as Record<string, unknown>
  const adopted: string[] = []
  const valueChanges: Array<{ key: string; live: unknown; studio: unknown }> = []

  for (const k of removed) {
    const studio = record[k]
    if (studio !== undefined && deepDiff(studio, values[k]).length > 0) {
      valueChanges.push({ key: k, live: values[k], studio })
    }
    record[k] = values[k]
    adopted.push(k)
  }

  return { proposed, adopted, valueChanges }
}
