import fs from 'node:fs'
import path from 'node:path'

/**
 * 单实例锁：同一个 data 目录只允许一个 Studio 进程。
 *
 * 为什么需要：内容仍是文件系统，两个进程同时写会互相覆盖；
 * 备份目录、会话库、chokidar 也都按单实例设计。水平扩容不在 A 档范围内。
 */

export interface InstanceLock {
  path: string
  release: () => void
}

/** data 目录解析：CLI > 环境变量 > <root>/.vitepress/.studio */
export function resolveDataDir(root: string, dataDir?: string): string {
  const raw = dataDir || process.env.VP_STUDIO_DATA_DIR || path.join(root, '.vitepress', '.studio')
  return path.resolve(raw)
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM 表示进程存在但当前用户无权限发信号
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function acquireInstanceLock(dataDir: string): InstanceLock {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const lockPath = path.join(dataDir, 'studio.lock')
  const payload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })

  try {
    fs.writeFileSync(lockPath, payload, { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e

    let existing: { pid?: number } = {}
    try {
      existing = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as { pid?: number }
    } catch {
      /* 内容损坏按陈旧锁处理 */
    }

    if (existing.pid && isPidAlive(existing.pid)) {
      throw new Error(
        `另一个 VitePress Studio 正在使用该数据目录（pid ${existing.pid}）。` +
          `如确认已退出，删除 ${lockPath} 后重试。`
      )
    }
    fs.writeFileSync(lockPath, payload, { mode: 0o600 })
  }

  let released = false
  return {
    path: lockPath,
    release() {
      if (released) return
      released = true
      try {
        const current = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as { pid?: number }
        if (current.pid === process.pid) fs.unlinkSync(lockPath)
      } catch {
        /* 锁已被删除 / 内容损坏，忽略 */
      }
    }
  }
}
