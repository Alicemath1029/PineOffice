import { requireIndependentChecks } from '../../apps/server/domain/staff.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client, denied, id, lobbyPath, scope, sessionPath, setup } from './client.js'
import type { LodgeFeed } from '../../packages/shared/lodge.js'
import { deskRetentionMs, suggestTeam, teamLimit } from '../../packages/shared/space.js'
import { projectSpace } from '../../apps/server/store/space.js'

const create = async (c: Client, name = '电商管理') =>
  (await c.json<{ id: string }>(c.write(lobbyPath, { name, dynamic: true, commandId: id() }))).id
const input = '在订单页展示退款进度，手机上也要看得清'
const members = Array.from({ length: 7 }, (_, n) => ({ name: '小松' + (n + 1), role: '编辑' }))
const guard = (expectedVersion: number) => ({ commandId: id(), expectedVersion })
const save = (c: Client, w: string, request = input, expectedVersion = 0) =>
  c.json(c.write(scope(w) + '/initial-request', { ...guard(expectedVersion), request }))
const feed = async (c: Client, w: string) =>
  (await c.json<LodgeFeed>(c.get(scope(w) + '/lodge?ids=' + w))).rooms[0]

test('按需组队只保存需求，断线重试只组一队，确认后仍为未派发草稿', async (t) => {
  const { client, boot } = await setup(t)
  await client.login()
  const lobby = await client.lobby()
  assert.equal(lobby.dynamicEnabled, true)
  const legacy = await client.create('传统项目')
  assert.equal((await client.snapshot(legacy)).employees.length, 3)
  await denied(client.write(scope(legacy) + '/initial-request', { ...guard(0), request: input }), 409)
  const w = await create(client)
  const before = await client.snapshot(w)
  assert.equal(before.employees.length, 0)
  assert.deepEqual(before.space, { dynamic: true, version: 0, slots: [] })
  assert.equal(before.tasks.length, 0)
  assert.equal(before.initialRequest, undefined)
  await client.json(
    client.write(scope(w) + '/room', { commandId: id(), room: { ...before.room, time: 'day' } }),
  )
  const path = scope(w) + '/initial-request'
  for (const request of ['    ', 'x'.repeat(6001)])
    await denied(client.write(path, { ...guard(0), request }), 400)
  const saveBody = { ...guard(0), request: input }
  await Promise.all([client.json(client.write(path, saveBody)), client.json(client.write(path, saveBody))])
  await denied(client.write(path, { ...saveBody, request: '修改' }), 409)
  await denied(client.write(path, { ...guard(0), request: '过期' }), 409)
  await client.app.api.close()
  const c = await boot()
  await c.login()
  const saved = await c.snapshot(w)
  assert.equal(saved.initialRequest, input)
  assert.equal(saved.workspace.version, 1)
  assert.equal(saved.employees.length, 0)
  assert.equal(saved.tasks.length, 0)
  assert.ok(!JSON.stringify(await feed(c, w)).includes(input))
  const preview = suggestTeam(input, [])
  assert.equal(preview.planning, false)
  assert.equal(preview.steps[1].after, 1)
  assert.equal(preview.members.length, 1)
  const assemble = scope(w) + '/assemble'
  const body = { ...guard(1), request: input, members: preview.members }
  await denied(c.write(assemble, { ...body, request: '另一份需求' }), 409)
  await denied(c.write(assemble, { ...body, employeeId: (await c.snapshot(legacy)).employees[0].id }), 409)
  await denied(c.write(assemble, { ...body, members: [...preview.members, ...preview.members] }), 409)
  assert.deepEqual(await c.snapshot(w), saved)
  const attempts = [body, { ...body, commandId: id() }]
  const answers = await Promise.all(attempts.map((attempt) => c.write(assemble, attempt)))
  assert.deepEqual(answers.map((x) => x.status).sort(), [200, 409])
  const winner = answers.findIndex((r) => r.ok)
  const receipt = await answers[winner].json()
  assert.deepEqual(await c.json(c.write(assemble, attempts[winner])), receipt)
  const after = await c.snapshot(w)
  assert.equal(after.initialRequest, undefined)
  assert.equal(after.employees.length, 1)
  assert.equal(after.space!.slots[0].present, true)
  assert.equal(after.tasks.length, 1)
  assert.equal(after.tasks[0].status, 'draft')
  assert.equal(after.tasks[0].details, input)
  assert.equal(after.tasks[0].employeeId, after.employees[0].id)
  assert.deepEqual(after.runs, [])
  assert.deepEqual(after.approvals, [])
  assert.deepEqual((await feed(c, w)).space, after.space)
  const future = projectSpace(
    c.app.offices.store,
    w,
    after.employees,
    Date.now() + deskRetentionMs * 2 + 500,
  )!
  assert.equal(future.slots[0].present, false)
  assert.equal(future.slots[0].heldUntil, null)
})

test('按需组队仅所有者可操作，通用规划复用成员，不复制研发草稿或泄露需求', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = await create(c)
  const request = '整理一篇周末游记'
  await save(c, w, request)
  const preview = suggestTeam(request, [])
  assert.ok(preview.planning)
  assert.match(preview.members[0].role, /编辑/)
  const body = { ...guard(1), request, members: preview.members, planning: true }
  for (const role of ['viewer', 'editor']) {
    const { key } = await c.json<{ key: string }>(
      c.write(scope(w) + '/accounts', { commandId: id(), role, name: role, days: 1 }),
    )
    const member = new Client(c.app, c.origin)
    const response = await member.write(sessionPath, { ticket: key })
    member.cookie = response.headers.get('set-cookie')!.split(';')[0]
    member.csrf = ((await response.json()) as { csrf: string }).csrf
    assert.equal((await member.snapshot(w)).initialRequest, undefined)
    for (const op of ['/initial-request', '/assemble', '/space/clear'])
      await denied(member.write(scope(w) + op, body), 403)
  }
  const path = scope(w) + '/assemble'
  await c.json(c.write(path, body))
  const current = await c.snapshot(w)
  assert.equal(current.initialRequest, request)
  assert.equal(current.tasks.length, 0)
  assert.equal(current.runs.length, 0)
  const next = suggestTeam(request, current.employees)
  assert.deepEqual(next.members, [])
  assert.equal(next.employeeId, current.employees[0].id)
  await c.json(
    c.write(path, {
      ...guard(current.workspace.version),
      request,
      planning: true,
      members: [],
      employeeId: next.employeeId,
    }),
  )
  assert.equal((await c.snapshot(w)).employees.length, 1)
  const brief = { request, route: 'text', size: 0, context: '', requirements: [] }
  const p = await c.json<{ digest: string }>(c.write(scope(w) + '/planning/preview', { brief }))
  await denied(
    c.write(scope(w) + '/planning/start', { brief, digest: p.digest, commandId: id(), confirm: true }),
    409,
  )
  assert.equal((await c.snapshot(w)).initialRequest, request)
})

test('在职人数与实际入场独立，会议往返、重启及空桌清理保持已在场工位', async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = await create(c)
  await save(c, w)
  await c.json(c.write(scope(w) + '/assemble', { ...guard(1), request: input, members }))
  const initial = await c.snapshot(w)
  assert.equal(initial.employees.length, 7)
  assert.equal(initial.space!.slots.filter((d) => d.present).length, 1)
  const attendees = initial.employees.slice(1).map((e) => e.id)
  const meetings = scope(w) + '/meetings'
  await denied(
    c.write(meetings, { commandId: id(), topic: '长度', members: initial.employees.map((e) => e.id) }),
    400,
  )
  const start = (client: Client, members: string[]) =>
    client.json<{ id: string }>(client.write(meetings, { commandId: id(), topic: '进度', members }))
  for (const size of [3, 4]) {
    const team = await start(c, attendees.slice(0, size - 1))
    const seated = (await c.snapshot(w)).space!.slots.filter((d) => d.present)
    assert.equal(seated.length, size)
    assert.ok(seated.every((d, i) => d.area === 0 && d.index === i))
    await c.json(c.write(meetings + '/' + team.id, { ...guard(0), action: 'finish' }))
  }
  const meeting = await start(c, attendees)
  const occupied = (await c.snapshot(w)).space!
  assert.equal(occupied.slots.filter((d) => d.present).length, 7)
  assert.deepEqual(
    occupied.slots.map((d) => [d.area, d.index]),
    [
      [0, 0],
      [0, 1],
      [0, 2],
      [0, 3],
      [1, 0],
      [1, 1],
      [1, 2],
    ],
  )
  assert.deepEqual((await feed(c, w)).space, occupied)
  await c.app.api.close()
  const next = await boot()
  await next.login()
  assert.deepEqual((await next.snapshot(w)).space, occupied)
  await next.json(next.write(meetings + '/' + meeting.id, { ...guard(0), action: 'finish' }))
  const after = await next.snapshot(w)
  assert.equal(after.space!.slots.filter((d) => d.heldUntil).length, 6)
  assert.equal(after.space!.slots.filter((d) => d.present).length, 1)
  const clear = scope(w) + '/space/clear'
  const body = guard(after.workspace.version)
  await next.json(next.write(clear, body))
  await next.json(next.write(clear, body))
  await denied(next.write(clear, guard(after.workspace.version)), 409)
  const empty = await next.snapshot(w)
  assert.equal(empty.space!.slots.filter((d) => d.heldUntil).length, 0)
  assert.equal(empty.space!.slots.filter((d) => d.present).length, 1)
  await next.json(
    next.write(scope(w) + '/board/' + initial.tasks[0].id + '/cancel', {
      ...guard(initial.tasks[0].version),
      confirmed: true,
    }),
  )
  const closed = await next.snapshot(w)
  assert.equal(closed.space!.slots.filter((d) => d.present).length, 0)
  assert.equal(closed.employees.length, 7)
  await start(next, [attendees[1]])
  const back = await next.snapshot(w)
  assert.equal(back.space!.slots.filter((d) => d.present).length, 1)
  const returned = back.space!.slots[2]
  assert.equal(returned.present, true)
  assert.deepEqual([returned.area, returned.index], [0, 2])
})

test('初次到场按空位安排，跨区与职员编号相互独立', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = await create(c)
  for (const [i, p] of members.entries())
    await c.json(c.write(scope(w) + '/employees', { ...guard(i), ...p }))
  const state = await c.snapshot(w)
  assert.equal(state.space!.slots.filter((d) => d.present).length, 0)
  const last = state.employees[6]
  await c.json(c.write(scope(w) + '/meetings', { commandId: id(), topic: '进度', members: [last.id] }))
  const current = (await c.snapshot(w)).space!
  assert.deepEqual(
    current.slots.filter((d) => d.present),
    [{ employeeId: last.id, area: 0, index: 0, present: true, heldUntil: null }],
  )
  assert.equal(new Set(current.slots.map((d) => d.area + '-' + d.index)).size, 7)
  const full = Array.from({ length: teamLimit + 1 }, (_, i) => ({ name: '成员' + i, role: '开发' }))
  await denied(c.write(scope(w) + '/assemble', { ...guard(7), request: input, members: full }), 400)
})

test('代码写入需要另一名验证人，普通文字与草稿无需测试或交付授权', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = await create(c)
  const hire = (i: number) =>
    c.json<{ id: string }>(c.write(scope(w) + '/employees', { ...guard(i), ...members[i] }))
  const dev = await hire(0)
  assert.throws(() => requireIndependentChecks(c.app.offices, w, [dev.id]), /测试或交付/)
  const checker = await hire(1)
  requireIndependentChecks(c.app.offices, w, [dev.id])
  assert.throws(() => requireIndependentChecks(c.app.offices, w, [checker.id]), /测试或交付/)
  assert.deepEqual((await c.snapshot(w)).runs, [])
})

test('实际执行优先于名单和排队，未知结果保留工位，已结束后清理与回座', async (t) => {
  const { client: c } = await setup(t, [false])
  await c.login()
  const root = (await c.lobby()).available[0]
  const { id: w } = await c.json<{ id: string }>(
    c.write(lobbyPath, { commandId: id(), name: '任务', dynamic: true, roots: [root.id] }),
  )
  const { id: employee } = await c.json<{ id: string }>(
    c.write(scope(w) + '/employees', { ...guard(1), ...members[0] }),
  )
  const { id: task } = await c.json<{ id: string }>(
    c.write(scope(w) + '/tasks', { commandId: id(), employeeId: employee, title: '读项目' }),
    201,
  )
  const run = id()
  const s = c.app.offices.store
  const slots = () => projectSpace(s, w, c.app.offices.team(w))!.slots
  // Drive the same committed database transitions as the scheduler, without
  // starting an external executor. No yielding while the test run is queued.
  s.transaction(() => {
    s.run("UPDATE tasks SET status='active' WHERE id=?", task)
    s.run(
      "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,read_root_id,attempt,status) VALUES(?,?,?,?,'review','read',?,1,'queued')",
      run,
      w,
      task,
      employee,
      root.id,
    )
    s.event(w, 'run.queued', '排队', task, run)
  })
  assert.equal(slots()[0].present, false)
  const status = (value: string) =>
    s.transaction(() => {
      s.run('UPDATE runs SET status=? WHERE id=?', value, run)
      s.event(w, 'run.' + value, value, task, run)
    })
  status('starting')
  assert.equal(slots()[0].present, false)
  status('running')
  const seated = slots()[0]
  assert.equal(seated.present, true)
  status('unknown')
  assert.deepEqual(slots()[0], seated)
  status('interrupted')
  assert.equal(slots()[0].present, false)
  assert.ok(slots()[0].heldUntil! > Date.now())
  s.transaction(() => {
    s.run("UPDATE tasks SET status='in_review',updated_at=? WHERE id=?", Date.now(), task)
    s.event(w, 'task.updated', '待验收', task)
  })
  assert.equal(slots()[0].present, true)
  assert.equal(slots()[0].index, seated.index)
  s.transaction(() => {
    s.run("UPDATE tasks SET status='cancelled' WHERE id=?", task)
    s.event(w, 'task.updated', '取消', task)
  })
  assert.equal(slots()[0].present, false)
  const end = await c.snapshot(w)
  assert.equal(end.runs[0].employeeId, employee)
  assert.equal(end.runs[0].status, 'interrupted')
  assert.equal(end.employees.length, 1)
})
