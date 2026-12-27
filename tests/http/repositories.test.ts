import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup, scope, id } from './client.js'

test('本机选择器限范围授权，切换主仓库、降权和移除均检查版本，重试不重复打开', async (t) => {
  const { client, boot, config } = await setup(t, [false, true])
  await client.app.api.close()
  let path: string | null = config.grants[0].path
  const calls: boolean[] = []
  const c = await boot({
    ...config,
    grants: [],
    picker: async (write) => {
      calls.push(write)
      return path
    },
  })
  await c.login()
  const w = await c.create('导入'),
    base = scope(w)
  const snapshot = () => c.snapshot(w)
  const pick = { mode: 'register', write: true, expectedVersion: 0, commandId: id() }
  const picker = base + '/roots/pick'
  assert.equal((await c.write(picker, { ...pick, path })).status, 400)
  assert.deepEqual(calls, [])
  const result = await c.json<{ id: string }>(c.write(picker, pick))
  assert.deepEqual(result, await c.json(c.write(picker, pick)))
  assert.deepEqual(calls, [true])
  const first = (await snapshot()).roots[0]
  assert.equal(first.id, result.id)
  assert.equal(first.accessMode, 'write')
  assert.equal(first.isPrimary, true)
  assert.ok(!JSON.stringify(await snapshot()).includes(config.data))
  assert.ok(!JSON.stringify(await snapshot()).includes(path))
  path = config.grants[1].path
  const again = { ...pick, expectedVersion: 1, commandId: id() }
  assert.equal((await c.write(picker, { ...again, rootId: result.id })).status, 409)
  const second = await c.json<{ id: string }>(c.write(picker, again))
  const change = (rootId: string, action: string, expectedVersion: number) =>
    c.write(base + '/roots/manage', { commandId: id(), rootId, action, expectedVersion })
  assert.equal((await change(second.id, 'primary', 1)).status, 409)
  await c.json(change(second.id, 'primary', 2))
  await c.json(change(first.id, 'read', 3))
  assert.equal((await snapshot()).roots.find((d) => d.id === first.id)?.accessMode, 'read')
  assert.throws(() => c.app.offices.root(w, first.id, true))
  await c.app.offices.withRoots(w, [second.id], async () => {
    assert.equal((await change(second.id, 'detach', 4)).status, 409)
    assert.equal(
      (await c.write(base, { status: 'archived', expectedVersion: 4, commandId: id() }, 'PATCH')).status,
      409,
    )
  })
  await c.json(change(second.id, 'detach', 4))
  const after = await snapshot()
  assert.equal(after.roots.length, 1)
  assert.equal(after.roots[0].isPrimary, true)
  assert.equal(after.detached?.[0].id, second.id)
  assert.equal((await c.get(base + '/roots/' + second.id)).status, 403)
  await c.json(change(second.id, 'restore', 5))
  assert.equal((await snapshot()).roots.find((d) => d.id === second.id)?.accessMode, 'read')
  await c.json(c.write(base + '/rename', { commandId: id(), name: '更新', expectedVersion: 6 }))
  assert.equal((await snapshot()).workspace.name, '更新')
  path = null
  assert.deepEqual(await c.json(c.write(picker, { ...pick, expectedVersion: 7, commandId: id() })), {
    id: '',
  })
})

test('新建项目使用预授权仓库，已登记目录不能换到另一个项目', async (t) => {
  const { client, boot, config } = await setup(t, [false])
  await client.app.api.close()
  const c = await boot({ ...config, grants: [], picker: async () => config.grants[0].path })
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const path = scope(w) + '/roots/pick'
  const req = { mode: 'prepare', expectedVersion: 0, commandId: id(), write: false }
  const grant = await c.json<{ id: string }>(c.write(path, req))
  assert.equal((await c.lobby()).available[0].id, grant.id)
  const newId = await c.create('准备中', [grant.id])
  assert.equal((await c.snapshot(newId)).roots[0].accessMode, 'read')
  assert.equal((await c.write(path, { ...req, commandId: id() })).status, 409)
})
