import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate as nextTick } from 'node:timers/promises'
import type { CodexOptions, CodexResult } from '../../apps/server/codex/index.js'
import {
  changeEmergency,
  emergencySignal,
  emergencyState,
  requireRunning,
} from '../../apps/server/domain/emergency.js'
import { createApp } from '../../apps/server/http/app.js'
import { analyst } from '../../apps/server/domain/reason.js'
import type { EmergencyState } from '../../packages/shared/emergency.js'
import { defaultProject } from '../../packages/shared/project.js'
import { setup as layer } from '../workspace/fixture.js'
import { Client, denied, id, scope, sessionPath, setup } from './client.js'

const emergency = (w: string) => scope(w) + '/emergency'
const command = (expectedVersion: number) => ({
  commandId: id(),
  expectedVersion,
  confirmed: true as const,
  reason: expectedVersion % 2 ? '已核对外部进程和记录' : '核查现场',
})
const read = (c: Client, w: string) => c.json<EmergencyState>(c.get(emergency(w)))

test('全局停止只允许本机所有者操作，各办公室同步生效，重启、旧请求和解除均不自动复活计划', async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const other = await c.create('另一个办公室')
  const { path, body } = await c.sample(w)
  const prefix = scope(w)
  const stop = emergency(other) + '/stop'
  const reset = emergency(w) + '/reset'
  const initial = await read(c, w)
  assert.deepEqual(initial, {
    stopped: false,
    version: 0,
    at: null,
    reason: '',
    pending: 0,
    unknown: 0,
    gitUnconfirmed: 0,
  })
  const req = command(0)
  for (const role of ['editor', 'viewer']) {
    const { key } = await c.json<{ key: string }>(
      c.write(prefix + '/accounts', { role, commandId: id(), name: '成员', days: 1 }),
    )
    const member = new Client(c.app, c.origin)
    const response = await member.write(sessionPath, { ticket: key })
    member.cookie = response.headers.get('set-cookie')!.split(';')[0]
    member.csrf = (await member.json<{ csrf: string }>(Promise.resolve(response))).csrf
    await denied(member.get(emergency(w)), 403)
    await denied(member.write(emergency(w) + '/stop', req), 403)
    await denied(member.write(reset, command(1)), 403)
  }
  await denied(c.write(stop, req, 'POST', { 'x-pine-csrf': 'bad' }), 403)
  await denied(c.write(stop, { ...req, confirmed: false }), 400)
  await denied(c.write(stop, command(2)), 409)
  const job = {
    title: '到点检查',
    employeeId: body.employeeId,
    rootId: body.rootId,
    expectedBase: body.expectedBase,
    mode: 'sample',
    profileVersion: 0,
    at: Date.now() + 120_000,
    every: 10,
    limit: 3,
  }
  const schedule = () => c.write(prefix + '/schedules', { job, confirmed: true, commandId: id() })
  await c.json(schedule())
  const [a, b] = await Promise.all([c.json<EmergencyState>(c.write(stop, req)), c.json(c.write(stop, req))])
  assert.deepEqual(a, b)
  assert.equal(a.stopped, true)
  assert.equal(a.version, 1)
  assert.deepEqual(await read(c, w), a)
  assert.equal(c.app.timers.list(w)[0].state, 'cancelled')
  await denied(c.write(path, body), 409)
  await denied(schedule(), 409)
  await denied(
    c.write(prefix + '/roots/' + body.rootId + '/preview/run', {
      commandId: id(),
      config: defaultProject(),
      expectedBase: body.expectedBase,
      confirmContainer: false,
    }),
    409,
  )
  await denied(c.write(stop, { ...req, reason: '重用编号' }), 409)
  await denied(c.write(reset, { ...command(1), reason: '  ' }), 400)
  await c.app.api.close()
  const restarted = await boot()
  await restarted.login()
  assert.deepEqual(await read(restarted, other), a)
  await denied(restarted.write(path, body), 409)
  const unlock = command(1)
  const state = await restarted.json<EmergencyState>(restarted.write(reset, unlock))
  assert.equal(state.version, 2)
  assert.equal(state.stopped, false)
  await restarted.json(restarted.write(reset, unlock))
  await restarted.json(restarted.write(stop, req))
  await denied(restarted.write(stop, command(0)), 409)
  assert.deepEqual(await read(restarted, w), state)
  await restarted.app.timers.tick(job.at + 1)
  assert.equal((await restarted.snapshot(w)).runs.length, 0)
  const s = restarted.app.queue.s
  assert.deepEqual(
    s
      .all<{ version: number }>('SELECT version FROM emergency_actions ORDER BY version')
      .map((r) => r.version),
    [1, 2],
  )
  assert.throws(() => s.run('DELETE FROM emergency_actions'), /immutable/)
  assert.throws(() => s.run('UPDATE emergency_state SET stopped=1'), /unauthorized/)
})

test('审批、排队和模型在提交停止事务后一并撤销，丢失回执须先人工核对，重放不重复中断', async (t) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-emergency-'))
  const calls: CodexOptions[] = []
  let interrupts = 0
  let finish!: () => void
  const result = new Promise<CodexResult>((_, reject) => {
    finish = () => reject(new Error('回执丢失'))
  })
  const app = await createApp({
    storage: 'git',
    data,
    codex: true,
    start(options) {
      calls.push(options)
      options.onIdentity(id(), id())
      return {
        result,
        async steer() {},
        async interrupt() {
          interrupts++
        },
        dispose: finish,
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
  const other = await c.create('紧急操作入口')
  const { path, body } = await c.sample(w)
  const prefix = scope(w)
  const input = {
    commandId: id(),
    employeeId: body.employeeId,
    mode: 'read',
    rootId: body.rootId,
    expectedBase: body.expectedBase,
    expectedVersion: 0,
    confirmModel: true,
  }
  const { id: run } = await c.json<{ id: string }>(c.write(path, input), 202)
  await c.until(w, () => !!calls.length)
  const approval = {
    id: id(),
    kind: 'file' as const,
    connectionEpoch: id(),
    requestId: '1',
    summary: '测试',
    expiresAt: Date.now() + 30_000,
  }
  const response = calls[0].onApproval(approval)
  const { id: second } = await c.json<{ id: string }>(
    c.write(prefix + '/tasks', {
      title: '第二项',
      employeeId: body.employeeId,
      commandId: id(),
    }),
    201,
  )
  const queued = await c.json<{ id: string }>(
    c.write(prefix + '/tasks/' + second + '/runs', { ...input, commandId: id() }),
    202,
  )
  const s = app.queue.s
  const before = requireRunning(s)
  const signal = emergencySignal(s)
  const req = command(0)
  assert.throws(
    () =>
      changeEmergency(app.queue, other, true, req, () => {
        throw new Error('rollback')
      }),
    /rollback/,
  )
  assert.equal(signal.aborted, false)
  assert.equal(s.job(w, run).status, 'waiting_approval')
  assert.equal(s.job(w, queued.id).status, 'queued')
  assert.equal(interrupts, 0)
  const stop = emergency(other) + '/stop'
  const reset = emergency(other) + '/reset'
  const stopped = await c.json<EmergencyState>(c.write(stop, req))
  assert.equal(stopped.stopped, true)
  assert.ok(stopped.pending > 0)
  assert.equal(signal.aborted, true)
  assert.equal(await response, false)
  assert.equal(s.job(w, run).status, 'cancelling')
  assert.equal(s.job(w, queued.id).status, 'interrupted')
  assert.equal(s.task(w, second).status, 'cancelled')
  assert.equal(
    s.need<{ status: string }>('SELECT status FROM approvals WHERE id=?', approval.id).status,
    'expired',
  )
  assert.equal(await calls[0].onApproval({ ...approval, id: id() }), false)
  assert.throws(() => calls[0].onDispatch?.(), /紧急停止/)
  await denied(
    c.write(prefix + '/approvals/' + approval.id + '/decision', {
      commandId: id(),
      runId: run,
      decision: 'approve',
    }),
    409,
  )
  await c.json(c.write(stop, req))
  assert.equal(interrupts, 1)
  await denied(c.write(reset, command(1)), 409)
  calls[0].onUsage?.({ input: 12, output: 2, cached: 0 })
  assert.equal(s.need<{ input: number }>('SELECT input FROM model_runs WHERE run_id=?', run).input, 12)
  finish()
  await c.until(w, (state) => state.runs.some((r) => r.id === run && r.status === 'unknown'))
  assert.equal((await read(c, other)).unknown, 1)
  await denied(c.write(reset, command(1)), 409)
  const resolve = prefix + '/runs/' + run + '/resolve'
  await denied(c.write(resolve, { commandId: id(), action: 'release' }), 409)
  await c.json(c.write(resolve, { commandId: id(), action: 'release', confirmed: true }))
  await c.json(c.write(reset, command(1)))
  assert.equal((await read(c, w)).unknown, 0)
  assert.throws(() => requireRunning(s, before), /已变更/)
  assert.equal(emergencySignal(s).aborted, false)
  assert.equal(calls.length, 1)
  assert.equal(s.job(w, queued.id).status, 'interrupted')
})

test('LayerFS 停止后禁止新发布，发布回执未知时允许核对且不能提前解除', async (t) => {
  const f = await layer(t)
  const { queue } = f.app
  const { body } = await f.run()
  changeEmergency(queue, f.w, true, command(0))
  await assert.rejects(f.releases.publish(f.w, body), /紧急停止/)
  assert.equal(f.behavior.publications, 0)
  changeEmergency(queue, f.w, false, command(1))
  f.behavior.dropReply = true
  await assert.rejects(f.releases.publish(f.w, body), /lost/)
  const state = changeEmergency(queue, f.w, true, command(2))
  assert.equal(state.unknown, 1)
  assert.throws(() => changeEmergency(queue, f.w, false, command(3)), /核对/)
  await f.releases.reconcile(f.w, body.revisionId)
  assert.equal(emergencyState(queue).unknown, 0)
  changeEmergency(queue, f.w, false, command(3))
  assert.equal(f.behavior.publications, 1)
})

test('LayerFS 在提交前扫描期间停止，保留未保存工作区且不提交', async (t) => {
  const f = await layer(t)
  const { queue, offices } = f.app
  const backend = offices.backend
  const digest = backend.digest.bind(backend)
  backend.digest = async (...args) => {
    const value = await digest(...args)
    changeEmergency(queue, f.w, true, command(0))
    return value
  }
  await assert.rejects(f.run(), /任务未完成/)
  assert.equal(emergencyState(queue).stopped, true)
  assert.equal(f.behavior.saves, 0)
  assert.equal(f.mounts.size, 1)
  assert.equal(queue.s.need<{ state: string }>('SELECT state FROM workspace_leases').state, 'retained')
})

test('远程所有者不能读取或更改紧急停止', async (t) => {
  const { client, config } = await setup(t)
  await client.app.api.close()
  const origin = 'https://pine.invalid'
  const app = await createApp({ storage: 'git', ...config, publicOrigin: origin })
  t.after(() => app.api.close())
  const endpoint = emergency(app.offices.lobby().workspaces[0].id)
  const login = await app.api.inject({
    method: 'POST',
    url: sessionPath,
    headers: { host: 'pine.invalid', origin },
    payload: { ticket: app.ticket },
  })
  assert.equal(login.statusCode, 200)
  const headers = {
    host: 'pine.invalid',
    origin,
    cookie: String(login.headers['set-cookie']).split(';')[0],
    'x-pine-csrf': login.json().csrf,
  }
  const status = await app.api.inject({ url: endpoint, headers })
  assert.equal(status.statusCode, 403)
  for (const action of ['stop', 'reset']) {
    const response = await app.api.inject({
      method: 'POST',
      url: endpoint + '/' + action,
      headers,
      payload: command(0),
    })
    assert.equal(response.statusCode, 403)
  }
})

test('暂停中的交接在全局停止后不自动恢复，保留已封存的 LayerFS 修订', async (t) => {
  const f = await layer(t)
  const { w, rootId, app } = f
  const { offices, queue } = app
  const s = queue.s
  const c = await Client.connect(app)
  await c.login()
  const employeeId = offices.team(w)[0].id
  const task = s.transaction(() => offices.newTask(w, { employeeId, title: '交接前暂停' }))
  const base = (await offices.inspect(w, rootId, true)).info.base
  f.behavior.barrier = async () => {
    s.transaction(() => offices.manage(w, s.office(w).version, 'paused'))
  }
  const { id: run } = await c.json<{ id: string }>(
    c.write(scope(w) + '/tasks/' + task.id + '/runs', {
      commandId: id(),
      employeeId,
      rootId,
      expectedVersion: 0,
      expectedBase: base,
      mode: 'write',
      confirmWrite: true,
      confirmModel: true,
    }),
    202,
  )
  await c.until(w, () => s.job(w, run).status === 'completed' && !queue.inFlight(run))
  assert.equal(s.job(w, run).followup, 'verify')
  const revision = s.task(w, task.id).currentRevisionId
  assert.ok(revision)
  await c.json(c.write(emergency(w) + '/stop', command(0)))
  assert.equal(s.job(w, run).followup, null)
  assert.equal(s.task(w, task.id).status, 'changes_requested')
  assert.equal(s.task(w, task.id).currentRevisionId, revision)
  await c.json(c.write(emergency(w) + '/reset', command(1)))
  s.transaction(() => offices.manage(w, s.office(w).version, 'active'))
  queue.kick()
  await nextTick()
  assert.equal((await c.snapshot(w)).runs.length, 1)
  assert.equal(f.behavior.launches, 1)
})

test('预览复制过程中停止，在清理前不能解除，也不能把迟到结果当作验收成功', async (t) => {
  const { client: c } = await setup(t, [true])
  await c.login()
  const root = (await c.lobby()).available[0].id
  const w = await c.create('检查预览', [root])
  const { offices } = c.app
  const base = (await offices.inspect(w, root, false)).info.base
  const backend = offices.backend
  const original = backend.materialize
  let preparing = false
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  backend.materialize = async (...args) => {
    await original.call(backend, ...args)
    preparing = true
    await pending
  }
  try {
    const path = scope(w) + '/roots/' + root + '/preview/run'
    await c.json(
      c.write(path, {
        commandId: id(),
        config: { ...defaultProject(), enabled: true, test: true },
        expectedBase: base,
        confirmContainer: true,
      }),
      202,
    )
    await c.until(w, () => preparing)
    const state = await c.json<EmergencyState>(c.write(emergency(w) + '/stop', command(0)))
    assert.ok(state.pending > 0)
    await denied(c.write(emergency(w) + '/reset', command(1)), 409)
  } finally {
    backend.materialize = original
    release()
  }
  await c.until(w, () => !offices.busy)
  assert.equal(
    offices.store.need<{ status: string }>('SELECT status FROM project_preview').status,
    'failed',
  )
  await c.json(c.write(emergency(w) + '/reset', command(1)))
})

test('遗留 Git 操作要逐次确认数量，解除不会修改旧记录或批准跨代讨论请求', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const { task, body } = await c.sample(w)
  const { queue, offices } = c.app
  const s = queue.s
  const operation = id()
  s.run(
    `INSERT INTO git_operations(id, workspace_id, root_id, kind, branch, state, created_at)
     VALUES(?, ?, ?, 'pull', 'feature', 'unconfirmed', ?)`,
    operation,
    w,
    body.rootId,
    Date.now(),
  )
  const ask = analyst(offices, queue, new AbortController().signal)
  const pending = ask(w, {
    employeeId: body.employeeId,
    taskId: task.id,
    commandId: id(),
    rootId: body.rootId,
    prompt: '读取基线',
  })
  const stopped = changeEmergency(queue, w, true, command(0))
  assert.equal(stopped.gitUnconfirmed, 1)
  assert.throws(() => changeEmergency(queue, w, false, command(1)), /Git/)
  assert.throws(() => changeEmergency(queue, w, false, { ...command(1), gitUnconfirmed: 2 }), /Git/)
  changeEmergency(queue, w, false, { ...command(1), gitUnconfirmed: 1 })
  await assert.rejects(pending, /紧急停止状态已变更/)
  assert.equal((await c.snapshot(w)).runs.length, 0)
  assert.equal(
    s.need<{ state: string }>('SELECT state FROM git_operations WHERE id=?', operation).state,
    'unconfirmed',
  )
  assert.equal(
    s.need<{ gitUnconfirmed: number }>('SELECT git_unconfirmed FROM emergency_actions WHERE version=2')
      .gitUnconfirmed,
    1,
  )
  await c.json(c.write(emergency(w) + '/stop', command(2)))
  const reset = emergency(w) + '/reset'
  await denied(c.write(reset, command(3)), 409)
  await c.json(c.write(reset, { ...command(3), gitUnconfirmed: 1 }))
})
