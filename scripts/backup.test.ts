/**
 * BackupManager 回归测试：
 * - 纯新建（只有 absent、没有任何已存在文件）也必须留下备份记录，
 *   否则回滚时本次创建的文件会残留成孤儿；
 * - /api/backup/list 只回传 id/timestamp/files，不把内部 entries 绝对路径发给前端。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BackupManager } from '../src/server/backup.js'

let passed = 0
function ok(name: string, fn: () => void): void {
  try {
    fn()
    passed++
    console.log(`  ok ${name}`)
  } catch (e) {
    console.error(`  FAIL ${name}`)
    throw e
  }
}

console.log('[backup] 备份 / 列表 / 回滚')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-backup-'))
const vpDir = path.join(root, '.vitepress')
fs.mkdirSync(vpDir, { recursive: true })
const backup = new BackupManager(vpDir, root)

const created = path.join(root, 'docs', 'brand-new.md')
let id: string | null = null

ok('纯新建：只有 absent 也生成记录（不再返回 null）', () => {
  id = backup.create([created], undefined, [created])
  assert.ok(id, 'absent-only 备份必须返回 id')
})

ok('列表只暴露 id/timestamp/files 三个字段', () => {
  const records = backup.list()
  assert.equal(records.length, 1)
  assert.deepEqual(Object.keys(records[0]).sort(), ['files', 'id', 'timestamp'])
  assert.deepEqual(records[0].files, [])
})

ok('回滚纯新建：删除本次创建的文件', () => {
  fs.mkdirSync(path.dirname(created), { recursive: true })
  fs.writeFileSync(created, '# created after backup', 'utf-8')
  assert.equal(fs.existsSync(created), true)
  const restored = backup.restore(id!)
  assert.equal(restored.ok, true)
  assert.equal(fs.existsSync(created), false)
})

ok('回滚前会自动备份当前状态（可撤销）', () => {
  assert.ok(backup.list().length >= 2)
})

fs.rmSync(root, { recursive: true, force: true })

if (passed < 4) {
  console.log(`\n${4 - passed} 项失败`)
  process.exit(1)
}
console.log(`[backup] ${passed} 项通过`)
