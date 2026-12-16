/**
 * 内置主题预设目录（纯数据 + 纯函数，前后端共用）。
 *
 * 定位：预设 = 官方默认主题之上的一层「皮肤」（品牌色 + hero 风格组合），
 * 不是可替换的第三方主题包。套用预设只写 studio.config.json 的 theme 字段，
 * 实际生效靠服务端派生 palette.css / 主题文件（见 server/theme.ts）。
 *
 * 本文件不得 import colorScale.ts（colorScale 反向依赖本文件，避免循环）。
 */
import type { StudioThemeConfig, ThemeBrand, ThemePresetId } from './types.js'

export interface ThemePreset {
  id: ThemePresetId
  name: string
  desc: string
  /** null = 不改色（官方原样） */
  brand: ThemeBrand | null
  /** hero 视觉风格开关（由 buildPaletteCss 按 brand 派生具体 token 值） */
  hero?: { gradient?: boolean; imageBg?: boolean }
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'default',
    name: '官方默认',
    desc: 'VitePress 官方模板原样，不覆盖任何颜色',
    brand: null
  },
  {
    id: 'ocean',
    name: '海洋蓝',
    desc: '沉稳专业，适合技术文档与产品站',
    brand: { light: '#0284c7', dark: '#38bdf8' },
    hero: { gradient: true, imageBg: true }
  },
  {
    id: 'forest',
    name: '森林绿',
    desc: '接近官方绿的清新自然风',
    brand: { light: '#059669', dark: '#34d399' },
    hero: { gradient: true, imageBg: true }
  },
  {
    id: 'violet',
    name: '紫罗兰',
    desc: '科技与创意感，适合 AI/工具类产品',
    brand: { light: '#7c3aed', dark: '#a78bfa' },
    hero: { gradient: true, imageBg: true }
  },
  {
    id: 'rose',
    name: '玫瑰红',
    desc: '热情醒目，适合活动与品牌站',
    brand: { light: '#e11d48', dark: '#fb7185' },
    hero: { gradient: true, imageBg: true }
  },
  {
    id: 'amber',
    name: '琥珀橙',
    desc: '温暖活力，适合社区与内容站',
    brand: { light: '#d97706', dark: '#fbbf24' },
    hero: { gradient: true, imageBg: true }
  }
]

export function presetById(id?: ThemePresetId): ThemePreset | undefined {
  if (!id) return undefined
  return THEME_PRESETS.find((p) => p.id === id)
}

/** 生效主色：手动 brand 覆盖 > 预设 brand > 无（不改色） */
export function effectiveBrand(theme: StudioThemeConfig | undefined | null): ThemeBrand | null {
  if (!theme) return null
  if (theme.brand && (theme.brand.light || theme.brand.dark)) return theme.brand
  return presetById(theme.preset)?.brand ?? null
}

/**
 * VitePress 官方默认主色：即默认主题的 --vp-c-indigo-1（亮 #3451b2 / 暗 #a8b1ff）。
 * preset=default 时不覆盖任何颜色，前端用的就是这两个值，预览/theme-color 必须同源。
 */
export const OFFICIAL_BRAND: ThemeBrand = { light: '#3451b2', dark: '#a8b1ff' }

/** 实际生效主色：手动 brand > 预设 brand > 官方默认（永不为 null，供 theme-color 等派生取色） */
export function resolvedBrand(theme: StudioThemeConfig | undefined | null): ThemeBrand {
  return effectiveBrand(theme) ?? OFFICIAL_BRAND
}
