import type { DiffEntry } from '../shared/types.js'

/**
 * 纯对象深度 diff，生成点分隔路径（数组用 [i]）。
 * 仅处理可 JSON 化的数据，足够覆盖配置场景。
 */
export function deepDiff(before: unknown, after: unknown, basePath = ''): DiffEntry[] {
  const out: DiffEntry[] = []

  if (JSON.stringify(before) === JSON.stringify(after)) return out

  const bothObj = isPlainObject(before) && isPlainObject(after)
  const bothArr = Array.isArray(before) && Array.isArray(after)

  if (bothObj) {
    const b = before as Record<string, unknown>
    const a = after as Record<string, unknown>
    const keys = new Set([...Object.keys(b), ...Object.keys(a)])
    for (const k of keys) {
      const p = basePath ? `${basePath}.${k}` : k
      if (!(k in b)) out.push({ path: p, type: 'add', after: a[k] })
      else if (!(k in a)) out.push({ path: p, type: 'remove', before: b[k] })
      else out.push(...deepDiff(b[k], a[k], p))
    }
    return out
  }

  if (bothArr) {
    const b = before as unknown[]
    const a = after as unknown[]
    const max = Math.max(b.length, a.length)
    for (let i = 0; i < max; i++) {
      const p = `${basePath}[${i}]`
      if (i >= b.length) out.push({ path: p, type: 'add', after: a[i] })
      else if (i >= a.length) out.push({ path: p, type: 'remove', before: b[i] })
      else out.push(...deepDiff(b[i], a[i], p))
    }
    return out
  }

  out.push({ path: basePath, type: 'change', before, after })
  return out
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 简单格式化值用于 diff 展示 */
export function formatValue(v: unknown): string {
  if (v === undefined) return '—'
  if (typeof v === 'string') return JSON.stringify(v)
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}
