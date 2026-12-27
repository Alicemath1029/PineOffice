import assert from 'node:assert/strict'
import { test } from 'node:test'
import { denied, id, lobbyPath, scope, setup } from './client.js'

test('办公室、目录、工位和幂等键都按归属校验，重启不能默认沿用旧权限', async (t) => {
  const { client: c, config, boot } = await setup(t, [false, true])
  await c.login()
  const lobby = await c.lobby()
  const [readonly, writable] = lobby.available
  assert.equal(readonly.accessMode, 'read')
  assert.equal(writable.accessMode, 'write')
  const a = lobby.workspaces[0].id
  const first = await c.snapshot(a)
  const request = { commandId: id(), name: '记账', roots: [readonly.id] }
  const [created, replayed] = await Promise.all([
    c.json<{ id: string }>(c.write(lobbyPath, request)),
    c.json<{ id: string }>(c.write(lobbyPath, request)),
  ])
  assert.deepEqual(created, replayed)
  const b = created.id
  await denied(c.write(lobbyPath, { ...request, name: '不同办公室' }), 409)
  await denied(c.write(lobbyPath, { ...request, commandId: id(), name: '重复目录' }), 409)
  const second = await c.snapshot(b)
  assert.equal(second.tasks.length, 0)
  assert.equal(second.roots.length, 1)
  assert.ok(second.roots[0].isPrimary)
  assert.deepEqual(
    first.employees.map((e) => [e.name, e.role, e.seatKey]),
    second.employees.map((e) => [e.name, e.role, e.seatKey]),
  )
  assert.ok(
    first.employees.every((employee) => !second.employees.some((other) => employee.id === other.id)),
  )
  const firstPath = scope(a),
    secondPath = scope(b)
  await denied(c.get(firstPath + '/roots/' + readonly.id), 404)
  await denied(c.get(secondPath + '/roots/' + first.roots[0].id), 404)
  const info = await c.json<{ base: string; dirty: boolean }>(c.get(secondPath + '/roots/' + readonly.id))
  assert.match(info.base, /^[\da-f]{40,64}$/)
  assert.deepEqual(Object.keys(info).sort(), ['base', 'dirty'])
  assert.doesNotMatch(
    JSON.stringify([lobby, first, second]),
    /rootPath|root_path|identity|relativePath|[\/]var[\/]folders/,
  )
  const add = { commandId: id(), rootId: writable.id, expectedVersion: second.workspace.version }
  await denied(c.write(secondPath + '/roots', { ...add, rootId: first.roots[0].id }), 409)
  await c.json(c.write(secondPath + '/roots', add))
  await denied(
    c.write(firstPath + '/roots', { ...add, commandId: id(), expectedVersion: first.workspace.version }),
    409,
  )
  const mounted = await c.snapshot(b)
  assert.deepEqual(
    mounted.roots.map((r) => [r.id, r.isPrimary]),
    [
      [readonly.id, true],
      [writable.id, false],
    ],
  )
  assert.equal((await c.lobby()).available.length, 0)
  const employeeId = second.employees[0].id
  const ticket = { commandId: id(), title: '仅供记账办公室查看', employeeId }
  await denied(c.write(firstPath + '/tasks', ticket), 409)
  const result = await c.json<{ id: string }>(c.write(secondPath + '/tasks', ticket), 201)
  assert.deepEqual(await c.json(c.write(secondPath + '/tasks', ticket), 201), result)
  await denied(c.write(secondPath + '/tasks', { ...ticket, title: '另一个需求' }), 409)
  await denied(c.write(firstPath + '/tasks', { ...ticket, employeeId: first.employees[0].id }), 409)
  const supplied = {
    commandId: id(),
    rootId: readonly.id,
    expectedBase: info.base,
    employeeId,
    mode: 'write',
    confirmWrite: true,
    confirmModel: true,
    expectedVersion: 0,
  }
  await denied(c.write(secondPath + '/tasks/' + result.id + '/runs', supplied), 403)
  await denied(
    c.write(firstPath + '/tasks/' + result.id + '/runs', {
      ...supplied,
      employeeId: first.employees[0].id,
    }),
    404,
  )
  const inA = await c.sample(a)
  await denied(c.write(inA.path, { ...inA.body, employeeId }), 409)
  await denied(c.write(inA.path, { ...inA.body, rootId: writable.id }), 404)
  assert.deepEqual(await c.snapshot(a), first)
  assert.equal((await c.snapshot(b)).tasks.length, 1)
  const hire = { name: '阿冉', role: '美术', commandId: id(), expectedVersion: mounted.workspace.version }
  await c.json(c.write(secondPath + '/employees', hire))
  await denied(c.write(secondPath + '/employees', { ...hire, name: '圆圆', commandId: id() }), 409)
  const team = await c.snapshot(b)
  assert.equal(team.employees[3].seatKey, '04')
  assert.equal(team.employees[3].name, hire.name)
  await c.app.api.close()
  const reduced = await boot({ ...config, grants: [] })
  await reduced.login()
  const previous = await reduced.snapshot(b)
  assert.deepEqual(previous.employees, team.employees)
  assert.deepEqual(previous.tasks, team.tasks)
  assert.ok(previous.roots.every((root) => !root.available && root.accessMode === 'read'))
  await denied(reduced.get(secondPath + '/roots/' + writable.id), 403)
})

test('暂停与归档保留工单，恢复后需要明确启动。旧版本操作不可重放', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const before = await c.snapshot(w)
  const sample = await c.sample(w)
  const update = (status: string, expectedVersion: number) =>
    c.write(scope(w), { commandId: id(), status, expectedVersion }, 'PATCH')
  await c.json(update('paused', before.workspace.version))
  const paused = await c.snapshot(w)
  assert.equal(paused.workspace.status, 'paused')
  await denied(c.write(sample.path, sample.body), 409)
  await denied(update('archived', before.workspace.version), 409)
  await c.json(update('archived', paused.workspace.version))
  const archived = await c.snapshot(w)
  assert.equal(archived.workspace.status, 'archived')
  await denied(
    c.write(scope(w) + '/tasks', {
      commandId: id(),
      title: '归档期间',
      employeeId: sample.body.employeeId,
    }),
    409,
  )
  await denied(c.write(sample.path, sample.body), 409)
  await denied(update('active', archived.workspace.version), 409)
  await c.json(update('paused', archived.workspace.version))
  const resumed = await c.snapshot(w)
  assert.equal(resumed.workspace.status, 'paused')
  await denied(c.write(sample.path, sample.body), 409)
  await c.json(update('active', resumed.workspace.version))
  const after = await c.snapshot(w)
  assert.equal(after.workspace.status, 'active')
  assert.equal(after.runs.length, 0)
  assert.deepEqual(after.employees, before.employees)
  assert.deepEqual(after.tasks, before.tasks)
  assert.deepEqual(after.roots, before.roots)
})
