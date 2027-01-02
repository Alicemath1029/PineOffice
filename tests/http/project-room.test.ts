import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canArrange, defaultRoom, roomTheme, themedRoom } from '../../packages/shared/room.js'
import { denied, id, lobbyPath, scope, setup } from './client.js'

test('项目风格只初始化新房间，旧项目与装修独立，重启后保留房间次序', async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const old = await c.create('旧项目')
  assert.deepEqual((await c.snapshot(old)).room, defaultRoom())
  const create = { name: '书房', roots: [], commandId: id(), theme: 'study' }
  await denied(c.write(lobbyPath, { ...create, theme: 'unknown' }), 400)
  const created = await c.json<{ id: string }>(c.write(lobbyPath, create))
  assert.deepEqual(await c.json(c.write(lobbyPath, create)), created)
  const room = themedRoom('study')
  assert.deepEqual((await c.snapshot(created.id)).room, room)
  const path = scope(created.id) + '/room'
  await c.json(c.write(path, { commandId: id(), room: { ...room, theme: 'pine', weather: 'rain' } }))
  await denied(c.write(path, { commandId: id(), room }), 409)
  const rooms = (await c.lobby()).workspaces
  assert.deepEqual(
    rooms.slice(-2).map((o) => [o.name, o.theme]),
    [
      ['旧项目', 'lake'],
      ['书房', 'pine'],
    ],
  )
  await c.app.api.close()
  const d = await boot()
  await d.login()
  assert.deepEqual((await d.lobby()).workspaces, rooms)
  assert.deepEqual((await d.snapshot(created.id)).room, {
    ...room,
    version: 1,
    theme: 'pine',
    weather: 'rain',
  })
  assert.deepEqual((await d.snapshot(old)).room, defaultRoom())
})

test('旧项目扩区后即使只剩五人，只要第七号工位仍有人，主区仍按六席校验装修', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = await c.create('兼容房型')
  for (let i = 0; i < 4; i++)
    await c.json(
      c.write(scope(w) + '/employees', {
        commandId: id(),
        expectedVersion: i,
        name: '同事' + i,
        role: '编辑',
      }),
    )
  const full = await c.snapshot(w)
  for (const index of [3, 4]) {
    const p = full.staff![index]
    await c.json(
      c.write(scope(w) + '/staff/' + p.id + '/retire', {
        commandId: id(),
        expectedVersion: p.version,
        workspaceVersion: full.workspace.version + index - 3,
        successorId: full.employees[0].id,
        confirmed: true,
      }),
    )
  }
  const reduced = await c.snapshot(w)
  assert.equal(reduced.employees.length, 5)
  assert.equal(reduced.space?.slots.at(-1)?.area, 1)
  const room = { ...defaultRoom(), items: [{ kind: 'plant' as const, x: 0, z: 11 }] }
  assert.ok(canArrange(room, 5))
  assert.ok(!canArrange(room, 6))
  await denied(c.write(scope(w) + '/room', { commandId: id(), room }), 409)
  await c.json(c.write(scope(w) + '/room', { commandId: id(), room: defaultRoom() }))
})

test('房间预设在桌面和手机布局均保留通向工位的路径', () => {
  for (const theme of roomTheme.options) {
    for (let seats = 1; seats <= 6; seats++)
      assert.ok(canArrange(themedRoom(theme), seats), theme + ' ' + seats)
  }
})
