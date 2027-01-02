import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LodgeFeed } from '../../packages/shared/lodge.js'
import { Client, denied, id, scope, sessionPath, setup } from './client.js'

const path = (w: string, ...ids: string[]) => scope(w) + '/lodge?ids=' + ids.join(',')
const feed = (c: Client, w: string, ...ids: string[]) => c.json<LodgeFeed>(c.get(path(w, ...ids)))

test('楼栋同步仅允许可见房间，隔离项目成员，切栋及并发读取不改变工单', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const ids = [
    w,
    await c.create('书房'),
    await c.create('走廊'),
    await c.create('松林'),
    await c.create('下一栋'),
  ]
  const before = await c.snapshot(w)
  const views = await Promise.all([feed(c, w, ...ids.slice(0, 4).reverse()), feed(c, w, ids[4])])
  assert.deepEqual(
    views[0].rooms.map((r) => r.id),
    ids.slice(0, 4).reverse(),
  )
  assert.deepEqual(
    views[1].rooms.map((r) => r.id),
    [ids[4]],
  )
  assert.equal(views[0].rooms[3].people[0].label, '草稿待派')
  assert.equal(views[0].rooms[3].people[0].activity, 'idle')
  assert.equal(views[0].rooms[3].people[0].taskId, before.tasks[0].id)
  assert.doesNotMatch(
    JSON.stringify(views),
    /instruction|prompt|approval|.sqlite|rootPath|feedback|details|terminal/,
  )
  await denied(c.request(path(w, w)), 401)
  await denied(c.get(path(w, w), { 'x-pine-csrf': 'older-session' }), 401)
  for (const invalid of [
    path(w),
    path(w, w, w),
    path(w, ...ids),
    path(w, w) + '&other=x',
    path(w, w) + '&ids=' + ids[4],
    path(w, '@'),
  ])
    await denied(c.get(invalid), 400)
  await denied(c.get(path(w, 'unknown')), 404)
  await denied(c.get(path('unknown', w)), 404)
  const topic = '确认发布计划'
  const members = [before.employees[1].id]
  await c.json(c.write(scope(w) + '/meetings', { topic, members, commandId: id() }))
  for (const role of ['viewer', 'editor']) {
    const { key } = await c.json<{ key: string }>(
      c.write(scope(w) + '/accounts', { role, name: role, days: 1, commandId: id() }),
    )
    const member = new Client(c.app, c.origin)
    const login = await member.write(sessionPath, { ticket: key })
    member.csrf = ((await login.json()) as { csrf: string }).csrf
    member.cookie = login.headers.get('set-cookie')!.split(';')[0]
    const visible = await feed(member, w, w)
    assert.deepEqual(visible.rooms, (await feed(c, w, w)).rooms)
    assert.equal(visible.rooms[0].people[1].task, topic)
    await denied(member.get(path(w, w, ids[4])), 403)
    await denied(member.get(path(w, 'unknown')), 403)
    await denied(member.get(path(ids[4], w)), 403)
  }
  const after = await c.snapshot(w)
  assert.deepEqual(after.tasks, before.tasks)
  assert.deepEqual(after.runs, before.runs)
})

test('楼栋读取实际会议成员、最新交付与角色，不广播会议正文', { timeout: 60000 }, async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const other = await c.create('审稿组')
  const start = await feed(c, w, w, other)
  const members = start.rooms[1].people.slice(0, 2).map((p) => p.id)
  const topic = '评审上架文案'
  const secret = '会议中的详细讨论记录'
  const meetings = scope(other) + '/meetings'
  const created = await c.json<{ id: string }>(c.write(meetings, { topic, members, commandId: id() }))
  const current = meetings + '/' + created.id
  await c.json(c.write(current, { action: 'say', message: secret, expectedVersion: 0, commandId: id() }))
  const sample = await c.sample(w)
  await c.json(c.write(sample.path, sample.body), 202)
  await c.until(w, (s) => s.tasks[0].status === 'in_review')
  const data = await feed(c, w, w, other)
  const [done, meeting] = data.rooms
  assert.equal(done.people[0].activity, 'review')
  assert.equal(done.people[0].taskId, sample.task.id)
  assert.deepEqual(done.showcase, (await c.lobby()).workspaces[0].showcase)
  assert.equal(done.showcase?.review, 1)
  assert.deepEqual(meeting.meeting, members)
  assert.deepEqual(
    meeting.people.map((p) => p.activity),
    ['meeting', 'meeting', 'idle'],
  )
  assert.deepEqual(
    meeting.people.map((p) => p.task),
    [topic, topic, ''],
  )
  assert.ok(!JSON.stringify(done).includes(topic))
  assert.ok(!JSON.stringify(data).includes(secret))
  await c.json(c.write(current, { action: 'finish', expectedVersion: 1, commandId: id() }))
  const finished = (await feed(c, w, other)).rooms[0]
  assert.deepEqual(finished.meeting, [])
  assert.ok(!JSON.stringify(finished).includes(topic))
})
