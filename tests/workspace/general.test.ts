import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import type { CodexOptions, CodexResult } from '../../apps/server/codex/index.js'
import { createApp } from '../../apps/server/http/app.js'
import { uid } from '../../apps/server/store/index.js'
import { changeEmergency } from '../../apps/server/domain/emergency.js'
import { setBudget, usageReport } from '../../apps/server/domain/meter.js'
import { detail, growth } from '../../apps/server/domain/general-record.js'
import { defaultBudget } from '../../packages/shared/execution.js'
import type { GeneralInput, GeneralPlan } from '../../packages/shared/general.js'
import { Client, scope } from '../http/client.js'
import { fixture } from './fixture.js'

const input: GeneralInput = {
  title: '策划线下读书会',
  details: '半天，八人，预算 300 元。',
  requirements: ['给出时间安排', '说明费用'],
  size: 0,
  format: 'plan',
}
const single: GeneralInput = { ...input, title: '润色欢迎邮件', size: 1, format: 'document' }
const result = (text: string): CodexResult => ({ status: 'completed', text })
async function wait(check: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (check()) return
    await delay(10)
  }
  assert.fail('未等到预期状态')
}
async function studio(t: TestContext, offline = false) {
  const root = mkdtempSync(join(tmpdir(), 'pine-general-test-'))
  const layer = fixture(root)
  const calls: { options: CodexOptions; finish: (r: CodexResult) => void; disconnect: () => void }[] = []
  let storageCalls = 0
  const open = () =>
    createApp({
      data: join(root, 'data'),
      codex: !offline,
      layerCall: async (...args) => {
        storageCalls++
        return layer.call(...args)
      },
      start(options) {
        let finish!: (r: CodexResult) => void
        let disconnect!: () => void
        const reply = new Promise<CodexResult>((resolve, reject) => {
          finish = resolve
          disconnect = () => reject(Error('执行器失联'))
        })
        options.onDispatch?.()
        options.onIdentity(uid(), uid())
        calls.push({ options, finish, disconnect })
        return {
          result: reply,
          async steer() {
            throw Error('禁止追加')
          },
          async interrupt() {
            finish({ status: 'interrupted', text: '已停止' })
          },
          dispose() {
            finish({ status: 'unknown', text: '执行状态待核对' })
          },
        }
      },
    })
  let app = await open()
  const { queue, offices } = app,
    s = queue.s
  const w = s.transaction(() => offices.create('行政办公室', [])).id
  t.after(async () => {
    try {
      await app.api.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  assert.deepEqual(offices.snapshot(w).roots, [])
  const count = storageCalls
  function command(value: GeneralInput = input) {
    return {
      input: value,
      confirm: true as const,
      commandId: uid(),
      digest: queue.general.preview(w, value).digest,
    }
  }
  return {
    w,
    s,
    queue,
    app,
    offices,
    calls,
    command,
    checkStorage() {
      assert.equal(storageCalls, count)
    },
    async restart() {
      await app.api.close()
      app = await open()
      return app
    },
  }
}

test('通用协作 · 无仓库并行分工、固定输入、逐项验收与重放', async (t) => {
  const { w, s, app, queue, offices, calls, checkStorage } = await studio(t)
  const client = await Client.connect(app)
  await client.login()
  const path = scope(w) + '/general'
  const plan = await client.json<GeneralPlan>(client.write(path + '/preview', input))
  assert.equal(plan.available, true)
  assert.deepEqual(
    plan.steps.map((p) => p.dependsOn),
    [[], [], [0, 1]],
  )
  const start = { input, commandId: uid(), digest: plan.digest, confirm: true }
  const post = () => client.json<{ id: string }>(client.write(path + '/start', start), 202)
  const [a, b] = await Promise.all([post(), post()])
  assert.deepEqual(a, b)
  const id = a.id
  await wait(() => calls.length === 2)
  assert.notEqual(calls[0].options.cwd, calls[1].options.cwd)
  for (const [i, { options }] of calls.entries()) {
    assert.deepEqual(readdirSync(options.cwd), [])
    assert.equal(options.write, false)
    assert.equal(options.textOnly, true)
    assert.deepEqual(options.tools, ['read'])
    assert.equal(options.resume, undefined)
    assert.ok(options.prompt.includes(plan.steps[i].role))
    assert.doesNotMatch(options.prompt, /当前仓库|修改副本|测试工程师|开发工程师|交付专员/)
    assert.equal(
      await options.onApproval({
        kind: 'command',
        requestId: '1',
        id: uid(),
        connectionEpoch: uid(),
        summary: '额外操作',
        expiresAt: Date.now() + 30000,
      }),
      false,
    )
  }
  const first = detail(s, w, id).rounds[0].steps[0].runId
  await assert.rejects(queue.control.steer(w, first, { commandId: uid(), text: '追加' }), /变更/)
  calls[1].finish(result('费用上限三百'))
  await wait(() => queue.inFlightCount === 1)
  assert.equal(calls.length, 2)
  calls[0].finish(result('下午两点集合'))
  await wait(() => calls.length === 3)
  assert.match(calls[2].options.prompt, /下午两点集合/)
  assert.match(calls[2].options.prompt, /费用上限三百/)
  calls[2].finish(result('14 点开始，总费用 240 元。'))
  await wait(() => queue.inFlightCount === 0)
  const d = detail(s, w, id).rounds[0].delivery!
  assert.equal(d.text, '14 点开始，总费用 240 元。')
  assert.deepEqual(growth(s, w), [])
  assert.equal(usageReport(s, w).totals.calls, 3)
  assert.equal(s.task(w, id).currentRevisionId, null)
  assert.ok(calls.every((x) => !existsSync(x.options.cwd)))
  assert.equal(
    offices.snapshot(w).runs.filter((r) => r.role && r.mode === 'general' && r.rootId === null).length,
    3,
  )
  const receipt = {
    commandId: uid(),
    expectedVersion: s.task(w, id).version,
    digest: d.digest,
    decision: 'accept' as const,
    confirmed: [0, 1],
    reason: '',
  }
  for (const confirmed of [[], [0], [0, 0], [1, 2]])
    assert.throws(() => queue.general.decide(w, id, { ...receipt, confirmed }), /逐项/)
  assert.throws(() => queue.general.decide(w, id, { ...receipt, digest: 'a'.repeat(64) }), /交付/)
  queue.general.decide(w, id, receipt)
  queue.general.decide(w, id, receipt)
  assert.equal(s.task(w, id).status, 'accepted')
  assert.equal(growth(s, w).length, 3)
  assert.equal((await client.get(path + '/' + id + '/' + d.digest + '/download')).status, 200)
  const other = app.offices.lobby().workspaces.find((x) => x.id !== w)!
  assert.equal((await client.get(scope(other.id) + '/general/' + id)).status, 404)
  assert.equal(
    (await client.get(scope(other.id) + '/general/' + id + '/' + d.digest + '/download')).status,
    404,
  )
  assert.equal(
    (await client.write(path + '/start', { ...start, input: { ...input, title: '修改' } })).status,
    409,
  )
  checkStorage()
})

test('通用协作 · 返工保留材料，旧版、跨工作流和篡改结果无法通过', async (t) => {
  const { w, s, queue, calls, command } = await studio(t)
  const g = queue.general
  const { id } = g.start(w, command(single))
  queue.kick()
  await wait(() => calls.length === 1)
  calls[0].finish(result('上一版成果'))
  await wait(() => s.task(w, id).status === 'in_review')
  const before = detail(s, w, id).rounds[0].delivery!
  const decision = {
    commandId: uid(),
    expectedVersion: s.task(w, id).version,
    digest: before.digest,
    confirmed: [],
    decision: 'return' as const,
    reason: '补充主持人',
  }
  g.decide(w, id, decision)
  assert.throws(() => queue.dispatch(w, id, {} as never), /通用工单/)
  const retry = { taskId: id, expectedVersion: s.task(w, id).version }
  assert.throws(() => g.preview(w, { ...single, ...retry, requirements: ['减少要求'] }), /保留原需求/)
  const plan = g.preview(w, { ...single, ...retry })
  g.start(w, { ...retry, input: single, commandId: uid(), confirm: true, digest: plan.digest })
  queue.kick()
  await wait(() => calls.length === 2)
  assert.match(calls[1].options.prompt, /补充主持人/)
  assert.match(calls[1].options.prompt, /上一版成果/)
  calls[1].finish(result('本轮主持人为小张'))
  await wait(() => s.task(w, id).status === 'in_review')
  const rounds = detail(s, w, id).rounds
  assert.equal(rounds.length, 2)
  const accept = {
    ...decision,
    commandId: uid(),
    decision: 'accept' as const,
    expectedVersion: s.task(w, id).version,
    confirmed: [0, 1],
  }
  assert.throws(() => g.decide(w, id, accept), /交付/)
  s.run("UPDATE runs SET result='不同内容' WHERE id=?", rounds[1].steps[0].runId)
  assert.throws(() => g.decide(w, id, { ...accept, digest: rounds[1].delivery!.digest }), /成果/)
  assert.deepEqual(growth(s, w), [])
})

test('通用协作 · 预算整批预留、策略漂移与离线拒绝', async (t) => {
  const { w, s, queue, calls, command } = await studio(t)
  const old = command()
  s.transaction(() => setBudget(s, w, { ...defaultBudget(), calls: 2 }))
  assert.throws(() => queue.general.start(w, old), /重新预览/)
  assert.throws(() => queue.general.start(w, command()), /上限/)
  assert.equal(s.one('SELECT 1 FROM general_rounds'), undefined)
  assert.equal(s.one('SELECT 1 FROM model_runs'), undefined)
  const { id } = queue.general.start(w, command(single))
  s.transaction(() => setBudget(s, w, { ...defaultBudget(), version: 1, calls: 1 }))
  queue.kick()
  await wait(() => s.task(w, id).status === 'cancelled')
  assert.equal(calls.length, 0)
  const off = await studio(t, true)
  assert.equal(off.queue.general.preview(off.w, input).available, false)
  assert.throws(() => off.queue.general.start(off.w, off.command()), /不足/)
})

test('通用协作 · 成员失败、整轮取消和紧急停止都阻断汇总', async (t) => {
  for (const action of ['failed', 'cancel', 'emergency']) {
    const { w, s, queue, calls, command } = await studio(t)
    const { id } = queue.general.start(w, command())
    queue.kick()
    await wait(() => calls.length === 2)
    if (action === 'failed') calls[0].finish({ status: 'failed', text: '缺失材料' })
    else if (action === 'cancel')
      queue.interrupt(w, detail(s, w, id).rounds[0].steps[0].runId, { commandId: uid() })
    else
      changeEmergency(queue, w, true, {
        expectedVersion: 0,
        reason: '人工暂停',
        confirmed: true,
        commandId: uid(),
      })
    await wait(() => queue.inFlightCount === 0)
    assert.equal(calls.length, 2)
    assert.equal(s.task(w, id).status, 'cancelled')
    assert.equal(detail(s, w, id).rounds[0].delivery, undefined)
    assert.equal(s.one("SELECT 1 FROM runs WHERE status='queued'"), undefined)
    if (action === 'emergency') assert.throws(() => command(), /停止/)
  }
})

test('通用协作 · 重启后在途结果转人工核对，禁止重放和沿用旧授权', async (t) => {
  const { w, s, queue, calls, command, restart } = await studio(t)
  const start = command()
  const { id } = queue.general.start(w, start)
  const first = detail(s, w, id).rounds[0].steps[0].runId
  s.run("UPDATE runs SET status='starting' WHERE id=?", first)
  const fresh = await restart()
  const store = fresh.queue.s
  assert.equal(store.job(w, first).status, 'unknown')
  assert.equal(fresh.queue.general.start(w, start).id, id)
  await assert.rejects(
    fresh.queue.resolve(w, first, { action: 'release', confirmed: false, commandId: uid() }),
    /确认/,
  )
  await fresh.queue.resolve(w, first, { action: 'release', confirmed: true, commandId: uid() })
  assert.equal(store.task(w, id).status, 'cancelled')
  assert.equal(calls.length, 0)
})

test('通用协作 · 已派发后失联须人工核对，停止和用量限制阻断迟到回复', async (t) => {
  for (const action of ['disconnect', 'cancel', 'tokens']) {
    const { w, s, queue, command, calls } = await studio(t)
    if (action === 'tokens') s.transaction(() => setBudget(s, w, { ...defaultBudget(), perRunTokens: 20 }))
    const { id } = queue.general.start(w, command(single))
    queue.kick()
    await wait(() => calls.length === 1)
    const run = detail(s, w, id).rounds[0].steps[0].runId
    const call = calls[0]
    if (action === 'disconnect') call.disconnect()
    else {
      // Deliver the provider reply before its handler observes the stop request.
      call.finish(result('已经发出的回复'))
      if (action === 'tokens') call.options.onUsage?.({ input: 16, output: 6, cached: 0 })
      else queue.interrupt(w, run, { commandId: uid() })
    }
    await wait(() => queue.inFlightCount === 0)
    if (action === 'disconnect') {
      assert.equal(s.job(w, run).status, 'unknown')
      assert.throws(
        () => queue.general.preview(w, { ...single, taskId: id, expectedVersion: s.task(w, id).version }),
        /未核对/,
      )
      await queue.resolve(w, run, { action: 'release', confirmed: true, commandId: uid() })
    } else assert.equal(s.job(w, run).status, 'interrupted')
    assert.equal(s.task(w, id).status, 'cancelled')
    assert.equal(detail(s, w, id).rounds[0].delivery, undefined)
    assert.equal(usageReport(s, w).totals.calls, 1)
    assert.equal(calls.length, 1)
  }
})

test('通用协作 · 锁定步骤和材料，前序结果异常时禁止发起汇总', async (t) => {
  const { w, s, queue, command, calls } = await studio(t)
  const { id } = queue.general.start(w, command())
  queue.kick()
  await wait(() => calls.length === 2)
  const run = detail(s, w, id).rounds[0].steps[0].runId
  calls[0].finish(result('原始材料'))
  await wait(() => s.job(w, run).status === 'completed')
  for (const set of ["role='替换'", "depends_json='[2]'", "inputs_json='[0]'", 'output_digest=NULL'])
    assert.throws(() => s.run('UPDATE general_steps SET ' + set + ' WHERE run_id=?', run), /immutable/)
  assert.throws(() => s.run('DELETE FROM general_steps WHERE run_id=?', run), /retained/)
  assert.throws(() => s.run('DELETE FROM general_rounds WHERE task_id=?', id), /retained/)
  s.run("UPDATE runs SET result='被修改的材料' WHERE id=?", run)
  calls[1].finish(result('第二份材料'))
  await wait(() => queue.inFlightCount === 0)
  assert.equal(s.task(w, id).status, 'cancelled')
  assert.equal(calls.length, 2)
  assert.equal(detail(s, w, id).rounds[0].delivery, undefined)
})
