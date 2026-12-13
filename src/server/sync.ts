import { watch, type FSWatcher } from 'chokidar'
import type { FastifyReply } from 'fastify'

export type SyncEvent = 'file-changed' | 'config-changed' | 'verify-changed'

interface Client {
  reply: FastifyReply
}

/**
 * 文件双向同步：chokidar 监听文档目录与 studio.config.json，
 * 通过 SSE 推送给所有后台 UI 客户端。
 */
export class SyncWatcher {
  private watcher: FSWatcher | null = null
  private clients = new Set<Client>()
  private debounceTimer: NodeJS.Timeout | null = null
  private pendingEvents = new Set<string>()
  private onFileEvent?: (filePath: string, event: string) => void

  start(
    srcDirAbs: string,
    vitepressDir: string,
    extraFiles: string[],
    onFileEvent?: (filePath: string, event: string) => void
  ): void {
    this.onFileEvent = onFileEvent
    this.watcher = watch([...extraFiles, srcDirAbs], {
      ignoreInitial: true,
      // 忽略依赖、版本库和构建缓存，避免构建/预览时产生无意义的 SSE 刷新
      ignored: [
        /[\\/]node_modules[\\/]/,
        /[\\/]\.git[\\/]/,
        /[\\/]\.vitepress[\\/](?:cache|dist|\.temp)(?:[\\/]|$)/,
        /[\\/]\.studio[\\/]/,
        // 迁移预览的求值快照临时文件（config 同目录，创建/删除不应触发文章列表与栏目缓存刷新）
        /[\\/]\.studio-snap-[^\\/]*\.mjs$/
      ],
      awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 }
    })

    this.watcher.on('all', (event, filePath) => {
      // 即时通知缓存做增量更新（不等 500ms 的 SSE 广播防抖）
      this.onFileEvent?.(filePath, event)
      if (filePath.includes('studio.config.json')) {
        this.pendingEvents.add('config-changed')
      } else {
        this.pendingEvents.add('file-changed')
      }
      this.scheduleFlush()
    })
    void this.watcher
    // vitepressDir 仅用于确认监听上下文，避免未使用参数告警
    void vitepressDir
  }

  addClient(reply: FastifyReply): void {
    const client: Client = { reply }
    this.clients.add(client)
    reply.raw.on('close', () => {
      this.clients.delete(client)
    })
  }

  private scheduleFlush(): void {
    if (this.debounceTimer) return
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      const events = [...this.pendingEvents]
      this.pendingEvents.clear()
      for (const type of events) this.broadcast(type as SyncEvent)
    }, 500)
  }

  broadcast(type: SyncEvent, extra?: Record<string, unknown>): void {
    const payload = `data: ${JSON.stringify({ type, ts: Date.now(), ...extra })}\n\n`
    for (const client of this.clients) {
      try {
        client.reply.raw.write(payload)
      } catch {
        this.clients.delete(client)
      }
    }
  }

  async stop(): Promise<void> {
    if (this.watcher) {
      await this.watcher.close()
      this.watcher = null
    }
  }
}
