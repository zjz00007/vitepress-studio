import { onMounted, onUnmounted, ref } from 'vue'
import { api } from '../api'
import type { BuildStatusResponse } from '../../../shared/types'

export interface ZipDownloadResult {
  name: string
  bytes: number
  zipPath: string
}

/**
 * 构建状态轮询 + 产物 zip 下载（「构建发布」与「部署配置」共用）。
 * 两页原先各写一份 refresh / interval / zip，行为容易漂移；这里只保留
 * 一份轮询生命周期，视图只负责 toast 文案。
 */
export function useBuildArtifacts() {
  const status = ref<BuildStatusResponse | null>(null)
  const building = ref(false)
  const zipping = ref(false)
  const zipResult = ref<ZipDownloadResult | null>(null)

  let timer: ReturnType<typeof setInterval> | null = null

  function startPolling(): void {
    if (timer !== null) return
    timer = setInterval(() => { void refresh() }, 2000)
  }

  function stopPolling(): void {
    if (timer === null) return
    clearInterval(timer)
    timer = null
  }

  async function refresh(): Promise<void> {
    try {
      status.value = await api.buildStatus()
      if (status.value.running) startPolling()
      else stopPolling()
    } catch {
      // 服务暂时不可达时保留轮询，下一轮会再取（不把一次网络抖动当成构建结束）
    }
  }

  /** 启动构建；抛错交给调用方提示。成功后立刻开始轮询 */
  async function start(): Promise<void> {
    if (building.value) return
    building.value = true
    try {
      status.value = await api.buildStart()
      // 新构建会让上一次的 zip 失效，清掉下载结果避免误导
      zipResult.value = null
      startPolling()
    } finally {
      building.value = false
    }
  }

  /** 打包并下载；返回服务端副本路径等信息，抛错交给调用方提示 */
  async function downloadZip(): Promise<ZipDownloadResult> {
    if (zipping.value) throw new Error('正在打包，请稍候')
    zipping.value = true
    try {
      zipResult.value = await api.buildZip()
      return zipResult.value
    } finally {
      zipping.value = false
    }
  }

  onMounted(() => { void refresh() })
  onUnmounted(stopPolling)

  return { status, building, zipping, zipResult, refresh, start, downloadZip }
}
