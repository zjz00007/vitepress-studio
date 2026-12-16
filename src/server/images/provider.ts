/**
 * 图片存储分层（provider 接口）。
 *
 * 为什么要这一层：面板、useImageLibrary、api/images 只依赖接口，
 * 接 COS/OSS 只是新增一个实现，不用回头改所有上传点。
 *
 * Phase 1：local（public/images，零配置，行为与之前一致）。
 * Phase 2：cos / oss（服务端代理上传，浏览器不接触凭证、不需要桶 CORS/STS）；
 *          配置了云端但缺凭证/缺 SDK/网络失败时明确报错，**不静默退回本地**
 *          （避免图一半在本地一半在云上）。SDK 缺失可在设置页可视化一键安装。
 */
import type { Stats } from 'node:fs'
import type {
  ImageCategory,
  ImageItem,
  MediaProviderId,
  MediaTestResult,
  UploadResponse
} from '../../shared/types.js'
import { loadMediaSecrets, loadMediaSettings, type MediaSecretValues, type MediaSettings } from '../settings.js'
import { createCosImageProvider } from './cos.js'
import { createLocalImageProvider } from './local.js'
import { createOssImageProvider } from './oss.js'

export interface ImageUploadInput {
  /** 原始文件名，仅用于诊断；落盘扩展名按 magic bytes 决定 */
  filename: string
  /** 已解码的字节（不在这里接 base64） */
  data: Buffer
  category?: Exclude<ImageCategory, ''>
}

export type ImageReadResult =
  | { kind: 'file'; abs: string; mime: string; stat: Stats }
  | { kind: 'redirect'; url: string }

export interface ImageProvider {
  readonly id: MediaProviderId
  upload(input: ImageUploadInput): Promise<UploadResponse>
  list(): Promise<ImageItem[]>
  /**
   * relPath 为相对 srcDir 的 POSIX 路径（public/images/...）或云对象 key；防穿越由实现负责。
   * 云端实现返回带短时签名的 302：Studio 预览不依赖桶的公共读 / Referer 防盗链配置；
   * 写进 Markdown 的 ImageItem.url 仍是公开/CDN 地址，二者用途不同。
   */
  read(relPath: string): Promise<ImageReadResult | null>
  /**
   * 删除图片。local 会调用 beforeDelete 做本地备份；
   * COS / OSS 直接删除云端对象，不可恢复（需要历史版本请在桶上开启版本控制）。
   */
  remove(relPath: string, hooks?: { beforeDelete?: (abs: string) => void }): Promise<void>
  /** 设置页「测试连接」用；失败通过返回值说明，不抛异常 */
  test(): Promise<MediaTestResult>
}

/** 按给定设置创建 provider（测试/路由共用；设置文件变化后重新调用即可） */
export function createImageProviderFor(
  settings: MediaSettings,
  secrets: MediaSecretValues,
  srcDirAbs: string,
  projectRoot?: string
): ImageProvider {
  if (settings.provider === 'cos') return createCosImageProvider(settings, secrets, projectRoot)
  if (settings.provider === 'oss') return createOssImageProvider(settings, secrets, projectRoot)
  return createLocalImageProvider(srcDirAbs)
}

/** 按当前生效设置创建 provider（环境变量 > 用户级 settings.json > local） */
export function createImageProvider(srcDirAbs: string, projectRoot?: string): ImageProvider {
  return createImageProviderFor(loadMediaSettings(), loadMediaSecrets(), srcDirAbs, projectRoot)
}
