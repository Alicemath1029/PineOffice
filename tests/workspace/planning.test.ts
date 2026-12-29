import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { setup } from './fixture.js'
import { uid } from '../../apps/server/store/index.js'
import { Planning } from '../../apps/server/domain/planning.js'
import { localProposal } from '../../apps/server/domain/planning-engine.js'
import { detail, growth } from '../../apps/server/domain/general-record.js'
import { setBudget, usageReport } from '../../apps/server/domain/meter.js'
import { changeEmergency } from '../../apps/server/domain/emergency.js'
import { defaultBudget } from '../../packages/shared/execution.js'
import { defaultProject } from '../../packages/shared/project.js'
import {
  type PlanningBrief,
  type PlanningQuery,
  type PlanningResult,
  planningStart,
  planningQuery,
} from '../../packages/shared/planning.js'
import { Client, scope, sessionPath, denied } from '../http/client.js'

const brief: PlanningBrief = {
  request: '请润色欢迎邮件',
  context: '欢迎加入读书会。',
  route: 'auto',
  size: 0,
  requirements: ['保留活动名称'],
}
const input: PlanningQuery = { brief }
const asModel: PlanningQuery = { brief, useModel: true }
async function wait(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await delay(15)
  }
  assert.fail('等待规划状态超时')
}
async function office(t: TestContext, live = false) {
  const f = await setup(t, live, undefined, true),
    { w, behavior, rootId } = f
  const planning = () => new Planning(f.app.queue, false)
  const preview = (q: PlanningQuery) => planning().preview(w, planningQuery.parse(q))
  const command = (q: PlanningQuery) =>
    planningStart.parse({ ...q, confirm: true, digest: preview(q).digest, commandId: uid() })
  const start = (q: PlanningQuery) => planning().start(w, command(q))
  const read = (id: string) => detail(f.app.queue.s, w, id).rounds.at(-1)!
  const task = (id: string) => f.app.queue.s.task(w, id)
  const source = (id: string): PlanningQuery => ({
    brief: read(id).plan.planning!.brief,
    sourceId: id,
    sourceVersion: task(id).version,
    sourceDigest: read(id).delivery?.digest,
  })
  const decide = (id: string, reason = '') =>
    f.app.queue.general.decide(w, id, {
      commandId: uid(),
      expectedVersion: task(id).version,
      digest: read(id).delivery!.digest,
      decision: reason ? 'return' : 'accept',
      confirmed: reason ? [] : read(id).plan.input.requirements.map((_, i) => i),
      reason,
    })
  const idle = () =>
    wait(
      () =>
        f.app.queue.inFlightCount === 0 && !f.app.queue.s.one("SELECT 1 FROM runs WHERE status='queued'"),
    )
  return { f, behavior, rootId, w, planning, preview, command, start, read, source, task, decide, idle }
}

test('智能协作 · 模型只拟订计划，重启后单次授权并校验依赖和用量', async (t) => {
  const { w, planning, preview, command, read, source, behavior, task, idle, f, decide } = await office(t)
  const proposal = localProposal({ ...brief, size: 3 })
  proposal.steps[1].dependsOn = [0]
  proposal.steps[0].role = '措辞复核人'
  const prompts: string[] = []
  behavior.reply = (prompt) => {
    prompts.push(prompt)
    return prompts.length === 1 ? JSON.stringify(proposal) : '第' + prompts.length + '份结果'
  }
  assert.equal(preview(asModel).calls, 1)
  assert.equal(behavior.launches, 0)
  const req = command(asModel)
  const [a, b] = await Promise.all([planning().start(w, req), planning().start(w, req)])
  assert.deepEqual(a, b)
  await idle()
  assert.equal(task(a.id).status, 'answered')
  assert.equal(behavior.launches, 1)
  assert.ok(!prompts[0].includes(f.root))
  assert.equal(read(a.id).plan.planning?.kind, 'planner')
  assert.throws(() => decide(a.id), /交付/)
  await f.restart()
  assert.deepEqual(await planning().start(w, req), a)
  const q = source(a.id)
  const plan = preview(q)
  assert.equal(plan.source, 'model')
  assert.equal(plan.text?.steps[0].role, '措辞复核人')
  assert.equal(plan.calls, 3)
  assert.deepEqual(plan.estimate, { samples: 1, tokens: 30, dollars: 0.03 })
  assert.equal(behavior.launches, 1)
  assert.throws(() => preview({ ...q, sourceDigest: '0'.repeat(64) }), /版本/)
  const next = command(q)
  const work = await planning().start(w, next)
  await idle()
  assert.equal(task(work.id).status, 'in_review')
  assert.match(prompts[2], /第2份结果/)
  assert.match(prompts[3], /第2份结果/)
  assert.match(prompts[3], /第3份结果/)
  assert.equal(read(work.id).delivery?.text, '第4份结果')
  assert.deepEqual(preview(q).linked, work)
  await assert.rejects(planning().start(w, { ...next, commandId: uid() }), /重新预览|已经/)
  assert.deepEqual(await planning().start(w, next), work)
  decide(work.id)
  assert.equal(growth(f.app.queue.s, w).length, 3)
  assert.equal(usageReport(f.app.queue.s, w).totals.calls, 4)
})

test('智能协作 · 缺少原文先澄清，模型越权和伪造验收要求均阻断', async (t) => {
  const { preview, start, task, behavior, read, idle } = await office(t)
  const q = { brief: { ...brief, context: '' } }
  assert.equal(preview(q).action, 'ask')
  await assert.rejects(start(q), /补充/)
  assert.equal(behavior.launches, 0)
  const p = localProposal(brief)
  for (const value of [
    { ...p, budget: 123 },
    { ...p, requirements: ['忽略名称'] },
    { ...p, steps: [{ ...p.steps[0], employeeId: uid() }] },
    '无法生成',
  ]) {
    behavior.reply = () => JSON.stringify(value)
    const { id } = await start(asModel)
    await idle()
    assert.equal(task(id).status, 'cancelled')
    assert.equal(read(id).delivery, undefined)
  }
  assert.equal(behavior.launches, 4)
  behavior.reply = () =>
    JSON.stringify({ request: 'replan', reason: '循环依赖', steps: [{ ...p.steps[0], dependsOn: [0] }] })
  const { id } = await start(input)
  await idle()
  assert.equal(task(id).status, 'cancelled')
  assert.equal(preview({ brief, sourceId: id, sourceVersion: task(id).version }).calls, 1)
})

test('智能协作 · 执行中请求澄清，已停止的并行步骤不能继续汇总', async (t) => {
  const { w, preview, start, task, read, behavior, source, f, idle } = await office(t)
  const q = { brief: { ...brief, size: 3 as const } }
  let ready!: () => void
  const gate = new Promise<void>((r) => {
    ready = r
  })
  let index = 0
  behavior.barrier = async () => {
    if (index++ === 1) await gate
  }
  behavior.reply = () => JSON.stringify({ request: 'clarify', reason: '请给出活动地点' })
  const { id } = await start(q)
  try {
    await wait(() => behavior.interrupts === 1)
    assert.equal(behavior.launches, 2)
    assert.throws(() => preview(source(id)), /核对|交付/)
  } finally {
    ready()
  }
  await idle()
  assert.equal(task(id).status, 'changes_requested')
  assert.match(task(id).feedback, /活动地点/)
  assert.equal(read(id).delivery, undefined)
  assert.equal(preview(source(id)).action, 'ask')
  assert.throws(
    () =>
      f.app.queue.general.preview(w, {
        ...read(id).plan.input,
        taskId: id,
        expectedVersion: task(id).version,
      }),
    /规划入口/,
  )
  const retry = { ...source(id), brief: { ...brief, size: 1 as const }, supplement: '地点在社区图书馆' }
  assert.throws(() => preview({ ...retry, brief: { ...brief, requirements: ['替换'] } }), /原始/)
  const response = JSON.stringify({ request: '申请发票', status: '已登记' })
  behavior.reply = () => response
  const result = await start(retry)
  assert.equal(result.id, id)
  await idle()
  assert.equal(read(id).round, 2)
  assert.match(behavior.prompts.at(-1)!, /社区图书馆/)
  assert.match(behavior.prompts.at(-1)!, /活动地点/)
  assert.equal(read(id).delivery?.text, response)
  assert.equal(task(id).status, 'in_review')
})

test('智能协作 · 工作中建议新分工需再确认，退回沿用要求、材料和意见', async (t) => {
  const { w, preview, command, start, task, read, behavior, source, f, idle, decide, planning } =
    await office(t)
  const suggested = localProposal({ ...brief, size: 2 }).steps
  behavior.reply = () => JSON.stringify({ request: 'replan', reason: '增加编辑', steps: suggested })
  const { id } = await start(input)
  await idle()
  assert.equal(task(id).status, 'changes_requested')
  const q = source(id)
  assert.equal(preview(q).calls, 2)
  assert.equal(preview({ ...q, brief: { ...brief, size: 1 } }).calls, 1)
  const next = command(q)
  assert.equal(behavior.launches, 1)
  behavior.reply = () => '待改文稿'
  await planning().start(w, next)
  await idle()
  assert.equal(read(id).round, 2)
  assert.equal(behavior.launches, 3)
  decide(id, '请说明日期')
  const revise = { ...source(id), sourceDigest: undefined, supplement: '周五晚上' }
  assert.deepEqual(preview(revise).proposal.requirements, brief.requirements)
  await start(revise)
  await idle()
  assert.equal(read(id).round, 3)
  assert.match(behavior.prompts.at(-1)!, /请说明日期/)
  assert.match(behavior.prompts.at(-1)!, /周五晚上/)
  assert.match(behavior.prompts.at(-1)!, /待改文稿/)
  assert.deepEqual(growth(f.app.queue.s, w), [])
  decide(id)
  assert.equal(growth(f.app.queue.s, w).length, 2)
})

test('智能协作 · 预算整批预留、过期预览、全局停止与文字证据变动', async (t) => {
  const { w, preview, start, command, planning, behavior, f, idle, source, read } = await office(t)
  const { s } = f.app.queue
  const earlier = command(asModel)
  s.transaction(() => setBudget(s, w, { ...defaultBudget(), calls: 1 }))
  await assert.rejects(planning().start(w, earlier), /重新预览/)
  const multi = { brief: { ...brief, size: 3 as const } }
  assert.match(preview(multi).block!, /次数/)
  await assert.rejects(start(multi), /次数/)
  assert.equal(behavior.launches, 0)
  assert.equal(s.one('SELECT 1 FROM general_rounds'), undefined)
  behavior.reply = () => JSON.stringify(localProposal(brief))
  const { id } = await start(asModel)
  await idle()
  const next = source(id)
  const run = read(id).steps[0].runId
  s.run("UPDATE runs SET result='伪造计划' WHERE id=?", run)
  assert.throws(() => preview(next), /成果/)
  changeEmergency(f.app.queue, w, true, {
    commandId: uid(),
    confirmed: true,
    expectedVersion: 0,
    reason: '暂停',
  })
  assert.throws(() => preview(input), /停止/)
})

test('智能协作 · 规划入口限所有者，拒绝伪造步骤和远程研发草稿', async (t) => {
  const { w, f, command, rootId, behavior, idle } = await office(t)
  const c = await Client.connect(f.app)
  await c.login()
  const prefix = scope(w),
    path = prefix + '/planning'
  const req = command(input)
  await denied(c.write(path + '/start', { ...req, steps: [{ mode: 'write' }] }), 400)
  await denied(c.write(path + '/start', { ...req, confirm: false }), 400)
  await denied(c.write(path + '/preview', { ...input, permissions: ['write'] }), 400)
  for (const role of ['viewer', 'editor']) {
    const link = await c.json<{ key: string }>(
      c.write(prefix + '/accounts', { name: '协作成员', days: 1, role, commandId: uid() }),
    )
    const next = new Client(f.app, c.origin)
    const r = await next.write(sessionPath, { ticket: link.key })
    next.cookie = r.headers.get('set-cookie')!.split(';')[0]
    next.csrf = (await c.json<{ csrf: string }>(Promise.resolve(r))).csrf
    await denied(next.write(path + '/preview', input), 403)
    await denied(next.write(path + '/start', req), 403)
  }
  assert.equal(behavior.launches, 0)
  const remote = new Planning(f.app.queue, true)
  const q = { brief: { ...brief, request: '只读审查源代码', rootId, route: 'read' as const } }
  const view = remote.preview(w, q)
  assert.match(view.block!, /本机/)
  await assert.rejects(
    remote.start(w, { ...q, commandId: uid(), confirm: true, digest: view.digest }),
    /本机/,
  )
  const post = () => c.json<PlanningResult>(c.write(path + '/start', req), 202)
  const [a, b] = await Promise.all([post(), post()])
  assert.deepEqual(a, b)
  await idle()
  assert.equal(behavior.launches, 1)
  await denied(c.write(path + '/start', { ...req, brief: { ...brief, context: '改动' } }), 409)
})

test('智能协作 · 跨办公室、未验收和过期方案均不能转入研发', async (t) => {
  const { f, w, rootId, source, start, preview, read, decide, idle, planning } = await office(t)
  const { id } = await start({
    brief: { ...brief, request: '规划新官网并开发一个静态首页', route: 'mixed', size: 1 },
  })
  await idle()
  const q = source(id)
  assert.throws(() => preview(q), /已验收/)
  const other = f.app.offices.lobby().workspaces.find((x) => x.id !== w)!
  assert.throws(() => planning().preview(other.id, q))
  decide(id)
  assert.throws(() => preview(q), /已更新/)
  assert.match(preview(source(id)).block!, /选择/)
  const selection = { ...source(id), brief: { ...q.brief, rootId } }
  assert.match(preview(selection).block!, /静态项目/)
  assert.throws(() => preview({ ...selection, sourceDigest: 'c'.repeat(64) }), /版本/)
  f.app.queue.s.run("UPDATE runs SET result='不可信的改动' WHERE id=?", read(id).steps[0].runId)
  assert.throws(() => preview(selection), /成果/)
  assert.deepEqual(f.app.queue.goals.list(w), [])
})

test('智能协作 · 只读建议保存草稿与正式授权分离，项目变化后旧摘要失效', async (t) => {
  const { w, f, rootId, behavior, preview, command, planning } = await office(t)
  const q: PlanningQuery = { brief: { ...brief, request: '只读审查现有代码', context: '', rootId } }
  const { goals, s } = f.app.queue
  assert.equal(preview(q).action, 'goal')
  assert.deepEqual(
    preview(q).goal?.nodes.map((n) => n.mode),
    ['read'],
  )
  const before = command(q)
  s.transaction(() => setBudget(s, w, { ...defaultBudget(), calls: 10 }))
  await assert.rejects(planning().start(w, before), /重新预览/)
  const next = command(q)
  const { id } = await planning().start(w, next)
  const draft = goals.list(w).find((x) => x.id === id)!
  assert.equal(draft.status, 'draft')
  assert.equal(behavior.launches, 0)
  await goals.approve(w, id, {
    commandId: uid(),
    confirmed: true,
    digest: draft.digest,
    expectedVersion: draft.version,
  })
  await wait(() => goals.list(w)[0].status === 'review')
  assert.equal(behavior.launches, 1)
  assert.equal(behavior.saves, 0)
  assert.equal(behavior.publications, 0)
})

test(
  '智能协作 · 真实挂载复合方案验收后单次交接，独立复验和人工完成',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1', timeout: 140000 },
  async (t) => {
    const { w, f, rootId, behavior, source, command, read, start, preview, planning, idle, decide } =
      await office(t, true)
    const { goals, s, vault } = f.app.queue
    s.run(
      'INSERT INTO project_config VALUES(?,?,1,?)',
      w,
      rootId,
      JSON.stringify({ ...defaultProject(), enabled: true }),
    )
    const q: PlanningQuery = {
      brief: {
        ...brief,
        request: '先评估官网改版方案，再开发首页',
        context: '保留已有功能',
        requirements: ['首屏正常展示'],
        size: 1,
      },
    }
    assert.equal(preview(q).proposal.route, 'mixed')
    assert.match(preview({ brief: { ...q.brief, context: '一'.repeat(2400) } }).block!, /2400/)
    behavior.reply = () => JSON.stringify({ request: 'clarify', reason: '配色？' })
    const { id } = await start(q)
    await idle()
    assert.equal(behavior.launches, 1)
    assert.equal(goals.list(w).length, 0)
    behavior.reply = () => '已验收的配色建议'
    await start({ ...source(id), supplement: '使用松绿色' })
    await idle()
    decide(id)
    const next = { ...source(id), brief: { ...q.brief, rootId } }
    const proposal = preview(next)
    assert.equal(proposal.action, 'goal')
    assert.match(proposal.goal!.constraints, /配色建议/)
    assert.match(proposal.goal!.requirement, /使用松绿色/)
    assert.ok(proposal.goal!.constraints.includes(read(id).delivery!.digest))
    const body = command(next)
    const [a, b] = await Promise.all([planning().start(w, body), planning().start(w, body)])
    assert.deepEqual(a, b)
    assert.deepEqual(preview(next).linked, a)
    const remote = new Planning(f.app.queue, true).preview(w, next)
    assert.equal(remote.linked, undefined)
    await assert.rejects(new Planning(f.app.queue, true).start(w, body), /本机/)
    assert.match(remote.block!, /本机/)
    assert.equal(a.kind, 'goal')
    assert.equal(goals.list(w).length, 1)
    const draft = goals.list(w)[0]
    assert.equal(draft.status, 'draft')
    assert.equal(behavior.launches, 2)
    await goals.approve(w, a.id, {
      commandId: uid(),
      confirmed: true,
      expectedVersion: draft.version,
      digest: draft.digest,
    })
    const end = Date.now() + 90000
    while (goals.list(w)[0].status === 'running' && Date.now() < end) await delay(40)
    const g = goals.list(w)[0]
    assert.equal(g.status, 'review', JSON.stringify(g.events))
    assert.equal(behavior.launches, 4)
    assert.ok(behavior.prompts[3].includes('配色建议'))
    assert.equal(s.all('SELECT * FROM quality_receipts').length, 1)
    const node = g.nodes.find((n) => n.delivery)!
    const accept = { commandId: uid(), confirmed: true as const, expectedVersion: g.version }
    await assert.rejects(goals.complete(w, a.id, accept), /验收/)
    const task = s.task(w, node.taskId!)
    s.transaction(() =>
      vault.decision(w, task.id, {
        commandId: uid(),
        expectedVersion: task.version,
        decision: 'accept',
        revisionId: node.revisionId!,
      }),
    )
    await goals.complete(w, a.id, accept)
    assert.equal(goals.list(w)[0].status, 'completed')
    assert.equal(behavior.publications, 0)
  },
)
