import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup, Client, denied, id, scope, lobbyPath, sessionPath } from './client.js'
import { createApp } from '../../apps/server/http/app.js'
import type { Meeting } from '../../packages/shared/meeting.js'
async function enter(c: Client, key: string) {
  const next = new Client(c.app, c.origin)
  const r = await next.write(sessionPath, { ticket: key })
  next.cookie = r.headers.get('set-cookie')!.split(';')[0]
  next.csrf = (await c.json<{ csrf: string }>(Promise.resolve(r))).csrf
  return next
}
test('账号只见本项目，客人只读，协作者不能执行审批和模型。撤销后关闭实时连接且禁止再次登录', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id,
    prefix = scope(w)
  const other = await c.create('隔离访客')
  const issue = async (role: string) => {
    const req = { commandId: id(), name: '团队成员', days: 7, role }
    const link = await c.json<{ key: string; id: string }>(c.write(prefix + '/accounts', req))
    const command = c.app.offices.store.need<{ resultJson: string }>(
      'SELECT result_json FROM commands WHERE command_id=?',
      req.commandId,
    )
    assert.ok(!command.resultJson.includes(link.key))
    const member = await enter(c, link.key)
    return { link, member }
  }
  const guest = (await issue('viewer')).member
  const { link, member } = await issue('editor')
  await denied(c.write(sessionPath, { ticket: link.key }), 409)
  await denied(guest.write(sessionPath, { ticket: link.key }), 409)
  const repeat = await member.write(sessionPath, { ticket: link.key })
  assert.equal(repeat.headers.get('set-cookie'), null)
  assert.deepEqual(await member.json(Promise.resolve(repeat)), { csrf: member.csrf })
  const t1 = (await guest.snapshot(w)).tasks[0]
  const body = { employeeId: t1.employeeId, title: '协作工单', commandId: id() }
  assert.equal((await member.lobby()).workspaces.length, 1)
  assert.ok((await guest.lobby()).readOnly)
  await denied(member.get(scope(other) + '/state'), 403)
  await denied(member.get(scope(other) + '/events'), 403)
  await denied(member.get(prefix + '/accounts'), 403)
  await denied(guest.get(prefix + '/maintenance'), 403)
  await denied(guest.write(prefix + '/tasks', body), 403)
  await denied(member.write(lobbyPath, { name: '禁止创建', commandId: id() }), 403)
  await denied(member.write(prefix + '/roots/pick', {}), 403)
  await denied(member.write(prefix + '/approvals/foo/decision', {}), 403)
  const sample = await c.sample(w)
  await denied(member.get(prefix + '/roots/' + sample.body.rootId), 403)
  await denied(member.write(sample.path, sample.body), 403)
  await member.json(member.write(prefix + '/tasks', body), 201)
  assert.ok((await guest.snapshot(w)).tasks.some((t) => t.title === body.title))
  const events = await member.get(prefix + '/events?after=' + (await member.snapshot(w)).cursor)
  const reader = events.body!.getReader()
  await reader.read()
  await c.json(c.write(prefix + '/accounts/' + link.id + '/disable', { commandId: id() }))
  const last = await reader.read()
  assert.equal(last.done, true)
  await denied(member.get(sessionPath), 401)
  await denied(c.write(sessionPath, { ticket: link.key }), 401)
  assert.equal((await c.get(prefix + '/state')).status, 200)
  await guest.json(guest.write('/api/session/end', {}))
  await denied(guest.get(prefix + '/state'), 401)
})

test('显式 HTTPS 源才可启用远程模式，错误主机与协议被拒绝，登录 Cookie 使用 Secure', async (t) => {
  const { client, config } = await setup(t)
  await client.app.api.close()
  await assert.rejects(createApp({ storage: 'git', ...config, publicOrigin: 'http://pine.invalid' }))
  const app = await createApp({
    storage: 'git',
    ...config,
    publicOrigin: 'https://pine.invalid',
    picker: async () => null,
  })
  t.after(() => app.api.close())
  const inject = (host: string, origin: string) =>
    app.api.inject({
      method: 'POST',
      url: '/api/session',
      headers: { host, origin },
      payload: { ticket: app.ticket },
    })
  assert.equal((await inject('pine.invalid', 'http://pine.invalid')).statusCode, 403)
  assert.equal((await inject('other.invalid', 'https://pine.invalid')).statusCode, 403)
  const resp = await inject('pine.invalid', 'https://pine.invalid')
  assert.equal(resp.statusCode, 200)
  assert.match(String(resp.headers['set-cookie']), /; Secure/)
  assert.equal(app.offices.lobby().picker, false)
})

test('会议成员、跳过、画布和决策草稿按版本与项目隔离，重放只生成一份草稿', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id,
    prefix = scope(w) + '/meetings'
  const members = (await c.snapshot(w)).employees.map((p) => p.id)
  const other = await c.create('另一个项目')
  const create = { topic: '选择渲染方案', members, commandId: id() }
  await denied(c.write(scope(other) + '/meetings', create), 409)
  const meeting = await c.json<{ id: string }>(c.write(prefix, create))
  const path = prefix + '/' + meeting.id
  await denied(c.write(prefix, { ...create, commandId: id() }), 409)
  assert.deepEqual((await c.snapshot(w)).meeting, members)
  const say = { commandId: id(), expectedVersion: 0, action: 'say', message: '优先手机端' }
  await c.json(c.write(path, say))
  await denied(c.write(path, { ...say, commandId: id() }), 409)
  await c.json(c.write(path, { commandId: id(), expectedVersion: 1, action: 'skip' }))
  const card = {
    commandId: id(),
    expectedVersion: 2,
    action: 'card',
    card: { title: '方案 A', detail: '前端 → 网关 → 服务', kind: 'architecture' },
  }
  await denied(c.write(path, { ...card, card: { ...card.card, imageId: 'foreign' } }), 404)
  await c.json(c.write(path, card))
  const decision = {
    commandId: id(),
    expectedVersion: 3,
    action: 'draft',
    decision: '采用方案 A',
    employeeId: members[0],
  }
  const draft = await c.json<{ id: string }>(c.write(path, decision))
  assert.deepEqual(await c.json(c.write(path, decision)), draft)
  const state = await c.snapshot(w)
  assert.equal(state.tasks.filter((x) => x.id === draft.id).length, 1)
  assert.match(state.tasks.find((x) => x.id === draft.id)!.details, /网关/)
  assert.deepEqual(state.meeting, [])
  const row = (await c.json<Meeting[]>(c.get(prefix)))[0]
  assert.equal(row.entries[1].employeeId, members[0])
  assert.equal(row.draftId, draft.id)
})
