/**
 * config.mts 入口注入。
 *
 * 仅处理三种保守可识别的形态：
 * 1. export default defineConfig({ ... })
 * 2. export default defineConfig(() => ({ ... }))（含 async、参数）
 * 3. export default { ... }
 *
 * 其余形态（函数体内 return 的复杂写法等）拒绝自动注入并给出手动指引，
 * 绝不猜测性修改用户代码。
 */

export interface InjectResult {
  ok: boolean
  reason?: string
  content?: string
}

const IMPORT_LINE = `import studioConfig from './studio.config.json'`

export function buildInjectedContent(original: string): InjectResult {
  if (original.includes('studio.config.json')) {
    return { ok: false, reason: '配置文件已包含 studio.config.json 合并入口，无需重复注入。' }
  }

  // 标识符冲突检查
  if (/\b(studioConfig)\s*[:=]/.test(original)) {
    return { ok: false, reason: '代码中已存在名为 studioConfig 的标识符，请手动修改避免冲突。' }
  }

  // 1. defineConfig({ ... })  直接对象形态
  let next = tryInjectObjectForm(original)
  // 2. defineConfig(() => ({ ... }))  箭头函数返回对象形态
  if (!next.ok) next = tryInjectArrowObjectForm(original)
  // 3. export default { ... }  裸对象形态
  if (!next.ok) next = tryInjectBareObjectForm(original)

  if (!next.ok || !next.content) return next

  // 注入 import 行（放在最后一个顶层 import 之后）
  const withImport = insertImport(next.content)
  return { ok: true, content: withImport }
}

function tryInjectObjectForm(content: string): InjectResult {
  const re = /defineConfig\s*\(\s*\{/
  const m = re.exec(content)
  if (!m) return { ok: false }
  const insertAt = m.index + m[0].length
  return { ok: true, content: content.slice(0, insertAt) + '\n  ...studioConfig,' + content.slice(insertAt) }
}

function tryInjectArrowObjectForm(content: string): InjectResult {
  // defineConfig(async (ctx) => ({ ... }))
  const re = /defineConfig\s*\(\s*(async\s+)?\(?[\w{},\s:]*\)?\s*=>\s*\(\s*\{/
  const m = re.exec(content)
  if (!m) return { ok: false }
  const insertAt = m.index + m[0].length
  return { ok: true, content: content.slice(0, insertAt) + ' ...studioConfig,' + content.slice(insertAt) }
}

function tryInjectBareObjectForm(content: string): InjectResult {
  const re = /export\s+default\s*\{/
  const m = re.exec(content)
  if (!m) return { ok: false }
  const insertAt = m.index + m[0].length
  return { ok: true, content: content.slice(0, insertAt) + '\n  ...studioConfig,' + content.slice(insertAt) }
}

function insertImport(content: string): string {
  // 找最后一个顶层 import 语句行尾
  const lines = content.split('\n')
  let lastImportIdx = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*import\s.+/.test(lines[i])) {
      // 多行 import：推进到闭合的 from 行
      let j = i
      if (!/from\s+['"]/.test(lines[i]) && lines[i].includes('{')) {
        while (j < lines.length - 1 && !/from\s+['"]/.test(lines[j])) j++
      }
      lastImportIdx = j
    }
  }
  const line = lastImportIdx === -1 ? (hasShebangOrComment(content) ? 0 : 0) : lastImportIdx + 1
  lines.splice(line, 0, IMPORT_LINE)
  return lines.join('\n')
}

function hasShebangOrComment(_content: string): boolean {
  return false
}

/** 剥离 Studio 注入的两行（import + ...studioConfig 展开），用于切换托管模式时还原 config.mts */
export function stripInjectedContent(original: string): string {
  return original
    .split('\n')
    .filter(
      (line) =>
        !/^\s*import\s+studioConfig\s+from\s+['"]\.\/studio\.config\.json['"];?\s*$/.test(line) &&
        !/^\s*\.\.\.studioConfig,?\s*$/.test(line)
    )
    .join('\n')
}

/** 生成无法自动注入时的手动指引文本 */
export function manualGuide(configFileName: string): string {
  return [
    '无法自动识别配置文件写法，请手动完成一次性接入：',
    '',
    `1. 在 ${configFileName} 顶部添加：`,
    `   ${IMPORT_LINE}`,
    '',
    '2. 在导出对象内部第一行添加展开合并：',
    '   ...studioConfig,',
    '',
    '   // 普通对象导出：',
    '   export default defineConfig({',
    '     ...studioConfig,',
    '     // 你的其他配置',
    '   })',
    '',
    '   // 函数导出时，展开必须写在返回的对象内部：',
    '   export default defineConfig(() => ({',
    '     ...studioConfig,',
    '     // 你的其他配置',
    '   }))'
  ].join('\n')
}
