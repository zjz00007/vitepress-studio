/**
 * 品牌色阶派生（纯函数，前后端共用，scripts/theme.test.ts 直接跑）。
 *
 * 思路参考 Docusaurus 的单主色派生法：用户只填一个 accent，
 * 工具按 VitePress 默认主题的 token 语义派生整套色阶：
 * - --vp-c-brand-1：正文/链接前景色，对页面背景保证 WCAG AA（≥4.5:1）
 * - --vp-c-brand-2：hover 态（浅色模式略亮、深色模式略亮）
 * - --vp-c-brand-3：基准色（按钮底色/边框），即用户选的 accent
 * - --vp-c-brand-soft：淡染背景（rgba）
 * 浅色模式压暗至对 #ffffff 达标，深色模式提亮至对 #1e1e1e 达标。
 */
import type { StudioThemeConfig, ThemeBrand } from './types.js'
import { effectiveBrand, presetById } from './themePresets.js'

export interface Hsl {
  h: number
  s: number
  l: number
}

const HEX_RE = /^#?([0-9a-fA-F]{6})$/

export function normalizeHex(hex: string): string | null {
  const m = HEX_RE.exec(String(hex || '').trim())
  return m ? '#' + m[1].toLowerCase() : null
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const norm = normalizeHex(hex)
  if (!norm) return null
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16)
  }
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  return '#' + [r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('')
}

export function hexToHsl(hex: string): Hsl | null {
  const rgb = hexToRgb(hex)
  if (!rgb) return null
  const r = rgb.r / 255
  const g = rgb.g / 255
  const b = rgb.b / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l: l * 100 }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return { h: h * 360, s: s * 100, l: l * 100 }
}

export function hslToHex(c: Hsl): string {
  const h = ((c.h % 360) + 360) % 360 / 360
  const s = Math.max(0, Math.min(100, c.s)) / 100
  const l = Math.max(0, Math.min(100, c.l)) / 100
  if (s === 0) {
    const v = Math.round(l * 255)
    return rgbToHex(v, v, v)
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue2rgb = (t: number) => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  return rgbToHex(hue2rgb(h + 1 / 3) * 255, hue2rgb(h) * 255, hue2rgb(h - 1 / 3) * 255)
}

/** WCAG 相对亮度 */
export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex)
  if (!rgb) return 0
  const lin = (c: number) => {
    const v = c / 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b)
}

/** WCAG 对比度（1~21） */
export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

/** 沿明度方向步进逼近，直到对 bg 的对比度 ≥ target（或触界） */
function convergeToContrast(hex: string, bg: string, target: number, dir: 1 | -1): string {
  const hsl = hexToHsl(hex)
  if (!hsl) return hex
  if (contrastRatio(hslToHex(hsl), bg) >= target) return hslToHex(hsl)
  let best = hslToHex(hsl)
  for (let i = 1; i <= 30; i++) {
    const next: Hsl = { h: hsl.h, s: hsl.s, l: Math.max(2, Math.min(98, hsl.l + dir * i * 3)) }
    const out = hslToHex(next)
    best = out
    if (contrastRatio(out, bg) >= target) return out
    if (next.l <= 2 || next.l >= 98) break
  }
  return best
}

function shift(hex: string, dl: number): string {
  const hsl = hexToHsl(hex)
  if (!hsl) return hex
  return hslToHex({ ...hsl, l: Math.max(2, Math.min(98, hsl.l + dl)) })
}

function softOf(hex: string, alpha = 0.14): string {
  const rgb = hexToRgb(hex)
  if (!rgb) return 'rgba(0, 0, 0, 0.14)'
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`
}

/**
 * 单主色 → VitePress brand token 全集（分浅色/深色两组）。
 * 浅色模式对 #ffffff、深色模式对 #1e1e1e 保证 brand-1 达 WCAG AA。
 */
export function deriveBrandScale(brand: ThemeBrand): {
  light: Record<string, string>
  dark: Record<string, string>
} {
  const lightAccent = normalizeHex(brand.light) ?? '#0052d9'
  const darkAccent = normalizeHex(brand.dark) ?? lightAccent
  const b1 = convergeToContrast(lightAccent, '#ffffff', 4.5, -1)
  const d1 = convergeToContrast(darkAccent, '#1e1e1e', 4.5, 1)
  return {
    light: {
      '--vp-c-brand-1': b1,
      '--vp-c-brand-2': shift(lightAccent, 8),
      '--vp-c-brand-3': lightAccent,
      '--vp-c-brand-soft': softOf(b1)
    },
    dark: {
      '--vp-c-brand-1': d1,
      '--vp-c-brand-2': shift(darkAccent, 8),
      '--vp-c-brand-3': darkAccent,
      '--vp-c-brand-soft': softOf(d1)
    }
  }
}

function renderVars(map: Record<string, string>, selector: string): string {
  const lines = Object.entries(map).map(([k, v]) => `  ${k}: ${v};`)
  if (!lines.length) return ''
  return `${selector} {\n${lines.join('\n')}\n}`
}

/**
 * 由 theme 配置产出完整调色 CSS（palette.css / head 注入共用同一实现）。
 * 无任何可派生内容时返回 ''（调用方据此跳过写文件）。
 *
 * @param options.hideNativeFooter 富页脚启用时隐藏 VitePress 原生 .VPFooter，避免双页脚。
 *   页脚已迁到 features（不再属于 theme），故单独传入。
 */
export function buildPaletteCss(
  theme: StudioThemeConfig | undefined | null,
  options?: { hideNativeFooter?: boolean }
): string {
  const blocks: string[] = []
  const brand = effectiveBrand(theme)
  if (brand) {
    const scale = deriveBrandScale(brand)
    const preset = presetById(theme?.preset)
    const heroLight: Record<string, string> = {}
    const heroDark: Record<string, string> = {}
    if (preset?.hero?.gradient) {
      // 标题渐变：accent → 提亮档（复刻官方模板的 -webkit-linear-gradient 写法）
      const grad = `linear-gradient(120deg, ${brand.light} 30%, ${shift(brand.light, 18)})`
      heroLight['--vp-home-hero-name-background'] = grad
      heroDark['--vp-home-hero-name-background'] = `linear-gradient(120deg, ${brand.dark} 30%, ${shift(brand.dark, 18)})`
      heroLight['--vp-home-hero-name-color'] = 'transparent'
      heroDark['--vp-home-hero-name-color'] = 'transparent'
    }
    if (preset?.hero?.imageBg) {
      // hero 配图光晕背景：brand-soft 淡染
      heroLight['--vp-home-hero-image-background-image'] = `linear-gradient(-45deg, ${softOf(brand.light, 0.75)} 50%, ${softOf(shift(brand.light, 20), 0.75)} 50%)`
      heroDark['--vp-home-hero-image-background-image'] = `linear-gradient(-45deg, ${softOf(brand.dark, 0.55)} 50%, ${softOf(shift(brand.dark, 20), 0.55)} 50%)`
      heroLight['--vp-home-hero-image-filter'] = 'blur(44px)'
      heroDark['--vp-home-hero-image-filter'] = 'blur(44px)'
    }
    blocks.push(renderVars({ ...scale.light, ...heroLight }, ':root'))
    blocks.push(renderVars({ ...scale.dark, ...heroDark }, '.dark'))
  }
  // 富页脚启用时隐藏原生 .VPFooter，避免双页脚
  if (options?.hideNativeFooter) {
    blocks.push('.VPFooter {\n  display: none;\n}')
  }
  return blocks.filter(Boolean).join('\n') + (blocks.length ? '\n' : '')
}
