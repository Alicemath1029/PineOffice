import assert from 'node:assert/strict'
import { request } from 'node:http'
import { test } from 'node:test'
import { denied, id, lobbyPath, scope, sessionPath, setup } from './client.js'

test('127.0.0.1 仅接受本机请求与单次凭据。无凭据、跨源和过期凭据均被拒绝', async (t) => {
  const { client: c, boot } = await setup(t, [], true)
  assert.match(c.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const page = await c.request('/')
  assert.match(await page.text(), /松屿工作室/)
  assert.equal(page.headers.get('x-frame-options'), 'DENY')
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(page.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
  assert.doesNotMatch(page.headers.get('content-security-policy')!, /unsafe-eval/)
  assert.ok(!page.headers.has('access-control-allow-origin'))
  await denied(c.request(sessionPath), 401)
  await denied(c.get(lobbyPath), 401)
  await denied(c.write(lobbyPath, { name: '访客写入', commandId: id() }), 401)
  const portal = { ticket: c.app.ticket }
  await denied(c.write(sessionPath, portal, 'POST', { origin: 'https://outside.invalid' }), 403)
  await denied(c.write(sessionPath, portal, 'POST', { 'sec-fetch-site': 'cross-site' }), 403)
  await denied(c.write(sessionPath, portal, 'POST', { origin: 'null' }), 403)
  await denied(c.write(sessionPath, { ticket: id() }), 401)
  await denied(c.write(sessionPath, { ...portal, extra: 'field' }), 400)
  const badHost = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(c.origin + '/', { headers: { host: 'outside.invalid' } }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(badHost, 403)
  await c.login()
  await denied(c.write(sessionPath, portal), 401)
  const session = await c.get(sessionPath)
  assert.equal(session.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await session.json(), { csrf: c.csrf })
  await denied(c.get(lobbyPath, { cookie: c.cookie + '-invalid' }), 401)
  await denied(c.get(lobbyPath, { origin: 'https://outside.invalid' }), 403)
  await denied(c.get(lobbyPath, { 'sec-fetch-site': 'same-site' }), 403)
  const w = (await c.lobby()).workspaces[0].id
  await denied(c.request(scope(w) + '/state'), 401)
  await denied(c.request(scope(w) + '/events'), 401)
  await denied(c.get(scope(w) + '/events', { origin: 'http://localhost' }), 403)
  const write = { name: '不能新建', commandId: id() }
  await denied(c.write(lobbyPath, write, 'POST', { 'x-pine-csrf': '' }), 403)
  await denied(c.write(lobbyPath, write, 'POST', { 'x-pine-csrf': id() }), 403)
  await denied(c.write(lobbyPath, write, 'POST', { origin: 'http://127.0.0.1:1' }), 403)
  await denied(
    c.request(lobbyPath, {
      method: 'POST',
      body: JSON.stringify(write),
      headers: { cookie: c.cookie, 'x-pine-csrf': c.csrf, 'content-type': 'application/json' },
    }),
    403,
  )
  assert.equal((await c.lobby()).workspaces.length, 1)
  await c.app.api.close()
  const fresh = await boot()
  await denied(fresh.get(sessionPath, { cookie: c.cookie }), 401)
  await denied(fresh.write(sessionPath, portal), 401)
  await fresh.login()
  assert.notEqual(fresh.csrf, c.csrf)
  assert.equal((await fresh.lobby()).workspaces[0].id, w)
})

test('严格校验未知字段、请求大小、媒体类型与资源 ID，失败时数据库保持原状态', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const before = await c.snapshot(w)
  const path = scope(w) + '/tasks'
  const input = { commandId: id(), title: '本机任务', employeeId: before.employees[0].id }
  await denied(c.write(path, input, 'POST', { 'content-type': 'text/plain' }), 415)
  await denied(c.write(path, { ...input, details: 'x'.repeat(64 * 1024) }), 413)
  await denied(
    c.request(path, {
      method: 'POST',
      body: '{',
      headers: {
        origin: c.origin,
        'content-type': 'application/json',
        cookie: c.cookie,
        'x-pine-csrf': c.csrf,
      },
    }),
    400,
  )
  for (const fields of [
    { commandId: 'bad-id' },
    { title: '  ' },
    { title: 'a\u0001b' },
    { title: 'x'.repeat(141) },
    { details: 'x'.repeat(6001) },
    { employeeId: '../worker' },
    { cwd: '/tmp' },
    { method: 'run' },
  ]) {
    await denied(c.write(path, { ...input, ...fields }), 400)
  }
  const sample = await c.sample(w)
  for (const extra of [
    { mode: 'arbitrary' },
    { expectedBase: 'HEAD' },
    { expectedVersion: -1 },
    { rootId: '../repo' },
    { rootIds: [sample.body.rootId] },
    { path: '/tmp' },
    { confirmWrite: 'true' },
    { command: 'anything' },
  ]) {
    await denied(c.write(sample.path, { ...sample.body, ...extra }), 400)
  }
  await denied(c.write(sample.path, { ...sample.body, confirmWrite: false }), 409)
  await denied(c.write(sample.path, { ...sample.body, mode: 'write', confirmModel: true }), 409)
  await denied(c.write(sample.path, { ...sample.body, mode: 'read', confirmModel: false }), 409)
  await denied(c.get(scope('unknown') + '/state'), 404)
  await denied(c.get(scope(w) + '/events?after=-1'), 400)
  await denied(c.get(scope(w) + '/events?after=9007199254740993'), 400)
  await denied(c.get(scope(w) + '/artifacts/unknown'), 404)
  await denied(c.get(scope(w) + '/roots/..%2Fproject'), 400)
  assert.deepEqual(await c.snapshot(w), before)
  const saved = await c.json<{ id: string }>(
    c.write(path, input, 'POST', { 'content-type': 'application/json; charset=utf-8' }),
    201,
  )
  assert.equal((await c.snapshot(w)).tasks[0].id, saved.id)
})
test('一次性入口和本机会话到期分别生效，旧 SSE 不再收到新的工作空间事件', async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const before = await c.snapshot(w)
  const response = await c.get(scope(w) + '/events?after=' + before.cursor)
  assert.equal(response.status, 200)
  const now = Date.now()
  let offset = 13 * 60 * 60 * 1000
  t.mock.method(Date, 'now', () => now + offset)
  const db = c.app.offices.store
  db.transaction(() => db.event(w, 'session.expired', '此消息不应发往已过期窗口'))
  const stream = await response.text()
  assert.match(stream, /retry:/)
  assert.doesNotMatch(stream, /event: change|此消息/)
  await denied(c.get(sessionPath), 401)
  await denied(c.write(lobbyPath, { commandId: id(), name: '不允许的新办公室' }), 401)
  await c.app.api.close()
  const fresh = await boot()
  offset += 11 * 60 * 1000
  await denied(fresh.write(sessionPath, { ticket: fresh.app.ticket }), 401)
})

test('本机数据目录预检在建库前拒绝重叠路径，原仓库不出现空目录', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createApp } = await import('../../apps/server/http/app.js')
  const dir = await mkdtemp(join(tmpdir(), 'pine-overlap-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const data = join(dir, 'should-not-create', 'child')
  await assert.rejects(createApp({ storage: 'git', data, grants: [{ path: dir, write: true }] }), /以外/)
  assert.equal(existsSync(join(dir, 'should-not-create')), false)
})
