import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../apps/server/http/app.js'
import type { CodexOptions } from '../../apps/server/codex/index.js'
import { defaultBudget, type Experience, type UsageReport } from '../../packages/shared/execution.js'
import { defaults } from '../../packages/shared/staff.js'
import { analyst } from '../../apps/server/domain/reason.js'
import { Client, id, scope, denied, setup } from './client.js'
import { restoreConfirmation, type MaintenanceState } from '../../packages/shared/maintenance.js'

async function fixture(t: TestContext) {
  const data = await mkdtemp(join(tmpdir(), 'pine-ledger-')),
    calls: CodexOptions[] = []
  const app = await createApp({
    storage: 'git',
    data,
    codex: true,
    providers: ['gemini'],
    start(o) {
      calls.push(o)
      o.onIdentity(id(), id())
      o.onUsage?.({ input: 240, output: 100, cached: 60 })
      o.onScreen?.({
        code: 'diff --git a/ui.css b/ui.css\n+.panel{display:flex}\n+secret=never-display',
        terminal: '$ npm …\n进程退出 · 0',
      })
      return {
        result: Promise.resolve({ status: 'completed', text: '修复移动端布局。建议用弹性容器。' }),
        async steer() {},
        async interrupt() {},
        dispose() {},
      }
    },
  })
  t.after(async () => {
    await app.api.close()
    await rm(data, { recursive: true, force: true })
  })
  const c = await Client.connect(app)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const prefix = scope(w)
  const { body, task, path } = await c.sample(w)
  const person = body.employeeId
  const dispatch = async (options: object = {}) =>
    c.write(path, {
      employeeId: person,
      mode: 'read',
      rootId: body.rootId,
      expectedBase: body.expectedBase,
      expectedVersion: (await c.snapshot(w)).tasks.find((t) => t.id === task.id)!.version,
      confirmModel: true,
      commandId: id(),
      ...options,
    })
  return { c, w, prefix, dispatch, calls, task, body, person }
}

test('本机所有者核账 · 后设单价不回填，按账单补记费用，不能改写回报、重复记账或恢复旧快照', async (t) => {
  const { c, w, prefix, dispatch, calls } = await fixture(t)
  const run = await c.json<{ id: string }>(dispatch(), 202)
  await c.until(w, (s) => s.tasks[0].status === 'answered')
  const usage = () => c.json<UsageReport>(c.get(prefix + '/usage'))
  assert.equal((await usage()).totals.unknownCosts, 1)
  const budget = { ...defaultBudget(), inputRate: 2, outputRate: 3, dollars: 100 }
  await c.json(c.write(prefix + '/budget', { commandId: id(), budget }))
  await denied(dispatch(), 409)
  const path = prefix + '/usage/reconcile'
  const body = {
    commandId: id(),
    runId: run.id,
    confirmed: true,
    input: 240,
    output: 100,
    cached: 60,
    costUsd: 0.6,
    reason: '账单第一行 token=private',
  }
  for (const change of [
    { reason: ' ' },
    { confirmed: false },
    { cached: 241 },
    { costUsd: -1 },
    { input: 1.5 },
  ])
    await denied(c.write(path, { ...body, ...change }), 400)
  await denied(c.write(path, { ...body, input: 300 }), 409)
  const other = await c.create('其他办公室')
  await denied(c.write(scope(other) + '/usage/reconcile', body), 404)
  const { key } = await c.json<{ key: string }>(
    c.write(prefix + '/accounts', { commandId: id(), name: '协作者', role: 'editor', days: 1 }),
  )
  const member = new Client(c.app, c.origin)
  const login = await member.write('/api/session', { ticket: key })
  member.cookie = login.headers.get('set-cookie')!.split(';')[0]
  member.csrf = (await login.json()).csrf
  await denied(member.write(path, body), 403)
  const backup = prefix + '/maintenance'
  await c.json(c.write(backup, { commandId: id(), confirm: true, action: 'create' }))
  const attempts = [body, { ...body, commandId: id() }]
  const replies = await Promise.all(attempts.map((input) => c.write(path, input)))
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409])
  const winner = replies.findIndex((r) => r.status === 200)
  const receipt = await replies[winner].json()
  assert.equal(receipt.actor, 'local-owner')
  assert.doesNotMatch(receipt.reason, /private/)
  assert.deepEqual(await c.json(c.write(path, attempts[winner])), receipt)
  await denied(c.write(path, { ...attempts[winner], costUsd: 0 }), 409)
  calls[0].onUsage?.({ input: 700, output: 100, cached: 0, costUsd: 1 })
  const report = await usage()
  assert.equal(report.totals.unknownCosts, 0)
  assert.equal(report.totals.tokens, 340)
  assert.equal(report.totals.dollars, 0.6)
  assert.equal(report.rows[0].costUsd, undefined)
  assert.equal(report.rows[0].input, 240)
  assert.deepEqual(report.rows[0].reconciliation, receipt)
  const { backups, token } = await c.json<MaintenanceState>(c.get(backup))
  const restore = await c.write(backup, {
    action: 'restore',
    confirm: true,
    commandId: id(),
    token,
    id: backups[0].id,
    phrase: restoreConfirmation,
  })
  assert.equal(restore.status, 409)
  assert.match(await restore.text(), /核账/)
  const next = await c.json<{ id: string }>(dispatch(), 202)
  await c.until(w, (s) => s.tasks[0].status === 'answered')
  await denied(c.write(path, { ...body, commandId: id(), runId: next.id }), 409)
  assert.equal((await usage()).totals.calls, 2)
})

test('模型、技能、MCP、历史和经验按员工生效，计量、脱敏和调用预算不能绕过', async (t) => {
  const { c, w, prefix, dispatch, calls, person } = await fixture(t)
  const cfg = {
    ...defaults('01'),
    model: 'fixture-v1',
    tools: ['read'],
    provider: 'gemini',
    prompt: '先列风险',
    skills: ['frontend'],
    mcp: ['task_history', 'delivery_checks', 'project_status'],
  }
  await c.json(
    c.write(prefix + '/staff/' + person + '/update', {
      name: '小屿',
      role: '项目经理',
      expectedVersion: 0,
      workspaceVersion: (await c.snapshot(w)).workspace.version,
      settings: cfg,
      commandId: id(),
    }),
  )
  const budget = { ...defaultBudget(), inputRate: 1, cachedRate: 0.5, outputRate: 2, calls: 2 }
  await c.json(c.write(prefix + '/budget', { commandId: id(), budget }))
  await denied(dispatch(), 409)
  await denied(dispatch({ profileVersion: 1, mode: 'write', confirmWrite: true }), 409)
  const first = await c.json<{ id: string }>(dispatch({ profileVersion: 1 }), 202)
  await c.until(w, (s) => s.tasks[0].status === 'answered')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].tools, ['read'])
  assert.equal(calls[0].provider, 'gemini')
  assert.equal(calls[0].model, 'fixture-v1')
  assert.match(calls[0].prompt, /先列风险/)
  assert.match(calls[0].prompt, /布局溢出/)
  assert.match(calls[0].prompt, /task_history/)
  const monitor = await c.json<{ code: string }>(c.get(prefix + '/runs/' + first.id + '/monitor'))
  assert.match(monitor.code, /display:flex/)
  assert.doesNotMatch(monitor.code, /never-display/)
  const different = await c.create('外部团队')
  await denied(c.get(scope(different) + '/runs/' + first.id + '/monitor'), 404)
  const entries = await c.json<Experience[]>(
    c.get(prefix + '/experience/' + person + '?text=' + encodeURIComponent('手机适配')),
  )
  assert.equal(entries.length, 1)
  assert.deepEqual(await c.json(c.get(scope(different) + '/experience/' + person)), [])
  await c.json(dispatch({ profileVersion: 1, inherit: true, recall: true }), 202)
  await c.until(w, (s) => s.tasks[0].status === 'answered')
  assert.match(calls[1].prompt, /本工单之前的对话/)
  assert.match(calls[1].prompt, /本人相关经验/)
  const usage = await c.json<UsageReport>(c.get(prefix + '/usage'))
  assert.equal(usage.totals.tokens, 680)
  assert.equal(usage.totals.calls, 2)
  assert.equal(usage.totals.dollars, 0.00082)
  await denied(dispatch({ profileVersion: 1 }), 409)
  assert.equal(calls.length, 2)
  await c.json(c.write(prefix + '/experience/' + entries[0].id + '/forget', { commandId: id() }))
  assert.equal((await c.json<Experience[]>(c.get(prefix + '/experience/' + person))).length, 1)
})

test('周期工单去重，离线间隔合并，取消后不再触发；旧基线不会调用模型', async (t) => {
  const { c, w, prefix, body, person, calls } = await fixture(t)
  const timers = c.app.timers,
    at = Date.now() + 60_000
  const job = {
    at,
    every: 5,
    limit: 3,
    mode: 'read',
    rootId: body.rootId,
    expectedBase: body.expectedBase,
    title: '检查列表',
    employeeId: person,
    profileVersion: 0,
  }
  const path = prefix + '/schedules'
  const req = { commandId: id(), confirmed: true, job }
  const timer = await c.json<{ id: string }>(c.write(path, req))
  assert.deepEqual(await c.json(c.write(path, req)), timer)
  const due = at + 60 * 60 * 1000
  await Promise.all([timers.tick(due), timers.tick(due)])
  await c.until(w, (s) => s.tasks.some((t) => t.status === 'answered'))
  assert.equal(calls.length, 1)
  const state = timers.list(w)[0]
  assert.equal(state.count, 1)
  assert.equal(state.nextAt, due + 300_000)
  const cancel = path + '/' + timer.id + '/cancel'
  await denied(c.write(cancel, { commandId: id(), expectedVersion: 0 }), 409)
  await c.json(c.write(cancel, { commandId: id(), expectedVersion: 1 }))
  await c.json(c.write(path, { ...req, commandId: id(), job: { ...job, expectedBase: 'a'.repeat(40) } }))
  await timers.tick(due + 400_000)
  assert.equal(calls.length, 1)
  assert.ok(timers.list(w).some((x) => x.state === 'failed' && x.reason.includes('基线')))
})

test('讨论只读模型调用在独立工单中计费，重放不重复消费，原工单不变', async (t) => {
  const { c, w, task, person, calls } = await fixture(t)
  const run = analyst(c.app.offices, c.app.queue, new AbortController().signal)
  const context = {
    taskId: task.id,
    employeeId: person,
    prompt: '评估两个方案',
    commandId: id(),
  }
  assert.match(await run(w, context), /移动端/)
  assert.equal(await run(w, context), '修复移动端布局。建议用弹性容器。')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].write, false)
  assert.deepEqual(
    (await c.snapshot(w)).tasks.find((t) => t.id === task.id),
    task,
  )
})

test('装修保存检查版本及碰撞，重启保留', async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const room = (await c.snapshot(w)).room!
  const path = scope(w) + '/room'
  const item = { kind: 'shelf', x: 2, z: 2 }
  await denied(c.write(path, { room: { ...room, items: [item, item] }, commandId: id() }), [400, 409])
  const settings = { room: { ...room, weather: 'rain', time: 'night' }, commandId: id() }
  await c.json(c.write(path, settings))
  await denied(c.write(path, { ...settings, commandId: id() }), 409)
  await c.app.api.close()
  const after = await boot()
  await after.login()
  assert.deepEqual((await after.snapshot(w)).room, { ...settings.room, version: 1 })
})
test('并发邀请同一成员发言仅派一张只读工单', async (t) => {
  const { c, prefix, body, person, task, calls } = await fixture(t)
  const path = prefix + '/meetings'
  const meeting = await c.json<{ id: string }>(
    c.write(path, { commandId: id(), topic: '复盘', members: [person], taskId: task.id }),
  )
  const speak = () =>
    c.write(path + '/' + meeting.id + '/speech', {
      commandId: id(),
      rootId: body.rootId,
      profileVersion: 0,
      expectedVersion: 0,
      confirmed: true,
    })
  const responses = await Promise.all([speak(), speak()])
  assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].write, false)
})

test('派单检查期间暂停及更换隔离策略，已授权的旧计划不得越权执行', async (t) => {
  const { c, w, prefix, body, person, calls } = await fixture(t)
  const { offices, timers } = c.app
  const at = Date.now() + 30_000
  const job = {
    at,
    every: 0,
    limit: 1,
    mode: 'read',
    rootId: body.rootId,
    expectedBase: body.expectedBase,
    title: '检查',
    employeeId: person,
    profileVersion: 0,
  }
  await c.json(c.write(prefix + '/schedules', { commandId: id(), job, confirmed: true }))
  const inspect = offices.inspect.bind(offices)
  offices.inspect = async (...args) => {
    const data = await inspect(...args)
    offices.store.transaction(() => offices.manage(w, offices.store.office(w).version, 'paused'))
    return data
  }
  await timers.tick(at)
  assert.equal(timers.list(w)[0].state, 'active')
  offices.store.transaction(() => offices.manage(w, offices.store.office(w).version, 'active'))
  offices.inspect = async (...args) => {
    const data = await inspect(...args)
    const { getIsolation, setIsolation } = await import('../../apps/server/domain/isolation.js')
    offices.store.transaction(() => setIsolation(offices.store, w, getIsolation(offices.store, w)))
    return data
  }
  await timers.tick(at)
  assert.match(timers.list(w)[0].reason, /隔离设置/)
  assert.equal(calls.length, 0)
})
