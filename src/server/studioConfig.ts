import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { StudioConfig } from '../shared/types.js'
import { deepDiff } from './diff.js'

export const STUDIO_CONFIG_NAME = 'studio.config.json'

/** studio.config.json 允许出现的顶层键（也是「可交给 Studio 管理」的键集合） */
export const STUDIO_CONFIG_KEYS: readonly string[] = [
  'title', 'titleTemplate', 'description', 'lang', 'base', 'siteUrl',
  'head', 'cleanUrls', 'ignoreDeadLinks', 'appearance', 'lastUpdated',
  'columns', 'themeConfig'
]

/** studio.config.json 绝对路径 */
export function studioConfigPath(vitepressDir: string): string {
  return path.join(vitepressDir, STUDIO_CONFIG_NAME)
}

export function readStudioConfig(vitepressDir: string): { config: StudioConfig; hash: string; exists: boolean } {
  const file = studioConfigPath(vitepressDir)
  if (!fs.existsSync(file)) {
    return { config: {}, hash: hashOf('{}'), exists: false }
  }
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf-8')
  } catch {
    raw = '{}'
  }
  let config: StudioConfig
  try {
    config = JSON.parse(raw) as StudioConfig
  } catch {
    throw new Error(`studio.config.json 内容不是合法 JSON，请先手动修复：${file}`)
  }
  return { config, hash: hashOf(raw), exists: true }
}

export function writeStudioConfig(vitepressDir: string, config: StudioConfig): string {
  const file = studioConfigPath(vitepressDir)
  const content = JSON.stringify(config, null, 2) + '\n'
  fs.writeFileSync(file, content, 'utf-8')
  return hashOf(content)
}

export function hashOf(content: string): string {
  return crypto.createHash('sha1').update(content).digest('hex')
}

/** 计算写入 studio.config.json 的 diff（当前磁盘内容 vs 提议内容） */
export function previewConfigDiff(vitepressDir: string, proposed: StudioConfig): ReturnType<typeof deepDiff> {
  const { config: current } = readStudioConfig(vitepressDir)
  return deepDiff(current, proposed)
}
