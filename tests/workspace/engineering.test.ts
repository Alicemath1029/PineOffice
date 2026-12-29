import assert from 'node:assert/strict'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { setup } from './fixture.js'
import { Client, denied, scope } from '../http/client.js'
import { uid } from '../../apps/server/store/index.js'
import { projectConfig } from '../../apps/server/checkout/project.js'
import { detail } from '../../apps/server/domain/general-record.js'
import { setIsolation } from '../../apps/server/domain/isolation.js'
import { Planning } from '../../apps/server/domain/planning.js'
import { localProposal } from '../../apps/server/domain/planning-engine.js'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { defaultProject, type EngineeringConfig } from '../../packages/shared/project.js'
import { planningQuery, planningStart, type PlanningQuery } from '../../packages/shared/planning.js'
import { repositorySummary } from '../../packages/shared/repository.js'

// Real owner commands, SQLite and scheduler. The fixture supplies LayerFS
// and model responses. Saving these drafts never starts an image.
const engineering: EngineeringConfig = {
  image: 'sha256:' + 'a'.repeat(64),
  digest: 'b'.repeat(64),
  checks: ['typecheck', 'build', 'test'],
}

async function studio(t: TestContext) {
  const f = await setup(t, false, undefined, true)
  const { rootId, w } = f
  const { base } = (await f.app.offices.inspect(w, rootId, false)).info
  const path = scope(w) + '/roots/' + rootId + '/preview'
  const save = {
    config: { ...defaultProject(), enabled: true, pages: [], engineering },
    expectedBase: base,
    confirmContainer: true,
    commandId: uid(),
  }
  const connect = async () => {
    const c = await Client.connect(f.app)
    await c.login()
    return c
  }
  const query: PlanningQuery = {
    brief: {
      request: '修改 index.html 首页文案，并补充测试',
      context: '',
      route: 'write',
      rootId,
      size: 1,
      requirements: ['保留现有导航'],
    },
    inspectRepository: true,
  }
  const planning = new Planning(f.app.queue, false)
  const preview = (q: PlanningQuery) => planning.previewWithRepository(w, planningQuery.parse(q))
  const command = async (q: PlanningQuery) => {
    const view = await preview(q)
    assert.equal(view.block, undefined)
    return planningStart.parse({ ...q, commandId: uid(), confirm: true, digest: view.digest })
  }
  return { f, rootId, w, base, path, save, connect, query, planning, preview, command }
}

test('工程配置 · 启用、预览和撤回均需本机核对基线与隔离授权', async (t) => {
  const { f, w, path, rootId, save, connect, query } = await studio(t)
  const c = await connect()
  const config = () => projectConfig(f.app.queue.s, w, rootId)
  const stale = '32' + 'c'.repeat(64)
  await denied(c.write(path, { ...save, expectedBase: undefined }), 409)
  await denied(c.write(path, { ...save, expectedBase: stale }), 409)
  await denied(c.write(path, { ...save, confirmContainer: false }), 409)
  await denied(c.write(path + '/run', { ...save, confirmContainer: false }), 409)
  await denied(c.write(path + '/run', { ...save, expectedBase: stale }), 409)
  assert.equal(config().version, 0)
  assert.equal(f.app.queue.s.one('SELECT 1 FROM project_preview'), undefined)
  await c.json(c.write(path, save))
  await c.json(c.write(path, save))
  assert.deepEqual(config(), { ...save.config, version: 1 })
  const replace = { ...save, commandId: uid(), config: { ...defaultProject(), version: 1 } }
  await denied(c.write(path, { ...replace, confirmContainer: false }), 409)
  await denied(c.write(path, { ...replace, expectedBase: undefined }), 409)
  await denied(c.write(path, { ...replace, expectedBase: stale }), 409)
  assert.deepEqual(config().engineering, engineering)

  const origin = 'https://pine.invalid'
  await f.restart(undefined, origin)
  const { api, ticket } = f.app
  const host = new URL(origin).host
  const login = await api.inject({
    method: 'POST',
    url: '/api/session',
    headers: { origin, host },
    payload: { ticket },
  })
  assert.equal(login.statusCode, 200)
  const headers = {
    origin,
    host,
    cookie: login.headers['set-cookie']!.toString().split(';')[0],
    'x-pine-csrf': login.json().csrf,
  }
  const remote = (url: string, payload: object) => api.inject({ method: 'POST', url, headers, payload })
  assert.equal((await api.inject({ url: path, headers })).statusCode, 200)
  assert.equal((await remote(path, save)).statusCode, 403)
  assert.equal((await remote(path, replace)).statusCode, 403)
  assert.equal(
    (await remote(path + '/run', { ...save, config: config(), commandId: uid() })).statusCode,
    403,
  )
  assert.equal((await remote(scope(w) + '/planning/preview', query)).statusCode, 403)
  assert.deepEqual(config().engineering, engineering)
  await f.restart()
  const local = await connect()
  await local.json(local.write(path, replace))
  assert.equal(config().engineering, undefined)
  assert.equal(config().version, 2)
})

test('仓库索引 · 同号并发合并，基线推进后阻止旧确认并保留已完成命令的回执', async (t) => {
  const { f, w, base, query, planning, preview, command } = await studio(t)
  const { body } = await f.run()
  const read: PlanningQuery = {
    ...query,
    brief: { ...query.brief, route: 'read', request: '只读分析 index.html' },
  }
  writeFileSync(join(f.root, 'uncommitted.ts'), 'export const privateDraft = true')
  await assert.rejects(preview({ ...read, brief: { ...read.brief, rootId: undefined } }), /普通项目/)
  const view = await preview(read)
  assert.equal(view.repositoryBase, base)
  assert.ok(view.repository)
  assert.equal(view.goal?.repository?.digest, view.repository.digest)
  assert.equal(view.goal?.repository?.summary, repositorySummary(view.repository))
  assert.doesNotMatch(JSON.stringify(view), /uncommitted|privateDraft|\.env/)
  assert.ok(!JSON.stringify(view).includes(f.root))
  const request = await command(read)
  await f.app.offices.withRoots(w, [f.rootId], async () => {
    await assert.rejects(preview(read), /版本或预览操作/)
    await assert.rejects(planning.start(w, request), /版本或预览操作/)
  })
  assert.equal(f.app.queue.goals.list(w).length, 0)
  const first = planning.start(w, request)
  const retry = planning.start(w, request)
  await assert.rejects(planning.start(w, { ...request, digest: 'f'.repeat(64) }), /编号/)
  const [a, b] = await Promise.all([first, retry])
  assert.deepEqual(a, b)
  const { goals } = f.app.queue
  assert.equal(goals.list(w).length, 1)
  const draft = goals.list(w)[0]
  assert.equal(draft.status, 'draft')
  assert.deepEqual(draft.plan.repository, view.goal?.repository)
  await f.releases.publish(w, body)
  assert.notEqual((await preview(read)).repositoryBase, base)
  await assert.rejects(planning.start(w, { ...request, commandId: uid() }), /重新预览|基线/)
  await assert.rejects(
    goals.approve(w, draft.id, {
      commandId: uid(),
      expectedVersion: draft.version,
      digest: draft.digest,
      confirmed: true,
    }),
    /基线|版本|变化/,
  )
  assert.equal(goals.list(w).length, 1)
  assert.equal(goals.list(w)[0].status, 'draft')
  assert.ok(!readdirSync(f.app.queue.s.data).some((name) => name.startsWith('inspect-')))
  await f.restart()
  const restored = new Planning(f.app.queue, false)
  assert.deepEqual(await restored.start(w, request), a)
  await assert.rejects(new Planning(f.app.queue, true).start(w, request), /本机/)
  await assert.rejects(restored.start(w, { ...request, digest: 'e'.repeat(64) }), /编号/)
  assert.equal(f.app.queue.goals.list(w).length, 1)
  assert.equal(f.behavior.launches, 1)
})

test('工程规划 · 索引只能由规划器生成，编辑不得替换来源或撤掉独立审查', async (t) => {
  const { f, w, path, save, connect, query, planning, preview, command } = await studio(t)
  const { goals, s } = f.app.queue
  const c = await connect()
  await c.json(c.write(path, save))
  assert.match((await preview({ brief: query.brief })).block!, /读取仓库/)
  assert.match((await preview(query)).block!, /容器/)
  s.transaction(() => setIsolation(s, w, { ...defaultIsolation(), ai: 'container' }))
  const { id } = await planning.start(w, await command(query))
  const draft = goals.list(w)[0]
  assert.equal(draft.id, id)
  assert.equal(draft.status, 'draft')
  assert.deepEqual(draft.engineering, engineering)
  assert.deepEqual(draft.checks, [
    'snapshot',
    'engineering.typecheck',
    'engineering.build',
    'engineering.test',
  ])
  const plan = draft.plan
  const { repository, nodes } = plan
  assert.ok(repository)
  assert.equal(nodes.length, 5)
  assert.deepEqual(
    nodes.map((n) => n.writeScope),
    [undefined, 'source', 'tests', undefined, undefined],
  )
  assert.notEqual(nodes[1].employeeId, nodes[2].employeeId)
  assert.equal(nodes.at(-1)?.review, true)
  assert.ok(nodes.filter((n) => n.mode === 'write').every((n) => n.employeeId !== nodes.at(-1)?.employeeId))
  await assert.rejects(goals.save(w, { commandId: uid(), plan }), /索引/)
  const revise = (changes: Partial<typeof plan>) =>
    goals.save(
      w,
      { commandId: uid(), plan: { ...plan, ...changes }, expectedVersion: goals.list(w)[0].version },
      id,
    )
  await assert.rejects(revise({ rootId: uid() }), /索引/)
  await assert.rejects(revise({ repository: { ...repository, summary: '替换索引摘要' } }), /索引/)
  await assert.rejects(revise({ repository: { ...repository, digest: '0'.repeat(64) } }), /索引/)
  const requirement = '调整首页主标题'
  await assert.rejects(revise({ requirement }), /索引/)
  await assert.rejects(revise({ nodes: nodes.slice(0, -1), repository: undefined }), /独立审查/)
  assert.equal(goals.list(w)[0].generation, 1)
  await revise({ title: '首页交付计划' })
  assert.deepEqual(goals.list(w)[0].plan.repository, repository)
  await revise({ requirement, repository: undefined })
  assert.equal(goals.list(w)[0].plan.repository, undefined)
  assert.equal(goals.list(w)[0].generation, 3)
  assert.equal(f.behavior.launches, 0)
})

test('工程规划 · 启用新增 Node 测试后在固定实现上补测并独立审查', async (t) => {
  const { f, w, path, save, connect, query, planning, command } = await studio(t)
  const { s, goals } = f.app.queue
  const c = await connect()
  const enabled = { ...engineering, includeNewTests: true }
  await c.json(c.write(path, { ...save, config: { ...save.config, engineering: enabled } }))
  s.transaction(() => setIsolation(s, w, { ...defaultIsolation(), ai: 'container' }))
  const { id } = await planning.start(w, await command(query))
  const draft = goals.current(w, id)
  assert.equal(draft.status, 'draft')
  assert.deepEqual(draft.engineering, enabled)
  const { nodes } = draft.plan
  const [read, impl, tests, review] = nodes
  assert.equal(nodes.length, 4)
  assert.deepEqual(
    nodes.map((n) => n.writeScope),
    [undefined, 'source', 'tests', undefined],
  )
  assert.deepEqual(impl.dependsOn, [read.key])
  assert.deepEqual(tests.dependsOn, [impl.key])
  assert.deepEqual(review.dependsOn, [tests.key])
  assert.equal(review.review, true)
  assert.equal(new Set([impl.employeeId, tests.employeeId, review.employeeId]).size, 3)
  assert.equal(f.behavior.launches, 0)
})

test('索引交接 · 模型拟案、文字返工和已验收方案只关联同一项目与基线', async (t) => {
  const { f, w, rootId, connect, path, save, query, planning, preview, command } = await studio(t)
  const { queue } = f.app
  const { s, general, goals } = queue
  const c = await connect()
  await c.json(c.write(path, { ...save, config: { ...defaultProject(), enabled: true } }))
  const mixed: PlanningQuery = {
    ...query,
    useModel: true,
    brief: { ...query.brief, request: '先评估首页布局，再开发 index.html', route: 'mixed' },
  }
  const proposal = localProposal(mixed.brief)
  const replies = [
    JSON.stringify(proposal),
    JSON.stringify({ request: 'clarify', reason: '请确认配色' }),
    '方案采用松绿色',
  ]
  f.behavior.reply = () => replies.shift() ?? assert.fail('未授权的额外调用')
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      if (queue.inFlightCount === 0 && !s.one("SELECT 1 FROM runs WHERE status='queued'")) return
      await delay(15)
    }
    assert.fail('等待规划工单完成超时')
  }
  const read = (id: string) => detail(s, w, id).rounds.at(-1)!
  const source = (id: string): PlanningQuery => ({
    brief: read(id).plan.planning!.brief,
    sourceId: id,
    sourceVersion: s.task(w, id).version,
    sourceDigest: read(id).delivery?.digest,
  })
  const switchProject = (q: PlanningQuery) => preview({ ...q, brief: { ...q.brief, rootId: uid() } })
  const request = await command(mixed)
  const [planner, retry] = await Promise.all([planning.start(w, request), planning.start(w, request)])
  await assert.rejects(new Planning(f.app.queue, true).start(w, request), /本机/)
  assert.deepEqual(planner, retry)
  await idle()
  assert.equal(f.behavior.launches, 1)
  const repository = read(planner.id).plan.planning!.repository
  assert.ok(repository)
  assert.ok(f.behavior.prompts[0].includes(JSON.stringify(repository.summary)))
  assert.ok(!f.behavior.prompts[0].includes(f.root))
  const suggestion = source(planner.id)
  await assert.rejects(switchProject(suggestion), /项目/)
  await assert.rejects(preview(suggestion), /重新读取/)
  const work = await planning.start(w, await command({ ...suggestion, inspectRepository: true }))
  await idle()
  assert.equal(s.task(w, work.id).status, 'changes_requested')
  assert.deepEqual(read(work.id).plan.planning?.repository, repository)
  const revision = { ...source(work.id), supplement: '采用松绿色' }
  await assert.rejects(switchProject(revision), /项目/)
  await planning.start(w, await command(revision))
  await idle()
  assert.deepEqual(read(work.id).plan.planning?.repository, repository)
  const round = read(work.id)
  general.decide(w, work.id, {
    commandId: uid(),
    expectedVersion: s.task(w, work.id).version,
    digest: round.delivery!.digest,
    decision: 'accept',
    confirmed: round.plan.input.requirements.map((_, i) => i),
    reason: '',
  })
  const handoff = source(work.id)
  await assert.rejects(switchProject(handoff), /项目/)
  await assert.rejects(preview(handoff), /重新读取/)
  const transfer = await command({ ...handoff, inspectRepository: true })
  const draft = await planning.start(w, transfer)
  assert.deepEqual(await planning.start(w, transfer), draft)
  assert.equal(draft.kind, 'goal')
  assert.equal(goals.list(w).length, 1)
  const goal = goals.list(w)[0]
  assert.equal(goal.status, 'draft')
  assert.deepEqual(goal.plan.repository, { ...repository, rootId })
  assert.match(goal.plan.requirement, /松绿色/)
  assert.equal(f.behavior.launches, 3)
  assert.equal(f.state.publications, 0)
})
