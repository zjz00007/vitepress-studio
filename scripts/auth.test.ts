/**
 * 账号 / 会话 / 权限单测（SQLite :memory:，不碰真实文件）。
 *
 * 回归锁：
 * ① scrypt 哈希不可逆、错误密码失败；
 * ② 用户列表不泄露 password_hash；
 * ③ 最后一个管理员不能被删除 / 禁用 / 降级；
 * ④ 会话只存 token 哈希、过期即失效、登出即删除；
 * ⑤ 登录限流窗口；
 * ⑥ 路由权限矩阵：editor 不能写站点配置，但可以发布 / 构建。
 *
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  canAccess,
  canSeeMenu,
  isAdminOnly,
  isValidUsername,
  validatePassword
} from '../src/shared/auth.js'
import { openDatabase } from '../src/server/db.js'
import {
  AuthError,
  AuthStore,
  hashPassword,
  verifyPassword
} from '../src/server/authStore.js'

let passed = 0

async function ok(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn()
    passed++
    console.log(`  ok ${name}`)
  } catch (e) {
    console.error(`  FAIL ${name}`)
    throw e
  }
}

function freshStore(): { db: ReturnType<typeof openDatabase>; store: AuthStore } {
  const db = openDatabase(':memory:')
  return { db, store: new AuthStore(db) }
}

async function main(): Promise<void> {
  console.log('auth:')

  await ok('scrypt 哈希与校验', async () => {
    const hash = await hashPassword('correct horse battery staple')
    assert.notEqual(hash, 'correct horse battery staple')
    assert.match(hash, /^scrypt\$32768\$8\$1\$/)
    assert.equal(await verifyPassword('correct horse battery staple', hash), true)
    assert.equal(await verifyPassword('wrong password', hash), false)
    assert.equal(await verifyPassword('anything', 'not-a-valid-hash'), false)
  })

  await ok('用户名 / 密码规则', () => {
    assert.equal(isValidUsername('admin'), true)
    assert.equal(isValidUsername('a.b_c-d'), true)
    assert.equal(isValidUsername('ab'), false)
    assert.equal(isValidUsername('中文名'), false)
    assert.equal(validatePassword('short'), '密码至少需要 6 位')
    assert.equal(validatePassword('abc123'), null)
    assert.equal(validatePassword('adminadmin', 'adminadmin'), '密码不能与用户名相同')
    assert.equal(validatePassword('longenough1', 'admin'), null)
  })

  await ok('创建用户 / 列表不泄露哈希 / 大小写唯一', async () => {
    const { db, store } = freshStore()
    try {
      const admin = await store.createUser({
        username: 'admin',
        displayName: '管理员',
        password: 'admin-password-1',
        role: 'admin'
      })
      assert.equal(admin.username, 'admin')
      assert.equal(admin.role, 'admin')
      assert.equal(admin.disabled, false)
      assert.equal('passwordHash' in admin, false)

      const list = store.listUsers()
      assert.equal(list.length, 1)
      assert.equal('passwordHash' in list[0], false)

      await assert.rejects(
        () =>
          store.createUser({
            username: 'Admin',
            password: 'another-password-1',
            role: 'editor'
          }),
        (e: unknown) => e instanceof AuthError && e.status === 409
      )

      await assert.rejects(
        () => store.createUser({ username: 'bad name', password: 'another-password-1', role: 'editor' }),
        /用户名需为/
      )
    } finally {
      db.close()
    }
  })

  await ok('认证：正确 / 错误 / 禁用', async () => {
    const { db, store } = freshStore()
    try {
      const admin = await store.createUser({
        username: 'admin',
        password: 'admin-password-1',
        role: 'admin'
      })
      const editor = await store.createUser({
        username: 'editor',
        password: 'editor-password-1',
        role: 'editor'
      })

      assert.equal((await store.authenticate('admin', 'admin-password-1'))?.id, admin.id)
      assert.equal(await store.authenticate('admin', 'wrong'), null)
      assert.equal(await store.authenticate('nobody', 'whatever'), null)

      store.updateUser(editor.id, { disabled: true })
      assert.equal(await store.authenticate('editor', 'editor-password-1'), null)
    } finally {
      db.close()
    }
  })

  await ok('会话：创建 / 查询 / 登出 / 过期', async () => {
    const { db, store } = freshStore()
    try {
      const user = await store.createUser({
        username: 'admin',
        password: 'admin-password-1',
        role: 'admin'
      })
      const session = store.createSession(user.id, '127.0.0.1', 'test-agent')
      assert.ok(session.token.length > 20)

      const found = store.getSession(session.token)
      assert.equal(found?.user.id, user.id)

      // DB 里只存 sha256，不存原文
      const row = db.prepare('SELECT token_hash FROM sessions').get() as { token_hash: string }
      assert.notEqual(row.token_hash, session.token)
      assert.match(row.token_hash, /^[a-f0-9]{64}$/)

      store.deleteSession(session.token)
      assert.equal(store.getSession(session.token), null)

      const second = store.createSession(user.id)
      db.prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString())
      assert.equal(store.getSession(second.token), null)
    } finally {
      db.close()
    }
  })

  await ok('最后一个管理员不可删除 / 禁用 / 降级', async () => {
    const { db, store } = freshStore()
    try {
      const a = await store.createUser({
        username: 'admin-a',
        password: 'admin-password-1',
        role: 'admin'
      })
      assert.throws(() => store.deleteUser(a.id), /最后一个管理员/)
      assert.throws(() => store.updateUser(a.id, { disabled: true }), /最后一个管理员/)
      assert.throws(() => store.updateUser(a.id, { role: 'editor' }), /最后一个管理员/)

      const b = await store.createUser({
        username: 'admin-b',
        password: 'admin-password-2',
        role: 'admin'
      })
      store.deleteUser(a.id)
      assert.equal(store.listUsers().length, 1)
      assert.throws(() => store.updateUser(b.id, { role: 'editor' }), /最后一个管理员/)
    } finally {
      db.close()
    }
  })

  await ok('重置密码会踢掉该用户会话', async () => {
    const { db, store } = freshStore()
    try {
      const user = await store.createUser({
        username: 'editor',
        password: 'editor-password-1',
        role: 'editor'
      })
      await store.createUser({
        username: 'admin',
        password: 'admin-password-1',
        role: 'admin'
      })
      const session = store.createSession(user.id)
      assert.ok(store.getSession(session.token))

      await store.setPassword(user.id, 'new-editor-password-1')
      assert.equal(store.getSession(session.token), null)
      assert.equal(
        (await store.authenticate('editor', 'new-editor-password-1'))?.id,
        user.id
      )
    } finally {
      db.close()
    }
  })

  await ok('登录限流窗口', () => {
    const { db, store } = freshStore()
    try {
      const key = '127.0.0.1|admin'
      const base = 1_000_000
      for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
        assert.equal(store.isLoginRateLimited(key, base), false)
        store.recordLoginFailure(key, base)
      }
      assert.equal(store.isLoginRateLimited(key, base), true)
      assert.equal(store.isLoginRateLimited(key, base + LOGIN_WINDOW_MS + 1), false)
      store.clearLoginFailures(key)
      assert.equal(store.isLoginRateLimited(key, base), false)
    } finally {
      db.close()
    }
  })

  await ok('路由权限矩阵', () => {
    // config preview/apply 对 editor 开放，但路由内只允许 columns 变化（见 server/index.ts）
    assert.equal(isAdminOnly('POST', '/api/config/apply'), false)
    assert.equal(isAdminOnly('POST', '/api/config/preview'), false)
    assert.equal(isAdminOnly('GET', '/api/config'), false)
    assert.equal(isAdminOnly('POST', '/api/files/write'), false)
    assert.equal(isAdminOnly('POST', '/api/build/start'), false)
    assert.equal(isAdminOnly('POST', '/api/publish/apply'), false)
    assert.equal(isAdminOnly('POST', '/api/upload'), false)
    assert.equal(isAdminOnly('GET', '/api/media/settings'), true)
    assert.equal(isAdminOnly('POST', '/api/media/secrets'), true)
    assert.equal(isAdminOnly('POST', '/api/media/test'), true)
    assert.equal(isAdminOnly('GET', '/api/backup/list'), true)
    assert.equal(isAdminOnly('POST', '/api/deploy/apply'), true)
    assert.equal(isAdminOnly('POST', '/api/theme/cleanup'), true)
    assert.equal(isAdminOnly('POST', '/api/users'), true)
    assert.equal(isAdminOnly('GET', '/api/setup/env'), true)

    assert.equal(canAccess('editor', 'POST', '/api/config/apply'), true)
    assert.equal(canAccess('editor', 'POST', '/api/publish/apply'), true)
    assert.equal(canAccess('admin', 'POST', '/api/config/apply'), true)

    assert.equal(canSeeMenu('editor', 'users'), false)
    assert.equal(canSeeMenu('editor', 'audit'), false)
    assert.equal(canSeeMenu('editor', 'content'), true)
    assert.equal(canSeeMenu('admin', 'users'), true)
    assert.equal(canSeeMenu('admin', 'audit'), true)
  })

  await ok('审计写入 / 查询', () => {
    const { db, store } = freshStore()
    try {
      store.audit.write({
        action: 'login.success',
        username: 'admin',
        userId: 'u_1',
        ip: '127.0.0.1',
        method: 'POST',
        path: '/api/auth/login',
        status: 200
      })
      const list = store.audit.list(10)
      assert.equal(list.length, 1)
      assert.equal(list[0].action, 'login.success')
      assert.equal(list[0].username, 'admin')
      assert.equal(list[0].status, 200)
    } finally {
      db.close()
    }
  })

  await ok('数据库版本号 = 1', () => {
    const { db } = freshStore()
    try {
      const version = Number(db.pragma('user_version', { simple: true }))
      assert.equal(version, 1)
    } finally {
      db.close()
    }
  })

  console.log(`\n${passed} passed`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
