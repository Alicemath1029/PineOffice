import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyRestore } from '../../apps/server/store/maintenance.js'
import { checkout } from '../../apps/server/checkout/index.js'
import { restoreConfirmation, type MaintenanceState } from '../../packages/shared/maintenance.js'
import { id, scope, setup, denied } from './client.js'

async function office(t: TestContext) {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const path = scope(w) + '/maintenance'
  const state = () => c.json<MaintenanceState>(c.get(path))
  const body = (action: string, extra: object = {}) => ({
    commandId: id(),
    confirm: true,
    action,
    ...extra,
  })
  const send = (input: object) => c.json<{ message: string }>(c.write(path, input))
  const db = c.app.offices.store,
    data = db.data
  return { c, boot, w, path, state, body, send, db, data }
}

test(
  '本机全量备份与启动恢复 · 交付证据、全部办公室、回滚、停用旧凭据与授权计划',
  { timeout: 90000 },
  async (t) => {
    const { c, boot, w, path, state, body, send, db, data } = await office(t)
    const other = await c.create('另一个办公室')
    const root = join(data, 'storefront')
    const original = await readFile(join(root, 'style.css'))
    const sample = await c.sample(w)
    await c.json(c.write(sample.path, sample.body), 202)
    await denied(c.write(path, body('create')), 409)
    const review = await c.until(w, (s) => s.tasks[0].status === 'in_review')
    const candidate = review.tasks[0]
    await c.json(
      c.write(scope(w) + '/tasks/' + candidate.id + '/decision', {
        commandId: id(),
        decision: 'accept',
        revisionId: candidate.currentRevisionId,
        expectedVersion: candidate.version,
      }),
    )
    const account = id(),
      schedule = id()
    db.run(
      "INSERT INTO accounts(id,workspace_id,name,role,digest,expires_at) VALUES(?,?,?,'viewer',?,?)",
      account,
      w,
      '旧访客',
      id(),
      Date.now() + 60000,
    )
    db.run(
      'INSERT INTO schedules(id,workspace_id,job,next_at) VALUES(?,?,?,?)',
      schedule,
      w,
      '{}',
      Date.now() + 86400000,
    )
    const save = body('create')
    const response = await send(save)
    assert.deepEqual(await send(save), response)
    const first = await state()
    assert.equal(first.backups.length, 1)
    assert.equal(first.backups[0].offices, 2)
    assert.equal(first.backups[0].files, review.artifacts.length)
    const key = first.backups[0].id
    assert.match((await send(body('verify', { id: key }))).message, /内容完整/)
    const selected = review.artifacts.find((a) => a.kind === 'patch')!
    const row = db.need<{ relativePath: string }>(
      'SELECT relative_path FROM artifacts WHERE id=?',
      selected.id,
    )
    const file = join(data, 'maintenance', 'backups', key, row.relativePath)
    const bytes = await readFile(file)
    await writeFile(file, 'tampered')
    await denied(c.write(path, body('verify', { id: key })), 409)
    await writeFile(file, bytes)
    const newer = await c.create('快照后创建')
    const request = { id: key, token: first.token, phrase: restoreConfirmation }
    await denied(c.write(path, body('restore', request)), 409)
    const before = await state()
    await send(body('restore', { ...request, token: before.token }))
    assert.equal((await state()).pending, key)
    await assert.rejects(applyRestore(data), /已有服务/)
    await c.app.api.close()
    await unlink(join(data, row.relativePath))
    await applyRestore(data)
    const next = await boot()
    await next.login()
    const after = await next.json<MaintenanceState>(next.get(path))
    assert.equal(after.pending, null)
    assert.match(after.last, /已恢复/)
    assert.equal(after.backups[0].kind, 'rollback')
    assert.equal(after.backups[0].offices, 3)
    const restored = await next.lobby()
    assert.ok(!restored.workspaces.some((item) => item.id === newer))
    assert.ok(restored.workspaces.some((item) => item.id === other))
    const restoredDb = next.app.offices.store
    assert.ok(
      restoredDb.need<{ disabledAt: number }>('SELECT disabled_at FROM accounts WHERE id=?', account)
        .disabledAt,
    )
    assert.equal(
      restoredDb.need<{ state: string }>('SELECT state FROM schedules WHERE id=?', schedule).state,
      'cancelled',
    )
    assert.equal((await next.snapshot(w)).tasks[0].status, 'accepted')
    assert.deepEqual(
      Buffer.from(await (await next.get(scope(w) + '/artifacts/' + selected.id)).arrayBuffer()),
      bytes,
    )
    assert.deepEqual(await readFile(join(root, 'style.css')), original)
  },
)

test('维护 · 仅允许明确选择过期快照、未关联且身份匹配的副本，保留外部文件与近期备份', async (t) => {
  const { c, w, path, state, body, send, data } = await office(t)
  await denied(c.request(path), 401)
  await denied(c.write(path, { ...body('create'), confirm: false }), 400)
  await denied(c.write(path, { ...body('create'), path: '/tmp' }), 400)
  for (let n = 0; n < 4; n++) await send(body('create'))
  const id1 = id(),
    dest = join(data, 'copies', w, id1)
  await mkdir(join(data, 'copies', w), { recursive: true, mode: 0o700 })
  const root = join(data, 'storefront')
  await checkout(root, dest)
  const before = new Date(Date.now() - 2 * 86400000)
  await utimes(dest, before, before)
  await symlink(root, join(data, 'copies', w, id()))
  const view = await state()
  assert.equal(view.candidates.length, 2)
  assert.deepEqual(
    view.candidates.map((c) => c.kind),
    ['backup', 'copy'],
  )
  const request = { items: ['backup:' + view.backups[0].id], token: view.token }
  await denied(c.write(path, body('cleanup', request)), 409)
  const cleaning = body('cleanup', { items: view.candidates.map((c) => c.id), token: view.token })
  const result = await send(cleaning)
  assert.deepEqual(await send(cleaning), result)
  assert.equal((await state()).backups.length, 3)
  await assert.rejects(readFile(join(dest, '.git')), { code: 'ENOENT' })
  assert.ok((await readFile(join(root, 'index.html'))).length > 0)
  const remaining = await state()
  const pending = remaining.backups[0].id
  await send(body('restore', { id: pending, token: remaining.token, phrase: restoreConfirmation }))
  await send(body('cancel', { id: pending }))
  assert.equal((await state()).pending, null)
})

test('维护 · 切断篡改、路径劫持与恢复请求后的新增活动', async (t) => {
  const { c, boot, data, state, send, body, path } = await office(t)
  await send(body('create'))
  const view = await state()
  const key = view.backups[0].id
  const dbFile = join(data, 'maintenance', 'backups', key, 'studio.sqlite')
  const content = await readFile(dbFile)
  await unlink(dbFile)
  await symlink(join(data, 'studio.sqlite'), dbFile)
  await denied(c.write(path, body('verify', { id: key })), 409)
  await unlink(dbFile)
  await writeFile(dbFile, content)
  const plan = body('restore', { id: key, token: view.token, phrase: restoreConfirmation })
  await send(plan)
  await c.create('预约后新增')
  await c.app.api.close()
  await applyRestore(data)
  const next = await boot()
  await next.login()
  const current = await next.json<MaintenanceState>(next.get(path))
  assert.equal(current.pending, null)
  assert.match(current.last, /未恢复/)
  assert.equal(current.offices, 2)
})
