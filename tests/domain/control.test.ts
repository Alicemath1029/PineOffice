import { test, type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { appendFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ApprovalRequest, CodexOptions, CodexResult, CodexRun } from '../../apps/server/codex/index.js'
import { createSample } from '../../apps/server/checkout/index.js'
import { gitBackend } from '../../apps/server/workspace/git-backend.js'
import { Offices } from '../../apps/server/domain/offices.js'
import { Control } from '../../apps/server/domain/control.js'
import { Scheduler } from '../../apps/server/domain/scheduler.js'
import { Store, uid } from '../../apps/server/store/index.js'
import { dispatch, type Office } from '../../packages/shared/index.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((ok) => {
    resolve = ok
  })
  return { promise, resolve }
}

async function until(check: () => boolean, label: string) {
  const end = Date.now() + 20_000
  while (!check()) {
    assert.ok(Date.now() < end, 'Timed out waiting for ' + label)
    await sleep(10)
  }
}

// Only the model boundary is replaced. The scheduler, Git copy, persistent
// transactions, seat locks, command replay and approval timers are real.
class Model implements CodexRun {
  readonly pending = deferred<CodexResult>()
  readonly result = this.pending.promise
  readonly epoch = uid()
  readonly inputs: string[] = []
  interrupted = 0
  constructor(readonly options: CodexOptions) {}
  finish(status: CodexResult['status'] = 'completed') {
    this.pending.resolve({ status, text: '受控测试结果' })
  }
  async steer(text: string) {
    this.inputs.push(text)
    if (text === 'expired') throw new Error('turn not found')
  }
  async interrupt() {
    this.interrupted++
  }
  dispose() {
    this.finish('unknown')
  }
  ask(requestId: number, ttl = 30_000) {
    const req: ApprovalRequest = {
      id: uid(),
      kind: 'command',
      summary: '只读目录检查',
      connectionEpoch: this.epoch,
      requestId: String(requestId),
      expiresAt: Date.now() + ttl,
    }
    return { req, response: this.options.onApproval(req) }
  }
}

async function setup(t: TestContext, withExtraRepo: boolean | 'pair' = false) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pine-control-')))
  const data = join(dir, 'data')
  const external = join(dir, 'other')
  const grants = withExtraRepo ? [{ path: external, write: true }] : []
  const models = new Map<string, Model>()
  const starts: string[] = []
  let closing = false
  const start = (options: CodexOptions) => {
    const id = basename(options.cwd)
    const model = new Model(options)
    models.set(id, model)
    starts.push(id)
    options.onIdentity('thread_' + id)
    options.onIdentity('thread_' + id, 'turn_' + id)
    if (closing) model.dispose()
    return model
  }
  let store = new Store(data)
  let offices = new Offices(store, gitBackend, true)
  let queue = new Scheduler(offices, new Control(store, start))
  t.after(async () => {
    closing = true
    try {
      await queue.close()
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
  if (withExtraRepo) await createSample(external)
  // Lock contention should not depend on the sample storefront's browser checks.
  if (withExtraRepo === 'pair') {
    const path = join(dir, 'parallel')
    await createSample(path)
    grants.push({ path, write: true })
  }
  await offices.init(grants)
  const w = offices.lobby().workspaces[0].id
  const primary =
    withExtraRepo === 'pair' ? offices.lobby().available.find((r) => r.name === 'parallel')?.id : undefined
  if (withExtraRepo === 'pair') {
    assert.ok(primary)
    store.transaction(() => offices.mount(w, primary))
  }
  const { id: other } = store.transaction(() =>
    offices.create(
      '记账',
      offices.lobby().available.map((x) => x.id),
    ),
  )
  const root = primary ?? offices.snapshot(w).roots[0].id
  const base = (await offices.inspect(w, root, false)).info.base
  const externalRoot = offices.snapshot(other).roots[0]?.id
  const secondBase = withExtraRepo
    ? (await offices.inspect(other, externalRoot, true)).info.base
    : undefined
  function draft(seat = 0, workspace = w) {
    const employeeId = offices.team(workspace)[seat].id
    const { id } = store.transaction(() => offices.newTask(workspace, { employeeId, title: '检查标题' }))
    const body = dispatch.parse({
      commandId: uid(),
      expectedVersion: store.task(workspace, id).version,
      employeeId,
      mode: workspace === w ? 'read' : 'write',
      rootId: workspace === w ? root : externalRoot,
      expectedBase: workspace === w ? base : secondBase,
      confirmModel: true,
      confirmWrite: workspace !== w,
    })
    const send = (input = body) =>
      store.command(workspace, 'dispatch/' + id, input, () => queue.dispatch(workspace, id, input)).data.id
    return { id, body, send }
  }
  function manage(status: Office['status'], workspace = w) {
    store.transaction(() => offices.manage(workspace, store.office(workspace).version, status))
    queue.kick()
  }
  async function model(id: string) {
    await until(() => models.has(id), 'model ' + id)
    return models.get(id)!
  }
  const job = (id: string, workspace = w) => store.job(workspace, id)
  async function restart(enabled = true) {
    await queue.close()
    store.close()
    store = new Store(data)
    offices = new Offices(store, gitBackend, enabled)
    await offices.init(grants)
    queue = new Scheduler(offices, new Control(store, start))
    queue.recover()
  }
  return {
    w,
    other,
    draft,
    manage,
    model,
    job,
    starts,
    models,
    restart,
    get db() {
      return store
    },
    get queue() {
      return queue
    },
    get offices() {
      return offices
    },
  }
}

test('P10 审批与运行、工作空间和连接代次绑定。单次决定、拒绝、过期及撤销均可回溯', async (t) => {
  const f = await setup(t, true)
  const id = f.draft(0, f.other).send(),
    read = f.draft(0).send()
  f.queue.kick()
  const [model, reader] = await Promise.all([f.model(id), f.model(read)])
  const ctl = f.queue.control
  const record = (key: string) =>
    f.db.need<{ status: string; requestId: string; connectionEpoch: string }>(
      'SELECT * FROM approvals WHERE id=?',
      key,
    )
  const first = model.ask(13)
  assert.equal(f.job(id, f.other).status, 'waiting_approval')
  assert.equal(f.offices.snapshot(f.w).approvals.length, 0)
  assert.equal(f.offices.snapshot(f.other).approvals[0].id, first.req.id)
  assert.equal(record(first.req.id).connectionEpoch, model.epoch)
  assert.equal(record(first.req.id).requestId, '13')
  const ok = { commandId: uid(), runId: id, decision: 'approve' as const }
  assert.throws(() => ctl.decide(f.w, first.req.id, ok))
  assert.throws(() => ctl.decide(f.w, first.req.id, { ...ok, runId: read }))
  assert.equal(record(first.req.id).status, 'pending')
  assert.deepEqual(ctl.decide(f.other, first.req.id, ok), { id: first.req.id })
  assert.equal(await first.response, true)
  assert.equal(record(first.req.id).status, 'approved')
  assert.equal(f.job(id, f.other).status, 'running')
  assert.deepEqual(ctl.decide(f.other, first.req.id, ok), { id: first.req.id })
  assert.throws(() => ctl.decide(f.other, first.req.id, { ...ok, commandId: uid(), decision: 'decline' }))
  assert.throws(() => ctl.decide(f.w, first.req.id, ok))
  const second = model.ask(14)
  ctl.decide(f.other, second.req.id, { ...ok, commandId: uid(), decision: 'decline' })
  assert.equal(await second.response, false)
  assert.equal(record(second.req.id).status, 'declined')
  const third = model.ask(15, 100)
  assert.equal(await third.response, false)
  assert.equal(record(third.req.id).status, 'expired')
  assert.throws(() => ctl.decide(f.other, third.req.id, { ...ok, commandId: uid() }))
  const closed = model.ask(16)
  model.options.onApprovalClosed?.(closed.req.id)
  assert.equal(await closed.response, false)
  assert.equal(record(closed.req.id).status, 'expired')
  const invalid = model.ask(17)
  f.db.run('UPDATE approvals SET connection_epoch=? WHERE id=?', uid(), invalid.req.id)
  assert.throws(() => ctl.decide(f.other, invalid.req.id, { ...ok, commandId: uid() }))
  model.options.onApprovalClosed?.(invalid.req.id)
  assert.equal(await invalid.response, false)
  assert.equal(f.offices.snapshot(f.other).approvals.length, 0)
  reader.finish()
  model.finish('interrupted')
  await until(
    () => f.job(read).status === 'completed' && f.job(id, f.other).status === 'interrupted',
    'both terminals',
  )
  assert.equal(f.job(read).providerTurnId, 'turn_' + read)
  assert.ok(
    !JSON.stringify(f.offices.snapshot(f.w)).includes('thread_' + read),
    'private provider ids are not UI data',
  )
})

test('P06 追加送达和过期分别记录。重放失败请求不能误报成功或发送两次', async (t) => {
  const f = await setup(t)
  const id = f.draft().send()
  f.queue.kick()
  const model = await f.model(id)
  const send = (body: { commandId: string; text: string }) => f.queue.control.steer(f.w, id, body)
  const add = { commandId: uid(), text: '桌面端保持单行' }
  await send(add)
  await send(add)
  await assert.rejects(send({ ...add, text: '更改内容' }))
  const stale = { commandId: uid(), text: 'expired' }
  await assert.rejects(send(stale))
  await assert.rejects(send(stale))
  assert.deepEqual(model.inputs, [add.text, stale.text])
  model.finish()
  await until(() => f.job(id).status === 'completed', 'answer')
  await assert.rejects(send({ commandId: uid(), text: '迟到' }))
  assert.deepEqual(
    f.offices
      .snapshot(f.w)
      .events.filter((e) => e.type.startsWith('steer.'))
      .map((e) => e.type)
      .reverse(),
    ['steer.requested', 'steer.sent', 'steer.requested', 'steer.expired'],
  )
})

test('P08 启动后崩溃，重启将未结束运行置为待核对并保留座位，历史审批不会复活', async (t) => {
  const f = await setup(t)
  const lost = f.draft(0).send(),
    waiting = f.draft(0).send(),
    known = f.draft(1).send()
  const approval = uid()
  // Simulate durable rows left by a hard crash, without spawning a real model.
  f.db.transaction(() => {
    f.db.run("UPDATE runs SET status='starting',provider_thread_id='thread_only' WHERE id=?", lost)
    f.db.run(
      "UPDATE runs SET status='waiting_approval',provider_thread_id='known',provider_turn_id='turn' WHERE id=?",
      known,
    )
    f.db.run(
      "INSERT INTO approvals (id,run_id,connection_epoch,request_id,scope_json,status,expires_at) VALUES(?,?,?,'13','{}','pending',?)",
      approval,
      known,
      uid(),
      Date.now() + 60_000,
    )
  })
  await f.restart()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(f.job(lost).status, 'unknown')
  assert.equal(f.job(lost).providerThreadId, 'thread_only')
  assert.equal(f.job(lost).providerTurnId, null)
  assert.equal(f.job(known).status, 'unknown')
  assert.equal(f.job(waiting).status, 'queued')
  assert.equal(
    f.db.need<{ status: string }>('SELECT status FROM approvals WHERE id=?', approval).status,
    'expired',
  )
  assert.throws(() =>
    f.queue.control.decide(f.w, approval, { commandId: uid(), runId: known, decision: 'approve' }),
  )
  assert.throws(() => f.manage('archived'))
  await assert.rejects(f.queue.resolve(f.w, lost, { commandId: uid(), action: 'check' }))
  await assert.rejects(f.queue.resolve(f.w, lost, { commandId: uid(), action: 'release' }))
  assert.deepEqual(f.starts, [])
  const resolution = { commandId: uid(), action: 'release' as const, confirmed: true }
  assert.deepEqual(await f.queue.resolve(f.w, lost, resolution), { id: lost })
  assert.deepEqual(await f.queue.resolve(f.w, lost, resolution), { id: lost })
  assert.equal(f.job(lost).status, 'interrupted')
  const next = await f.model(waiting)
  assert.deepEqual(f.starts, [waiting])
  assert.equal(f.job(known).status, 'unknown')
  next.finish()
  await until(() => f.job(waiting).status === 'completed', 'queued successor')
})

test('P14 同工位按序派发，暂停时保留排队与执行，确认模型用量后才能继续', async (t) => {
  const f = await setup(t)
  const draft = f.draft()
  assert.throws(() => draft.send({ ...draft.body, confirmModel: false }))
  assert.throws(() => draft.send({ ...draft.body, employeeId: f.offices.team(f.other)[0].id }))
  const a = draft.send(),
    b = f.draft().send()
  assert.equal(draft.send(), a)
  f.queue.kick()
  const first = await f.model(a)
  assert.equal(f.job(b).status, 'queued')
  assert.deepEqual(f.starts, [a])
  f.manage('paused')
  assert.throws(() => f.draft().send())
  assert.throws(() => f.manage('archived'))
  first.finish()
  await until(() => f.job(a).status === 'completed', 'first result')
  assert.equal(f.job(b).status, 'queued')
  assert.equal(first.interrupted, 0)
  f.manage('active')
  const second = await f.model(b)
  assert.deepEqual(f.starts, [a, b])
  second.finish()
  await until(() => f.job(b).status === 'completed', 'second result')
})

test('P14 本机并行上限与单写者锁独立，释放一个工位只触发一轮派发', async (t) => {
  const f = await setup(t, true)
  f.db.transaction(() => f.offices.hire(f.w, '小舟', '设计师', f.db.office(f.w).version))
  const first = f.draft(0, f.other),
    second = f.draft(1, f.other)
  assert.throws(() => first.send({ ...first.body, confirmWrite: false }))
  const a = first.send(),
    b = second.send()
  const reads = [0, 1, 2, 3].map((i) => f.draft(i).send())
  for (let i = 0; i < 10; i++) f.queue.kick()
  const [writer, reader] = await Promise.all([f.model(a), f.model(reads[0]), f.model(reads[1])])
  assert.equal(f.starts.length, 3)
  assert.equal(f.job(b, f.other).status, 'queued')
  assert.equal(f.job(reads[2]).status, 'queued')
  reader.finish()
  await f.model(reads[2])
  assert.equal(f.starts.length, 4)
  assert.equal(f.job(b, f.other).status, 'queued')
  assert.equal(f.job(reads[3]).status, 'queued')
  writer.finish('failed')
  const next = await f.model(b)
  assert.equal(f.starts.length, 5)
  assert.equal(f.job(a, f.other).status, 'failed')
  assert.equal(f.job(reads[3]).status, 'queued')
  next.finish('interrupted')
  await f.model(reads[3])
  assert.equal(f.starts.length, 6)
  assert.equal(new Set(f.starts).size, f.starts.length)
  for (const id of reads) f.models.get(id)!.finish()
  await until(() => reads.every((id) => f.job(id).status === 'completed'), 'all reads')
})

test('P06 停止受理后等待终态。中止的排队任务不启动，迟到的成功不能覆盖取消', async (t) => {
  const f = await setup(t)
  const active = f.draft().send(),
    queued = f.draft().send()
  f.queue.kick()
  const model = await f.model(active)
  f.queue.interrupt(f.w, queued, { commandId: uid() })
  assert.equal(f.job(queued).status, 'interrupted')
  const command = { commandId: uid() }
  f.queue.interrupt(f.w, active, command)
  f.queue.interrupt(f.w, active, command)
  assert.equal(model.interrupted, 1)
  assert.equal(f.job(active).status, 'cancelling')
  assert.equal(f.job(active).endedAt, null)
  model.finish()
  await until(() => f.job(active).status === 'interrupted', 'confirmed cancellation')
  assert.deepEqual(f.starts, [active])
  assert.throws(() => f.queue.interrupt(f.w, active, { commandId: uid() }))
  assert.ok(!f.offices.snapshot(f.w).events.some((e) => e.type === 'run.completed'))
})

for (const action of ['interrupt', 'shutdown'] as const) {
  test(
    'P08 创建副本期间' + (action === 'shutdown' ? '关闭服务' : '请求停止') + '不能启动新模型会话',
    async (t) => {
      const f = await setup(t)
      const id = f.draft().send()
      const entered = deferred<void>(),
        resume = deferred<void>()
      const inspect = f.offices.inspect.bind(f.offices)
      f.offices.inspect = async (...args) => {
        entered.resolve()
        await resume.promise
        return inspect(...args)
      }
      f.queue.kick()
      await entered.promise
      const closing = action === 'shutdown' ? f.queue.close() : undefined
      if (action === 'interrupt') f.queue.interrupt(f.w, id, { commandId: uid() })
      resume.resolve()
      await until(
        () => !!f.job(id).endedAt || f.job(id).status === 'unknown' || f.starts.length > 0,
        'stopped before dispatch',
      )
      if (f.starts.length) f.models.get(id)?.dispose()
      await closing
      assert.deepEqual(f.starts, [])
      if (action === 'interrupt') assert.equal(f.job(id).status, 'interrupted')
    },
  )
}

test('P14 暂停中完成修改会保留验证交接，重新开放后校验补丁并汇总证据，不重跑模型', async (t) => {
  const f = await setup(t, true)
  const draft = f.draft(0, f.other),
    id = draft.send()
  f.queue.kick()
  const model = await f.model(id)
  assert.equal(model.options.write, true)
  f.manage('paused', f.other)
  appendFileSync(join(model.options.cwd, 'style.css'), '\nh1 { text-overflow: clip }\n')
  model.finish()
  await until(() => f.job(id, f.other).status === 'completed', 'paused writing')
  assert.equal(f.job(id, f.other).followup, 'verify')
  assert.equal(f.offices.snapshot(f.other).runs.length, 1)
  await f.restart()
  assert.equal(f.db.office(f.other).status, 'paused')
  assert.equal(f.job(id, f.other).followup, 'verify')
  f.manage('active', f.other)
  await until(() => f.db.task(f.other, draft.id).status === 'in_review', 'handoff after restart')
  const view = f.offices.snapshot(f.other)
  assert.deepEqual(
    view.runs.map((r) => r.mode),
    ['report', 'verify', 'write'],
  )
  assert.deepEqual(
    view.runs.map((r) => r.employeeId).reverse(),
    view.employees.map((p) => p.id),
  )
  assert.ok(view.runs.every((r) => r.status === 'completed'))
  assert.equal(f.job(id, f.other).followup, null)
  assert.deepEqual(
    view.checks.map((c) => [c.caseId, c.status]),
    [['rebuild', 'passed']],
  )
  assert.deepEqual(view.artifacts.map((a) => a.kind).sort(), ['patch', 'report'])
  assert.deepEqual(f.starts, [id])
})

test('离线重启不派发已授权的模型任务，仍允许取消队列', async (t) => {
  const f = await setup(t, true)
  const first = f.draft().send(),
    second = f.draft(0, f.other).send()
  await f.restart(false)
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(f.job(first).status, 'queued')
  assert.equal(f.job(second, f.other).status, 'queued')
  assert.equal(f.starts.length, 0)
  f.queue.interrupt(f.w, first, { commandId: uid() })
  assert.equal(f.job(first).status, 'interrupted')
})

test('项目决定只在明确勾选的模型任务中使用，排队期间变更后中止发送', async (t) => {
  const f = await setup(t)
  const employee = f.offices.team(f.w)[0].id
  const add = (employeeId: string | null, content: string) =>
    f.db.transaction(() => f.offices.memory.create(f.w, { commandId: uid(), employeeId, content }))
  const note = add(employee, '已确认的窄屏策略'),
    hidden = add(null, '不应默认发送的记录')
  const a = f.draft(),
    b = f.draft(),
    c = f.draft(1)
  const input = { ...a.body, notes: [{ id: note.id, version: 0 }] }
  assert.throws(() => c.send({ ...c.body, notes: input.notes }))
  const first = a.send(input)
  const waiting = b.send({ ...b.body, notes: input.notes })
  f.queue.kick()
  const m = await f.model(first)
  assert.match(m.options.prompt, /已确认的窄屏策略/)
  assert.doesNotMatch(m.options.prompt, /不应默认/)
  f.db.transaction(() =>
    f.offices.memory.update(f.w, note.id, { commandId: uid(), expectedVersion: 0, content: '新决定' }),
  )
  m.pending.resolve({ status: 'completed', text: '已确认的窄屏策略' })
  await until(() => f.job(waiting).status === 'failed', 'stale note blocked')
  assert.equal(f.starts.length, 1)
  const events = f.offices.snapshot(f.w).events
  assert.doesNotMatch(JSON.stringify(events), /已确认的窄屏策略|新决定|不应默认/)
  assert.ok(hidden.id)
})

test('不同仓库可同时进入写入态，同仓库依旧串行', async (t) => {
  const f = await setup(t, 'pair')
  const local = f.draft(0)
  const a = local.send({ ...local.body, mode: 'write', confirmWrite: true })
  const b = f.draft(0, f.other).send()
  const c = f.draft(1, f.other).send()
  f.queue.kick()
  const [first, second] = await Promise.all([f.model(a), f.model(b)])
  assert.equal(f.job(a).status, 'running')
  assert.equal(f.job(b, f.other).status, 'running')
  assert.equal(f.job(c, f.other).status, 'queued')
  first.finish('interrupted')
  second.finish('interrupted')
  const third = await f.model(c)
  third.finish('interrupted')
})
