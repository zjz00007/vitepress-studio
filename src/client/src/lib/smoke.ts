import { h, type VNode } from 'vue'
import type { SmokeResult } from '../../../shared/types'

export interface SmokeReport {
  /** 并进「保存成功」toast 的后缀（正常时才有内容） */
  note: string
  /** 需要弹窗时的选项；null = 不用弹 */
  alert: { title: string; content: () => VNode; positiveText: string } | null
}

const LOG_STYLE =
  'margin:8px 0 0;max-height:340px;overflow:auto;white-space:pre-wrap;' +
  'font-size:12px;line-height:1.6;font-family:var(--font-mono, monospace)'

const secs = (ms: number): string => (ms / 1000).toFixed(1)

const REMEDY = '配置已写入磁盘；如需撤销本次改动，去「备份回滚」恢复。'

/**
 * 冒烟构建结果 → 保存反馈。
 *
 * 写盘本身已经成功，构建失败不能伪装成「保存失败」（用户会去重试一个已经写进去的保存）；
 * 但也不能只弹个成功就完事 —— 那样用户以为配置没问题，直到下次手动构建才发现。
 * 所以：通过 / 跳过并进成功 toast；失败 / 超时另开弹窗，把日志尾部直接摊开。
 */
export function reportSmoke(smoke?: SmokeResult): SmokeReport {
  if (!smoke) return { note: '', alert: null }

  const title = (t: string): SmokeReport['alert'] => ({
    title: t,
    content: () => h('pre', { style: LOG_STYLE }, smoke.state === 'failed' ? smoke.logTail.join('\n') || '（构建没有输出）' : REMEDY),
    positiveText: '知道了'
  })

  switch (smoke.state) {
    case 'passed':
      return { note: `，冒烟构建通过（${secs(smoke.durationMs)}s）`, alert: null }
    case 'skipped':
      return { note: `，未冒烟：${smoke.reason ?? '已有构建在进行'}`, alert: null }
    case 'timeout':
      return {
        note: '',
        alert: title(
          `配置已保存，但冒烟构建超过 ${secs(smoke.durationMs)}s 仍未结束（上限 4 分钟）`
        )
      }
    case 'failed':
      return {
        note: '',
        alert: title(`配置已保存，但冒烟构建失败（${secs(smoke.durationMs)}s，退出码 ${smoke.exitCode ?? '未知'}）`)
      }
  }
}
