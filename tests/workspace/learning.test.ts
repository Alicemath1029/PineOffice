import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { defaultLimits } from '../../packages/shared/goals.js'
import { defaultProject } from '../../packages/shared/project.js'
import type { LearningProposal } from '../../packages/shared/learning.js'
import { changeEmergency } from '../../apps/server/domain/emergency.js'
import { compareFailures, offlineReview } from '../../apps/server/domain/learning-review.js'
import { uid } from '../../apps/server/store/index.js'
import { Client, denied, scope, sessionPath } from '../http/client.js'
import { setup } from './fixture.js'

const decision = (p: LearningProposal) => ({
  commandId: uid(),
  expectedVersion: p.version,
  confirmed: true as const,
  digest: p.digest,
  reason: '已复核完整检查清单',
})
async function project(t: TestContext, live = false) {
  const f = await setup(t, live, undefined, true)
  const { w, rootId } = f
  const { s, learning } = f.app.queue
  const config = {
    ...defaultProject(),
    enabled: true,
    pages: [{ route: '/', selector: 'h1', text: 'ready', noOverflow: true }],
  }
  s.run('INSERT INTO project_config VALUES(?,?,1,?)', w, rootId, JSON.stringify(config))
  const state = (id: string) => f.app.queue.learning.list(w).proposals.find((p) => p.id === id)!
  const propose = () => state(learning.propose(w, { commandId: uid(), rootId }).id)
  async function run(failure: 'mobile' | 'desktop' | 'none' = 'mobile', task?: string) {
    const css =
      failure === 'none'
        ? ''
        : `@media (${failure === 'mobile' ? 'max' : 'min'}-width:700px){h1{display:none}}`
    f.behavior.barrier = async (cwd) =>
      writeFileSync(
        join(cwd, 'index.html'),
        '<!doctype html><meta name="viewport" content="width=device-width"><style>' +
          css +
          '</style><h1>ready</h1>',
      )
    return f.run(task, failure === 'none' ? 'accept' : 'return', 0, undefined, undefined, 1)
  }
  const order = (revision: string) =>
    s
      .all<{ caseId: string }>(
        `SELECT c.case_id FROM checks c JOIN quality_receipts q ON q.suite_id=c.run_id
    WHERE q.revision_id=? ORDER BY c.rowid`,
        revision,
      )
      .map((r) => r.caseId)
  const pair = async () => {
    const a = await run(),
      b = await run()
    const p = propose()
    assert.equal(p.status, 'proposed', JSON.stringify(p))
    assert.deepEqual(
      p.evidence.map((e) => e.taskId),
      [a.id, b.id],
    )
    return p
  }
  return { f, w, rootId, s, learning, state, propose, run, order, pair }
}

test('策略改进 · 时间留出拒绝退化或没有收益，跨页面比较首次失败', () => {
  const rows = (...items: ('improved' | 'neutral' | 'regressed')[]) =>
    offlineReview(items.map((outcome) => ({ outcome, rework: 0 })))
  assert.equal(rows('improved').passed, false)
  assert.equal(rows('neutral', 'improved').passed, false)
  assert.equal(rows('improved', 'neutral').passed, false)
  assert.equal(rows('improved', 'improved', 'improved', 'regressed').passed, false)
  assert.equal(rows('improved', 'improved').passed, true)
  const pages = ['snapshot', 'desktop', 'mobile', 'page2.desktop', 'page2.mobile']
  assert.equal(compareFailures(pages, ['page2.mobile']), 'improved')
  assert.equal(compareFailures(pages, ['page2.mobile', 'desktop']), 'regressed')
  assert.equal(compareFailures(pages, ['desktop', 'mobile']), 'neutral')
  assert.equal(compareFailures(pages, []), 'neutral')
})

test(
  'LayerFS · 真实挂载 · 策略试用保留完整检查、独立采纳、退化自动回退',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1', timeout: 150000 },
  async (t) => {
    const { f, w, run, s, learning, order, pair, state } = await project(t, true)
    const p = await pair()
    const trial = { ...decision(p), limit: 1 }
    assert.throws(() => learning.decide(w, p.id, 'adopt', decision(p)))
    learning.decide(w, p.id, 'trial', trial)
    const used = await run()
    const test = state(p.id)
    assert.equal(test.status, 'ready', JSON.stringify(test))
    assert.equal(test.uses.length, 1)
    assert.deepEqual(order(used.body.revisionId), ['snapshot', 'mobile', 'desktop'])
    assert.equal(test.uses[0].outcome, 'improved')
    assert.equal(s.task(w, used.id).status, 'changes_requested')
    assert.throws(() => f.app.queue.vault.validate(w, s.task(w, used.id), used.body.revisionId), /尚未通过/)
    assert.throws(() => learning.decide(w, p.id, 'adopt', decision(p)))
    learning.decide(w, p.id, 'adopt', decision(test))
    const rework = await run('none', used.id)
    assert.deepEqual(order(rework.body.revisionId), ['snapshot', 'desktop', 'mobile'])
    assert.equal(state(p.id).uses.length, 1)
    const bad = await run('desktop')
    assert.deepEqual(order(bad.body.revisionId), ['snapshot', 'mobile', 'desktop'])
    const rolled = state(p.id)
    assert.deepEqual(
      rolled.uses.map((u) => u.outcome),
      ['improved', 'regressed'],
    )
    assert.equal(rolled.status, 'rolled_back')
    learning.decide(w, p.id, 'trial', trial)
    const next = await run('none')
    assert.deepEqual(order(next.body.revisionId), ['snapshot', 'desktop', 'mobile'])
    assert.deepEqual(state(p.id), rolled)
    const fresh = learning.propose(w, { commandId: uid(), rootId: f.rootId })
    assert.equal(state(fresh.id).status, 'blocked')
    assert.equal(state(fresh.id).evidence.length, 1)
    assert.equal(f.behavior.publications, 0)
  },
)

test('策略改进 · 返工去重、凭证篡改、并发审批与紧急停止', async (t) => {
  const { f, w, s, learning, state, propose, run } = await project(t)
  assert.equal(propose().status, 'blocked')
  const first = await run()
  await run('none', first.id)
  const one = propose()
  assert.equal(one.status, 'blocked')
  assert.equal(one.evaluation.reworks, 1)
  assert.throws(() => learning.decide(w, one.id, 'trial', { ...decision(one), limit: 1 }))
  await run()
  const p = propose()
  assert.equal(p.status, 'proposed', JSON.stringify(p))
  assert.equal(p.evaluation.reworks, 1)
  assert.equal(p.evidence.length, 2)
  const trial = { ...decision(p), limit: 1 }
  const report = s.need<{ relativePath: string }>(
    'SELECT relative_path FROM reports JOIN artifacts ON artifact_id=id WHERE suite_id=?',
    p.evidence[0].suiteId,
  )
  const path = join(s.data, report.relativePath),
    original = readFileSync(path)
  writeFileSync(path, 'altered')
  assert.throws(() => learning.decide(w, p.id, 'trial', trial), /变动/)
  writeFileSync(path, original)
  assert.throws(() => learning.decide(w, p.id, 'trial', { ...trial, digest: '0'.repeat(64) }))
  const c = await Client.connect(f.app)
  await c.login()
  const url = scope(w) + '/learning/' + p.id + '/trial'
  const res = await Promise.all([c.write(url, trial), c.write(url, { ...trial, commandId: uid() })])
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409])
  assert.equal(state(p.id).events.length, 2)
  assert.ok(state(p.id).events.some((e) => e.message.includes(trial.reason)))
  const { key } = await c.json<{ key: string }>(
    c.write(scope(w) + '/accounts', { commandId: uid(), role: 'viewer', name: '访客', days: 1 }),
  )
  const member = new Client(f.app, c.origin)
  const session = await member.write(sessionPath, { ticket: key })
  member.cookie = session.headers.get('set-cookie')!.split(';')[0]
  const shared = (await member.snapshot(w)).events.filter((e) => e.type === 'learning.changed')
  assert.ok(shared.length >= 2 && shared.every((e) => e.message === '策略记录已更新。'))
  assert.ok(
    !s.one("SELECT 1 FROM events WHERE type='learning.changed' AND instr(payload_json,?)", trial.reason),
  )
  assert.throws(() =>
    s.run("UPDATE learning_proposals SET plan_json='{}',version=version+1 WHERE id=?", p.id),
  )
  assert.throws(() => s.run('DELETE FROM learning_events'))
  changeEmergency(f.app.queue, w, true, {
    commandId: uid(),
    expectedVersion: 0,
    confirmed: true,
    reason: '停止',
  })
  assert.equal(state(p.id).status, 'rolled_back')
  assert.throws(propose, /紧急停止/)
  changeEmergency(f.app.queue, w, false, {
    commandId: uid(),
    expectedVersion: 1,
    confirmed: true,
    reason: '已核对',
  })
  assert.equal(state(p.id).status, 'rolled_back')
})

test('策略改进 · 授权过期、配置漂移、重启均不重放', async (t) => {
  const { f, w, s, learning, pair, propose, state } = await project(t)
  const p = await pair()
  s.run('UPDATE project_config SET version=2')
  assert.throws(() => learning.decide(w, p.id, 'trial', { ...decision(p), limit: 1 }))
  learning.decide(w, p.id, 'reject', decision(p))
  assert.equal(propose().status, 'blocked')
  s.run('UPDATE project_config SET version=1')
  const exp = propose()
  const now = t.mock.method(Date, 'now', () => exp.expiresAt! + 1)
  assert.throws(() => learning.decide(w, exp.id, 'trial', { ...decision(exp), limit: 1 }))
  now.mock.restore()
  assert.equal(state(exp.id).status, 'rolled_back')
  const next = propose()
  learning.decide(w, next.id, 'trial', { ...decision(next), limit: 2 })
  await f.restart()
  assert.equal(state(next.id).status, 'rolled_back')
  assert.equal(state(next.id).uses.length, 0)
})

test('策略改进 · 仅本机所有者可操作，拒绝越权或注入门禁', async (t) => {
  const { f, w, rootId, propose } = await project(t)
  const c = await Client.connect(f.app)
  await c.login()
  const endpoint = scope(w) + '/learning'
  assert.equal((await c.lobby()).learningEnabled, true)
  const p = propose(),
    trial = endpoint + '/' + p.id + '/trial',
    body = { ...decision(p), limit: 1 }
  for (const patch of [
    { confirmed: false },
    { limit: 0 },
    { limit: 4 },
    { checks: ['mobile'] },
    { reason: '' },
  ])
    await denied(c.write(trial, { ...body, ...patch }), 400)
  await denied(c.write(trial, body, 'POST', { 'x-pine-csrf': 'bad' }), 403)
  const other = await c.create('无关项目')
  await denied(c.write(scope(other) + '/learning/propose', { commandId: uid(), rootId }), 404)
  await denied(c.write(scope(other) + '/learning/' + p.id + '/trial', body), 404)
  for (const role of ['editor', 'viewer']) {
    const { key } = await c.json<{ key: string }>(
      c.write(scope(w) + '/accounts', { role, commandId: uid(), name: '成员', days: 1 }),
    )
    const member = new Client(f.app, c.origin)
    const resp = await member.write(sessionPath, { ticket: key })
    member.cookie = resp.headers.get('set-cookie')!.split(';')[0]
    member.csrf = (await member.json<{ csrf: string }>(Promise.resolve(resp))).csrf
    await denied(member.get(endpoint), 403)
    await denied(member.write(trial, body), 403)
  }
  assert.equal(f.behavior.launches, 0)
})

test('策略改进 · 远程入口不提供策略历史和审批', async (t) => {
  const { f, w, rootId } = await project(t)
  const origin = 'https://pine.invalid'
  await f.restart(undefined, origin)
  const { api, ticket } = f.app
  const login = await api.inject({
    method: 'POST',
    url: sessionPath,
    headers: { host: 'pine.invalid', origin },
    payload: { ticket },
  })
  assert.equal(login.statusCode, 200)
  const headers = {
    host: 'pine.invalid',
    origin,
    cookie: String(login.headers['set-cookie']).split(';')[0],
    'x-pine-csrf': login.json().csrf,
  }
  assert.equal((await api.inject({ url: '/api/workspaces', headers })).json().learningEnabled, undefined)
  const endpoint = scope(w) + '/learning'
  assert.equal((await api.inject({ url: endpoint, headers })).statusCode, 403)
  assert.equal(
    (
      await api.inject({
        method: 'POST',
        url: endpoint + '/propose',
        headers,
        payload: { rootId, commandId: uid() },
      })
    ).statusCode,
    403,
  )
})

test('策略改进 · 试用中撤回保留已开工验证，迟到的报告不能采纳', async (t) => {
  const { s, w, pair, state, learning, run, order } = await project(t)
  const p = await pair()
  learning.decide(w, p.id, 'trial', { ...decision(p), limit: 2 })
  const current = state(p.id)
  s.listeners.add((event) => {
    if (event.type === 'learning.changed' && state(p.id).uses.some((u) => u.outcome === 'pending'))
      learning.decide(w, p.id, 'rollback', decision(current))
  })
  const result = await run()
  assert.deepEqual(order(result.body.revisionId), ['snapshot', 'mobile', 'desktop'])
  assert.equal(state(p.id).status, 'rolled_back')
  assert.equal(state(p.id).uses[0].outcome, 'invalid')
  assert.throws(() => learning.decide(w, p.id, 'adopt', decision(state(p.id))))
  const next = await run('none')
  assert.deepEqual(order(next.body.revisionId), ['snapshot', 'desktop', 'mobile'])
  assert.equal(state(p.id).uses.length, 1)
})

test('策略改进 · 不追溯已派单任务，限次耗尽且无改善不能采纳', async (t) => {
  const { s, w, pair, state, learning, run, order } = await project(t)
  const p = await pair()
  const trial = { ...decision(p), limit: 1 }
  // The dispatch transaction already pinned its implementation and baseline.
  s.listeners.add((e) => {
    if (e.type === 'run.queued' && state(p.id).status === 'proposed')
      learning.decide(w, p.id, 'trial', trial)
  })
  const before = await run()
  assert.deepEqual(order(before.body.revisionId), ['snapshot', 'desktop', 'mobile'])
  assert.equal(state(p.id).status, 'trial')
  assert.equal(state(p.id).uses.length, 0)
  const after = await run('none')
  assert.deepEqual(order(after.body.revisionId), ['snapshot', 'mobile', 'desktop'])
  const done = state(p.id)
  assert.equal(done.status, 'completed')
  assert.deepEqual(
    done.uses.map((u) => u.outcome),
    ['neutral'],
  )
  assert.throws(() => learning.decide(w, p.id, 'adopt', decision(done)))
  learning.decide(w, p.id, 'trial', trial)
  assert.deepEqual(state(p.id), done)
})

test('策略改进 · 暂停交接时取消目标也会关闭待核对试用', async (t) => {
  const { f, s, w, rootId, pair, state, learning } = await project(t)
  const p = await pair()
  const { offices, queue } = f.app
  const { goals } = queue
  learning.decide(w, p.id, 'trial', { ...decision(p), limit: 1 })
  const { id } = await goals.save(w, {
    commandId: uid(),
    plan: {
      title: '暂停后取消',
      requirement: '检查页面',
      criteria: '标题可见',
      constraints: '保留页面',
      rootId,
      limits: defaultLimits(),
      nodes: [
        { key: 'page', title: '页面', employeeId: offices.team(w)[0].id, mode: 'write', dependsOn: [] },
      ],
    },
  })
  const current = () => goals.current(w, id)
  s.listeners.add((event) => {
    if (event.type === 'learning.changed' && state(p.id).uses[0]?.outcome === 'pending')
      s.transaction(() => offices.manage(w, s.office(w).version, 'paused'))
  })
  await goals.approve(w, id, {
    commandId: uid(),
    confirmed: true,
    digest: current().digest,
    expectedVersion: current().version,
  })
  const deadline = Date.now() + 15000
  while (!s.one("SELECT 1 FROM runs WHERE followup='report'") && Date.now() < deadline) await sleep(25)
  const use = state(p.id).uses[0]
  assert.equal(use?.outcome, 'pending', JSON.stringify(current().nodes))
  assert.equal(s.job(w, use.runId).followup, 'report')
  goals.cancel(w, id, { commandId: uid(), expectedVersion: current().version })
  assert.equal(s.job(w, use.runId).followup, null)
  assert.equal(state(p.id).uses[0].outcome, 'invalid')
  assert.equal(state(p.id).status, 'rolled_back')
  assert.equal(s.one("SELECT 1 FROM learning_uses WHERE outcome='pending'"), undefined)
})

test('策略改进 · 试用与采纳后复核固定证据，替换报告立即回退', async (t) => {
  const { w, s, learning, state, pair, run, order, propose } = await project(t)
  async function replace(suiteId: string, p: LearningProposal) {
    const report = s.need<{ relativePath: string }>(
      'SELECT relative_path FROM reports JOIN artifacts ON artifact_id=id WHERE suite_id=?',
      suiteId,
    )
    const path = join(s.data, report.relativePath),
      bytes = readFileSync(path)
    writeFileSync(path, 'replaced')
    try {
      const result = await run()
      assert.deepEqual(order(result.body.revisionId), ['snapshot', 'desktop', 'mobile'])
      const rolled = state(p.id)
      assert.equal(rolled.status, 'rolled_back')
      assert.deepEqual(rolled.uses, p.uses)
    } finally {
      writeFileSync(path, bytes)
    }
  }
  const first = await pair()
  learning.decide(w, first.id, 'trial', { ...decision(first), limit: 1 })
  await replace(first.evidence[0].suiteId, state(first.id))
  const second = propose()
  learning.decide(w, second.id, 'trial', { ...decision(second), limit: 1 })
  await run()
  const ready = state(second.id)
  assert.equal(ready.status, 'ready')
  learning.decide(w, second.id, 'adopt', decision(ready))
  await replace(ready.uses[0].runId, state(second.id))
})
