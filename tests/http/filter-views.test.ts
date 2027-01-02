import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Client, denied, id, scope, sessionPath, setup } from './client.js'

// Control tests exercise only public HTTP endpoints, with independent cookies
// for each device. No candidate parser, fixtures or direct database writes.
const empty = { q: '', employeeId: '', status: '', from: '', to: '' }
type View = { id: string; name: string; filters: typeof empty; version: number }
const path = (w: string) => scope(w) + '/filter-views'
const create = (name: string, filters = empty) => ({ commandId: id(), op: 'create', name, filters })
const rename = (v: View, name: string) => ({
  commandId: id(),
  op: 'rename',
  id: v.id,
  version: v.version,
  name,
})
const remove = (v: View) => ({ commandId: id(), op: 'delete', id: v.id, version: v.version })
const list = (c: Client, w: string) => c.json<{ items: View[]; canWrite: boolean }>(c.get(path(w)))
async function submit(c: Client, w: string, command: unknown) {
  const result = await c.json<{ id: string }>(c.write(path(w), command))
  assert.match(result.id, /^[A-Za-z0-9_-]{1,90}$/)
  assert.deepEqual(result, { id: result.id })
  return result.id
}

async function enter(c: Client, key: string) {
  const device = new Client(c.app, c.origin)
  const login = await device.write(sessionPath, { ticket: key })
  device.csrf = (await device.json<{ csrf: string }>(Promise.resolve(login))).csrf
  device.cookie = login.headers.get('set-cookie')!.split(';')[0]
  return device
}
async function office(t: TestContext) {
  const { client: owner, boot } = await setup(t)
  await owner.login()
  const w = (await owner.lobby()).workspaces[0].id
  const issue = (role: 'viewer' | 'editor') =>
    owner.json<{ id: string; key: string }>(
      owner.write(scope(w) + '/accounts', { commandId: id(), name: '同名成员', days: 1, role }),
    )
  return { owner, w, issue, boot }
}

test('我的筛选视图 · 同账号双会话同步，重复命令只落一次，并发更名只有一个版本生效', async (t) => {
  const { owner, w, issue } = await office(t)
  const { key } = await issue('editor')
  const a = await enter(owner, key),
    b = await enter(owner, key)
  assert.notEqual(a.cookie, b.cookie)
  const filters = {
    q: '松林 %_ 25',
    employeeId: (await a.snapshot(w)).employees[0].id,
    status: 'in_review',
    from: '2024-02-29',
    to: '2024-02-29',
  }
  const command = create('  我的待验收  ', filters)
  const [first, again] = await Promise.all([submit(a, w, command), submit(b, w, command)])
  assert.equal(first, again)
  const {
    items: [v],
  } = await list(a, w)
  assert.ok(Number.isSafeInteger(v.version) && v.version >= 0)
  assert.deepEqual(await list(b, w), {
    canWrite: true,
    items: [{ id: first, name: '我的待验收', filters, version: v.version }],
  })
  await denied(b.write(path(w), { ...command, name: '别名' }), 409)
  const left = rename(v, '甲设备'),
    right = rename(v, '乙设备')
  const results = await Promise.all([a.write(path(w), left), b.write(path(w), right)])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const winner = results[0].status === 200 ? left : right
  assert.deepEqual(await results.find((r) => r.status === 200)!.json(), { id: first })
  await denied(Promise.resolve(results.find((r) => r.status === 409)!), 409)
  assert.equal(await submit(a, w, winner), first)
  await denied(b.write(path(w), remove(v)), 409)
  const next = { ...v, version: v.version + 1, name: winner.name }
  for (const c of [a, b]) assert.deepEqual(await list(c, w), { canWrite: true, items: [next] })
  const drop = remove(next)
  assert.equal(await submit(b, w, drop), first)
  assert.equal(await submit(a, w, drop), first)
  assert.equal(await submit(b, w, command), first)
  assert.deepEqual(await list(a, w), { canWrite: true, items: [] })
})

test('我的筛选视图 · 同名账号、工作室与命令回执隔离，访客只读，快照及错误无私有内容', async (t) => {
  const { owner, w, issue } = await office(t)
  const other = await owner.create('另一工作室')
  const editor = await enter(owner, (await issue('editor')).key)
  const colleague = await enter(owner, (await issue('editor')).key)
  const viewer = await enter(owner, (await issue('viewer')).key)
  const anonymous = new Client(owner.app, owner.origin)
  await denied(anonymous.get(path(w)), 401)
  await denied(anonymous.write(path(w), create('匿名')), 401)
  const command = create('私人待办视图', { ...empty, q: '私有关键字793' })
  const saved = await submit(owner, w, command)
  const original = await list(owner, w)
  assert.equal(original.items[0].id, saved)
  assert.deepEqual(await list(owner, other), { items: [], canWrite: true })
  assert.deepEqual(await list(editor, w), { items: [], canWrite: true })
  assert.deepEqual(await list(viewer, w), { items: [], canWrite: false })
  const secrets = [saved, command.name, command.filters.q]
  const assertPrivate = (body: string) => {
    for (const secret of secrets) assert.ok(!body.includes(secret), '个人筛选内容泄露')
  }
  const reject = async (p: Promise<Response>, status: number | number[]) => {
    const response = await p
    const body = await response.clone().text()
    await denied(Promise.resolve(response), status)
    assertPrivate(body)
  }
  for (const c of [editor, viewer]) {
    assertPrivate(JSON.stringify(await c.snapshot(w)))
    await reject(c.get(path(other)), 403)
    await reject(c.write(path(other), create('其他工作室')), 403)
  }
  await reject(editor.write(path(w), command), 409)
  await reject(owner.write(path(other), command), 409)
  await reject(viewer.write(path(w), command), 403)
  await reject(editor.write(path(w), create('无令牌'), 'POST', { 'x-pine-csrf': '' }), 403)
  for (const update of [rename(original.items[0], '试图更名'), remove(original.items[0])]) {
    await reject(editor.write(path(w), update), [404, 409])
    await reject(owner.write(path(other), update), [404, 409])
    await reject(viewer.write(path(w), update), 403)
  }
  const sharedName = create(command.name)
  const peer = await submit(editor, w, sharedName)
  assert.notEqual(peer, saved)
  secrets.push(peer)
  assertPrivate(JSON.stringify(await colleague.snapshot(w)))
  assert.deepEqual(await list(colleague, w), { items: [], canWrite: true })
  await reject(colleague.write(path(w), sharedName), 409)
  await reject(colleague.write(path(w), remove((await list(editor, w)).items[0])), [404, 409])
  assert.notEqual(await submit(colleague, w, create(command.name)), peer)
  assert.notEqual(await submit(owner, other, create(command.name)), saved)
  assert.deepEqual(await list(owner, w), original)
  assert.deepEqual(await list(viewer, w), { items: [], canWrite: false })
  assert.deepEqual(
    (await list(editor, w)).items.map((v) => v.id),
    [peer],
  )
})

test('我的筛选视图 · 重启保留视图和幂等回执，撤销同时关闭两台设备的读写权限', async (t) => {
  const { owner, w, issue, boot } = await office(t)
  const account = await issue('editor')
  const editor = await enter(owner, account.key)
  const request = create('恢复测试', { ...empty, status: 'active' })
  const view = await submit(editor, w, request)
  const before = await list(editor, w)
  await owner.app.api.close()
  const fresh = await boot()
  await fresh.login()
  const a = await enter(fresh, account.key),
    b = await enter(fresh, account.key)
  assert.equal(await submit(a, w, request), view)
  assert.deepEqual(await list(b, w), before)
  assert.deepEqual(await list(fresh, w), { items: [], canWrite: true })
  await fresh.json(fresh.write(scope(w) + '/accounts/' + account.id + '/disable', { commandId: id() }))
  for (const c of [a, b]) {
    await denied(c.get(path(w)), 401)
    await denied(c.write(path(w), request), 401)
    await denied(c.write(path(w), remove(before.items[0])), 401)
  }
  await denied(new Client(fresh.app, fresh.origin).write(sessionPath, { ticket: account.key }), 401)
})

test('我的筛选视图 · 严格限定字段、日期和长度，重名拒绝，两个并发请求争取最后一个名额', async (t) => {
  const { owner, w, issue } = await office(t)
  const valid = create('待定')
  for (const body of [
    { ...valid, accountId: 'owner' },
    { ...valid, workspaceId: w },
    { ...valid, version: 0 },
    { ...valid, op: 'update' },
    create('   '),
    create('不可见\0字符'),
    create('名'.repeat(41)),
    ...[
      { q: '词'.repeat(201) },
      { employeeId: 'bad id' },
      { status: 'done' },
      { from: '2025-02-29' },
      { to: '2025-13-12' },
      { from: '2025-03-04', to: '2025-03-03' },
      { q: undefined },
      { status: 1 },
      { before: '1' },
    ].map((fields) => ({ ...valid, filters: { ...empty, ...fields } })),
  ])
    await denied(owner.write(path(w), body), 400)
  assert.deepEqual(await list(owner, w), { canWrite: true, items: [] })
  const name = '名'.repeat(40)
  await submit(owner, w, create(name, { ...empty, q: '词'.repeat(200) }))
  await submit(owner, w, valid)
  await denied(owner.write(path(w), create('  待定 ')), 409)
  const first = (await list(owner, w)).items.find((v) => v.name === name)!
  await denied(owner.write(path(w), rename(first, ' 待定')), 409)
  await denied(owner.write(path(w), { ...rename(first, '改名'), filters: empty }), 400)
  await denied(owner.write(path(w), { ...remove(first), version: undefined }), 400)
  for (let i = 2; i < 19; i++) await submit(owner, w, create('视图' + i))
  const race = await Promise.all(['末位甲', '末位乙'].map((x) => owner.write(path(w), create(x))))
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409])
  await Promise.all(race.map((r) => r.text()))
  assert.equal((await list(owner, w)).items.length, 20)
  await denied(owner.write(path(w), create('超出限额')), 409)
  await submit(await enter(owner, (await issue('editor')).key), w, create('个人首条'))
  await submit(owner, w, remove(first))
  await submit(owner, w, create('补位'))
  assert.equal((await list(owner, w)).items.length, 20)
})

test('我的筛选视图 · 归档后保留可读记录，所有者与协作者均不能发起变更', async (t) => {
  const { owner, w, issue } = await office(t)
  const editor = await enter(owner, (await issue('editor')).key)
  for (const c of [owner, editor]) await submit(c, w, create('保留内容'))
  for (const status of ['paused', 'archived']) {
    const expectedVersion = (await owner.snapshot(w)).workspace.version
    await owner.json(owner.write(scope(w), { commandId: id(), expectedVersion, status }, 'PATCH'))
  }
  for (const c of [owner, editor]) {
    const { items, canWrite } = await list(c, w)
    assert.equal(canWrite, false)
    assert.equal(items.length, 1)
    for (const body of [create('归档后'), rename(items[0], '不可改名'), remove(items[0])])
      await denied(c.write(path(w), body), [403, 409])
    assert.deepEqual(await list(c, w), { items, canWrite: false })
  }
})
