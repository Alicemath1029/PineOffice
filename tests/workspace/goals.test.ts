import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { basename, join } from 'node:path'
import { existsSync, writeFileSync } from 'node:fs'
import { setup } from './fixture.js'
import { uid } from '../../apps/server/store/index.js'
import {
  defaultLimits,
  goalPlan,
  type GoalPlan,
  type GoalStep,
  type GoalStatus,
} from '../../packages/shared/goals.js'
import { defaultProject } from '../../packages/shared/project.js'
import { changeEmergency } from '../../apps/server/domain/emergency.js'
import { currentBudget, setBudget } from '../../apps/server/domain/meter.js'

import { defaults } from '../../packages/shared/staff.js'
import { TaskBoard } from '../../apps/server/domain/board.js'
import { dispatch } from '../../packages/shared/index.js'
import { Client, denied, sessionPath, scope } from '../http/client.js'

function latch() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
type World = Awaited<ReturnType<typeof setup>>
function workflow(f: World) {
  const { w, rootId } = f
  const team = f.app.offices.team(w)
  const step = (
    key: string,
    dependsOn: string[] = [],
    seat = 0,
    mode: GoalStep['mode'] = 'read',
  ): GoalStep => ({
    key,
    title: '任务 ' + key,
    employeeId: team[seat].id,
    mode,
    dependsOn,
  })
  const plan = (...nodes: GoalStep[]): GoalPlan => ({
    title: '文档更新',
    requirement: '分别检查两个页面并整合结论。',
    constraints: '保持原始文件。',
    criteria: '确认标题和链接。',
    rootId,
    limits: defaultLimits(),
    nodes,
  })
  function current(id: string) {
    return f.app.queue.goals.list(w).find((g) => g.id === id)!
  }
  const save = async (p: GoalPlan) => {
    const { id } = await f.app.queue.goals.save(w, { commandId: uid(), plan: goalPlan.parse(p) })
    return current(id)
  }
  function approval(id: string) {
    const g = current(id)
    return { commandId: uid(), expectedVersion: g.version, digest: g.digest, confirmed: true as const }
  }
  const start = async (p: GoalPlan) => {
    const g = await save(p)
    await f.app.queue.goals.approve(w, g.id, approval(g.id))
    return g.id
  }
  async function until(id: string, status: GoalStatus, ms = 8000) {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const g = current(id)
      if (g.status === status) return g
      if (g.status === 'blocked') throw new Error(JSON.stringify(g.events))
      await sleep(20)
    }
    throw new Error(JSON.stringify(current(id).events))
  }
  return { step, plan, current, save, approval, start, until }
}
function staticProject(f: World) {
  const s = f.app.offices.store
  s.run(
    'INSERT INTO project_config VALUES(?,?,1,?)',
    f.w,
    f.rootId,
    JSON.stringify({ ...defaultProject(), enabled: true }),
  )
}
async function checkPausedGoal({ app: { offices, queue }, w }: World) {
  const deadline = Date.now() + 15000
  while ((queue.s.office(w).status !== 'paused' || queue.inFlightCount) && Date.now() < deadline)
    await sleep(15)
  assert.equal(queue.s.office(w).status, 'paused')
  assert.equal(queue.inFlightCount, 0)
  queue.goals.orchestrator.tick()
  return () => {
    queue.s.transaction(() => offices.manage(w, queue.s.office(w).version, 'active'))
    queue.kick()
  }
}
test('目标 · 草稿无副作用、拒绝环/缺失依赖/跨办公室，授权防篡改且重试幂等', async (t) => {
  const f = await setup(t)
  const { step, plan, save, approval, until } = workflow(f)
  const { w, app, behavior } = f
  const a = step('a'),
    b = step('b', ['a'])
  for (const graph of [
    [a, a],
    [b],
    [{ ...a, dependsOn: ['b'] }, b],
    [a, { ...b, dependsOn: ['a', 'a'] }],
  ]) {
    await assert.rejects(save(plan(...graph)), /重复|环|找不到/)
  }
  await assert.rejects(save(plan({ ...a, employeeId: uid() })), /办公室/)
  await assert.rejects(save(plan(step('a', [], 0, 'write'))), /静态项目/)
  const g = await save(plan(a, b))
  const submit = approval(g.id)
  const goals = app.queue.goals
  await assert.rejects(goals.approve(w, g.id, { ...submit, digest: '0'.repeat(64) }), /摘要|变化/)
  const other = app.offices.lobby().workspaces[0].id
  await assert.rejects(goals.approve(other, g.id, submit), /不存在/)
  assert.equal(behavior.launches, 0)
  await Promise.all([goals.approve(w, g.id, submit), goals.approve(w, g.id, submit)])
  const done = await until(g.id, 'review')
  assert.equal(done.usage.attempts, 2)
  assert.equal(done.usage.tokens, 20)
  assert.equal(behavior.launches, 2)
  assert.match(behavior.prompts[1], /上游只读结果/)
  assert.ok(behavior.tools.every((tools) => tools.join() === 'read'))
  assert.equal(done.nodes[1].status, 'passed')
  assert.equal(done.nodes[0].outputDigest?.length, 64)
  const complete = { commandId: uid(), expectedVersion: done.version, confirmed: true as const }
  await goals.complete(w, g.id, complete)
  await goals.complete(w, g.id, complete)
  assert.equal(goals.list(w)[0].status, 'completed')
  assert.throws(() => app.offices.store.run('DELETE FROM goal_attempts'), /immutable/)
})
for (const live of [false, true]) {
  test(
    'LayerFS · ' + (live ? '真实挂载' : '契约') + ' · 版本化目标并行交付、固定输入集成、独立复验与人工完成',
    { skip: live && process.env.PINE_LAYERFS_LIVE !== '1', timeout: 150000 },
    async (t) => {
      const f = await setup(t, live, undefined, true)
      staticProject(f)
      const { step, plan, start, until, current } = workflow(f)
      const { w, app, behavior } = f
      const goals = app.queue.goals
      const s = app.offices.store
      behavior.disjoint = true
      let unlock!: () => void
      const ready = new Promise<void>((resolve) => {
        unlock = resolve
      })
      const timer = setTimeout(unlock, 20000)
      t.after(() => clearTimeout(timer))
      const paths = new Set<string>()
      behavior.barrier = async (path) => {
        paths.add(path)
        if (paths.size === 2) unlock()
        await ready
        assert.ok(paths.size >= 2)
        if (paths.size === 3) {
          assert.ok(existsSync(join(path, 'file1.txt')))
          assert.ok(existsSync(join(path, 'file2.txt')))
        }
      }
      const id = await start(
        plan(
          step('left', [], 0, 'write'),
          step('right', [], 1, 'write'),
          step('merge', ['left', 'right'], 2, 'write'),
        ),
      )
      const result = await until(id, 'review', 90000)
      assert.equal(result.usage.attempts, 3)
      assert.equal(behavior.launches, 3)
      assert.equal(paths.size, 3)
      assert.ok(behavior.tools.every((list) => !list.includes('shell')))
      const node = result.nodes[2]
      assert.deepEqual(
        result.nodes.map((n) => n.delivery),
        [false, false, true],
      )
      assert.equal(s.all('SELECT * FROM quality_receipts').length, 3)
      assert.equal(s.all('SELECT * FROM integration_versions').length, 1)
      assert.deepEqual(
        s
          .all<{ revisionId: string }>(
            'SELECT revision_id FROM run_inputs WHERE run_id=? ORDER BY rowid',
            node.runId,
          )
          .map((r) => r.revisionId),
        result.nodes.slice(0, 2).map((n) => n.revisionId),
      )
      assert.ok(result.nodes.every((n) => s.task(w, n.taskId!).status === 'in_review'))
      const finish = { commandId: uid(), expectedVersion: result.version, confirmed: true as const }
      await assert.rejects(goals.complete(w, id, finish), /验收/)
      const task = s.task(w, node.taskId!)
      s.transaction(() =>
        app.queue.vault.decision(w, task.id, {
          commandId: uid(),
          expectedVersion: task.version,
          decision: 'accept',
          revisionId: node.revisionId!,
        }),
      )
      await goals.complete(w, id, finish)
      assert.equal(current(id).status, 'completed')
      assert.equal(behavior.publications, 0)
    },
  )
}

for (const dimension of ['attempts', 'tokens', 'dollars', 'unknown', 'unmetered', 'project'] as const) {
  test('目标 · 预算耗尽和未回报用量阻断下游 · ' + dimension, async (t) => {
    const f = await setup(t)
    const { step, plan, start, until } = workflow(f)
    const p = plan(step('a'), step('b', ['a']))
    if (dimension === 'attempts') p.limits.attempts = 1
    if (dimension === 'tokens') p.limits.tokens = 10
    if (dimension === 'dollars') p.limits.dollars = 0.01
    if (dimension === 'unknown' || dimension === 'unmetered') f.behavior.reportUsage = false
    if (dimension === 'unmetered') f.behavior.identify = false
    if (dimension === 'project') {
      const s = f.app.offices.store
      s.transaction(() => setBudget(s, f.w, { ...currentBudget(s, f.w), calls: 1 }))
    }
    const id = await start(p)
    const stopped = await until(id, 'blocked')
    assert.match(stopped.reason, /耗尽|未确认|上限/)
    assert.equal(stopped.nodes[1].taskId, null)
    assert.equal(f.behavior.launches, 1)
    assert.equal(stopped.usage.attempts, 1)
    await f.restart()
    f.app.queue.goals.orchestrator.tick()
    assert.equal(f.behavior.launches, 1)
  })
}
test('目标 · 项目策略变化使旧授权摘要失效，先修订再确认', async (t) => {
  const f = await setup(t)
  const { save, step, plan, approval } = workflow(f)
  const { id } = await save(plan(step('inspect')))
  const s = f.app.offices.store
  s.transaction(() => setBudget(s, f.w, { ...currentBudget(s, f.w), tokens: 100 }))
  await assert.rejects(f.app.queue.goals.approve(f.w, id, approval(id)), /变化/)
  assert.equal(f.behavior.launches, 0)
})

for (const change of ['cancel', 'replan', 'deadline', 'emergency', 'lost'] as const) {
  test('目标 · 撤销授权后隔离迟到答复 · ' + change, async (t) => {
    const f = await setup(t)
    const { app, w, behavior } = f
    const q = app.queue,
      s = q.s
    const { step, plan, start, current } = workflow(f)
    const p = plan(step('a'), step('b', ['a']))
    const entered = latch(),
      resume = latch()
    behavior.barrier = async () => {
      entered.resolve()
      await resume.promise
      if (change === 'lost') throw Error('连接丢失')
    }
    const id = await start(p)
    try {
      await entered.promise
      const g = current(id)
      const body = { commandId: uid(), expectedVersion: g.version }
      assert.equal(
        app.offices.snapshot(w).tasks.find((task) => task.id === g.nodes[0].taskId)?.goalManaged,
        true,
      )
      await assert.rejects(
        q.control.steer(w, g.nodes[0].runId!, { commandId: uid(), text: '绕过授权' }),
        /目标/,
      )
      if (change === 'replan' || change === 'lost') {
        await q.goals.save(w, { ...body, plan: plan(step('replacement')) }, id)
        const next = current(id)
        assert.equal(next.history[0].nodes[1].status, 'cancelled')
        assert.equal(next.generation, 2)
        await assert.rejects(
          q.goals.approve(w, id, { ...body, commandId: uid(), confirmed: true, digest: g.digest }),
          /变化/,
        )
      } else if (change === 'deadline') q.goals.orchestrator.tick(g.expiresAt!)
      else if (change === 'emergency') {
        changeEmergency(
          q,
          w,
          true,
          { commandId: uid(), confirmed: true, reason: '终止目标', expectedVersion: 0 },
          () => q.goals.suspend(),
        )
      } else {
        q.goals.cancel(w, id, body)
        q.goals.cancel(w, id, body)
      }
      assert.equal(behavior.interrupts, 1)
    } finally {
      resume.resolve()
    }
    const end = Date.now() + 4000
    while (q.inFlightCount && Date.now() < end) await sleep(10)
    assert.equal(q.inFlightCount, 0)
    const latest = current(id)
    assert.equal(
      latest.status,
      change === 'cancel' ? 'cancelled' : change === 'replan' || change === 'lost' ? 'draft' : 'blocked',
    )
    assert.equal(behavior.launches, 1)
    assert.equal(s.all("SELECT * FROM runs WHERE status='completed'").length, 0)
    if (change === 'lost') {
      assert.equal(s.all("SELECT * FROM runs WHERE status='unknown'").length, 1)
      await assert.rejects(
        q.goals.approve(w, id, {
          commandId: uid(),
          confirmed: true,
          digest: latest.digest,
          expectedVersion: latest.version,
        }),
        /未知/,
      )
    }
    if (change === 'emergency') {
      changeEmergency(q, w, false, {
        commandId: uid(),
        confirmed: true,
        reason: '核对完成',
        expectedVersion: 1,
      })
      q.goals.orchestrator.tick()
      assert.equal(current(id).status, 'blocked')
    }
  })
}
test('目标 · 多工单并行失败不释放下游，不用其他运行的成功结果替代', async (t) => {
  const f = await setup(t)
  const { step, plan, start, until } = workflow(f)
  const ready = latch()
  f.behavior.barrier = async () => {
    if (f.behavior.launches === 2) ready.resolve()
    await ready.promise
    throw new Error('本轮读取失败')
  }
  const id = await start(plan(step('a'), step('b', [], 1), step('join', ['a', 'b'], 2)))
  const g = await until(id, 'blocked')
  assert.equal(g.nodes[2].taskId, null)
  assert.equal(f.behavior.launches, 2)
  assert.equal(g.usage.attempts, 2)
  assert.equal(f.app.queue.s.all('SELECT * FROM revisions').length, 0)
})
for (const problem of ['failed', 'unknown', 'scope'] as const) {
  test('目标 · 暂停派单期间仍核对异常并中断同代并行工作 · ' + problem, async (t) => {
    const f = await setup(t)
    const { app, w, behavior } = f
    const { offices, queue } = app
    const { s } = queue
    const { step, plan, start, until } = workflow(f)
    const ready = latch(),
      fail = latch(),
      finish = latch()
    const runs: string[] = []
    behavior.barrier = async (cwd) => {
      runs.push(basename(cwd))
      if (runs.length === 1) {
        await fail.promise
        if (problem !== 'scope') throw new Error('并行读取失败')
        return
      }
      ready.resolve()
      await finish.promise
    }
    const id = await start(plan(step('a'), step('b', [], 1), step('join', ['a', 'b'], 2)))
    try {
      await ready.promise
      s.transaction(() => offices.manage(w, s.office(w).version, 'paused'))
      if (problem === 'scope') {
        s.transaction(() => setBudget(s, w, { ...currentBudget(s, w), tokens: 100 }))
        queue.goals.orchestrator.tick()
      } else {
        if (problem === 'unknown') queue.interrupt(w, runs[0], { commandId: uid() })
        fail.resolve()
      }
      const blocked = await until(id, 'blocked')
      assert.match(
        blocked.reason,
        problem === 'scope' ? /预算发生变化/ : problem === 'unknown' ? /未知/ : /并行读取失败/,
      )
      assert.equal(s.office(w).status, 'paused')
      assert.equal(s.job(w, runs[0]).status, problem === 'scope' ? 'cancelling' : problem)
      assert.equal(s.job(w, runs[1]).status, 'cancelling')
      assert.equal(behavior.interrupts, problem === 'failed' ? 1 : 2)
      assert.equal(blocked.nodes[2].taskId, null)
      assert.equal(blocked.usage.attempts, 2)
    } finally {
      fail.resolve()
      finish.resolve()
    }
  })
}
test('目标 · 暂停时保留正常答复，恢复后只交接一次', async (t) => {
  const f = await setup(t)
  const { app, w, behavior } = f
  const { queue, offices } = app
  const { s } = queue
  const { step, plan, start, current, until } = workflow(f)
  behavior.barrier = async () => {
    if (behavior.launches === 1) s.transaction(() => offices.manage(w, s.office(w).version, 'paused'))
  }
  const id = await start(plan(step('a'), step('b', ['a'])))
  const resume = await checkPausedGoal(f)
  const paused = current(id)
  assert.equal(s.job(w, paused.nodes[0].runId!).status, 'completed')
  assert.deepEqual(
    paused.nodes.map((n) => n.status),
    ['running', 'waiting'],
  )
  assert.equal(paused.nodes[1].taskId, null)
  assert.equal(behavior.launches, 1)
  resume()
  const result = await until(id, 'review')
  assert.equal(result.usage.attempts, 2)
  assert.equal(behavior.launches, 2)
})
for (const retries of [0, 1, 2]) {
  test('目标 · 明确页面失败按项目重试上限返工，保留每轮证据 · ' + retries, async (t) => {
    const f = await setup(t, false, undefined, true)
    staticProject(f)
    const s = f.app.queue.s
    s.transaction(() => setBudget(s, f.w, { ...currentBudget(s, f.w), retries }))
    f.behavior.barrier = async (cwd) => {
      writeFileSync(join(cwd, 'index.html'), '<body></body>')
    }
    const cfg = {
      ...defaultProject(),
      enabled: true,
      pages: [{ selector: 'h1', route: '/', noOverflow: true, text: 'ready' }],
    }
    s.run('UPDATE project_config SET settings=?', JSON.stringify(cfg))
    const { step, plan, start, until, current } = workflow(f)
    const p = plan(step('broken', [], 0, 'write'), step('after', ['broken'], 1))
    if (retries !== 2) p.limits.dollars = 1
    if (retries === 1)
      s.listeners.add((event) => {
        if (event.type === 'task.defect' && f.behavior.launches === 1)
          s.transaction(() => f.app.offices.manage(f.w, s.office(f.w).version, 'paused'))
      })
    const id = await start(p)
    if (retries === 1) {
      const resume = await checkPausedGoal(f)
      assert.equal(current(id).status, 'running')
      assert.equal(current(id).usage.attempts, 1)
      assert.equal(s.all('SELECT 1 FROM quality_receipts').length, 1)
      resume()
    }
    const g = await until(id, 'blocked', 30000)
    assert.match(g.reason, retries === 2 ? /费用上限/ : /返工上限/)
    const reworks = retries === 2 ? 0 : retries
    assert.equal(g.nodes[1].taskId, null)
    assert.equal(g.nodes[0].attempts, reworks + 1)
    assert.equal(f.behavior.launches, reworks + 1)
    assert.equal(s.all('SELECT * FROM quality_receipts').length, reworks + 1)
    // Both the new baseline check and the writer must use the identical failed revision.
    const inputs = s.all<{ mode: string; revisionId: string }>(
      "SELECT r.mode,i.revision_id FROM run_inputs i JOIN runs r ON r.id=i.run_id WHERE i.purpose='rework' ORDER BY r.rowid",
    )
    assert.deepEqual(
      inputs.map((i) => i.mode),
      reworks ? ['verify', 'write'] : [],
    )
    if (reworks) {
      const first = s.need<{ id: string }>(
        'SELECT id FROM revisions WHERE source_run_id IS NOT NULL ORDER BY rowid LIMIT 1',
      )
      assert.ok(inputs.every((i) => i.revisionId === first.id))
    }
    assert.equal(f.behavior.publications, 0)
  })
}

test('目标 · HTTP 拒绝成员查看和授权，禁止注入范围或跳过确认', async (t) => {
  const f = await setup(t)
  const c = await Client.connect(f.app)
  await c.login()
  const { step, plan, save, approval } = workflow(f)
  const p = plan(step('a'))
  const { id } = await save(p)
  const endpoint = scope(f.w) + '/goals'
  const approve = endpoint + '/' + id + '/approve'
  const body = approval(id)
  const next = endpoint + '/' + id + '/continue'
  const query = { kind: 'repair', key: 'a', note: '核对需求', expectedVersion: body.expectedVersion }
  await denied(c.write(next + '/preview', query), 409)
  await denied(c.write(next, { ...query, ...body, confirmed: false }), 400)
  await denied(c.write(next + '/preview', { ...query, seeds: [] }), 400)
  await denied(c.write(approve, { ...body, confirmed: false }), 400)
  await denied(c.write(endpoint, { commandId: uid(), plan: { ...p, tools: ['shell'] } }), 400)
  await denied(c.write(approve, body, 'POST', { 'x-pine-csrf': 'bad' }), 403)
  for (const role of ['editor', 'viewer']) {
    const { key } = await c.json<{ key: string }>(
      c.write(scope(f.w) + '/accounts', { role, commandId: uid(), name: '成员', days: 1 }),
    )
    const member = new Client(f.app, c.origin)
    const resp = await member.write(sessionPath, { ticket: key })
    member.cookie = resp.headers.get('set-cookie')!.split(';')[0]
    member.csrf = (await member.json<{ csrf: string }>(Promise.resolve(resp))).csrf
    await denied(member.get(endpoint), 403)
    await denied(member.write(endpoint, { commandId: uid(), plan: p }), 403)
    await denied(member.write(approve, body), 403)
    await denied(member.write(next + '/preview', query), 403)
    await denied(member.write(next, { ...query, ...body }), 403)
  }
  assert.equal(f.behavior.launches, 0)
})

test('目标 · 裁剪 MCP 和手动干预，复核时拒绝同一工单的新答复', async (t) => {
  const f = await setup(t)
  const { w, app, behavior } = f
  const { queue: q, offices: o } = app,
    s = q.s
  const { plan, step, start, current, until } = workflow(f)
  const a = step('a'),
    b = step('b', ['a'], 1)
  const employee = o.team(w)[0]
  s.run(
    'INSERT INTO staff_profiles(workspace_id,employee_id,seat_key,settings_json,version) VALUES(?,?,?,?,1)',
    w,
    a.employeeId,
    employee.seatKey,
    JSON.stringify({ ...defaults(employee.seatKey), mcp: ['project_status'] }),
  )
  const arrived = latch(),
    resume = latch()
  behavior.barrier = async () => {
    if (behavior.launches === 2) {
      arrived.resolve()
      await resume.promise
    }
  }
  const id = await start(plan(a, b))
  try {
    await arrived.promise
    assert.doesNotMatch(behavior.prompts[0], /MCP 工具结果|project_status/)
    const task = s.task(w, current(id).nodes[0].taskId!)
    const board = new TaskBoard(o)
    assert.throws(
      () =>
        s.transaction(() =>
          board.edit(w, task.id, {
            commandId: uid(),
            expectedVersion: task.version,
            employeeId: a.employeeId,
            title: '替换目标',
            parent: null,
            priority: 1,
          }),
        ),
      /目标/,
    )
  } finally {
    resume.resolve()
  }
  const g = await until(id, 'review')
  const task = s.task(w, g.nodes[0].taskId!)
  const input = dispatch.parse({
    commandId: uid(),
    expectedVersion: task.version,
    employeeId: a.employeeId,
    profileVersion: 1,
    mode: 'read',
    rootId: f.rootId,
    expectedBase: g.base,
    confirmModel: true,
  })
  s.transaction(() => q.dispatch(w, task.id, input))
  q.kick()
  const end = Date.now() + 4000
  while (s.task(w, task.id).status !== 'answered' && Date.now() < end) await sleep(15)
  assert.equal(behavior.launches, 3)
  await assert.rejects(
    q.goals.complete(w, id, { commandId: uid(), confirmed: true, expectedVersion: g.version }),
    /只读报告已变化/,
  )
})

test('目标 · 两份冲突修订不能自动选边或借返工重放集成', async (t) => {
  const f = await setup(t, false, undefined, true)
  staticProject(f)
  const { plan, step, start, until } = workflow(f)
  const p = plan(
    step('a', [], 0, 'write'),
    step('b', [], 1, 'write'),
    step('merge', ['a', 'b'], 2, 'write'),
  )
  p.limits.dollars = 1
  const s = f.app.queue.s
  s.transaction(() => setBudget(s, f.w, { ...currentBudget(s, f.w), retries: 2 }))
  const id = await start(p)
  const g = await until(id, 'blocked', 30000)
  assert.match(g.reason, /冲突|人工/)
  assert.equal(f.behavior.launches, 2)
  assert.equal(g.nodes[2].status, 'blocked')
  assert.equal(s.all('SELECT 1 FROM integration_versions').length, 0)
  assert.equal(f.behavior.publications, 0)
})

test('目标 · 待复核只读工单允许调整优先级，拒绝改题、换人和旧库中不对应的答复', async (t) => {
  const f = await setup(t)
  const { step, plan, start, until } = workflow(f)
  const id = await start(plan(step('a')))
  const g = await until(id, 'review')
  const { w, app } = f
  const s = app.queue.s
  const task = s.task(w, g.nodes[0].taskId!)
  const c = await Client.connect(app)
  await c.login()
  const edit = (change: object) =>
    c.write(scope(w) + '/board/' + task.id + '/edit', {
      commandId: uid(),
      expectedVersion: task.version,
      employeeId: task.employeeId,
      title: task.title,
      details: task.details,
      priority: 3,
      parent: null,
      ...change,
    })
  for (const change of [
    { title: '新问题' },
    { details: '新说明' },
    { employeeId: step('b', [], 1).employeeId },
  ])
    await denied(edit(change), 409)
  await c.json(edit({}))
  assert.equal(s.task(w, task.id).status, 'answered')
  const finish = { commandId: uid(), expectedVersion: g.version, confirmed: true as const }
  // An old studio may already have edited one of the fields before upgrade.
  s.run("UPDATE tasks SET details='旧版改题' WHERE id=?", task.id)
  await assert.rejects(app.queue.goals.complete(w, id, finish), /输入不一致/)
  s.run('UPDATE tasks SET details=? WHERE id=?', task.details, task.id)
  await app.queue.goals.complete(w, id, finish)
  assert.equal(f.behavior.launches, 1)
})

test('目标 · 关联交付先完成目标再允许发布，旧版未决意图仍能核对', async (t) => {
  const f = await setup(t, false, undefined, true)
  staticProject(f)
  const { step, plan, start, until } = workflow(f)
  const id = await start(plan(step('a', [], 0, 'write')))
  const g = await until(id, 'review', 30000)
  const { w, app, releases } = f
  const s = app.queue.s
  const { taskId, revisionId } = g.nodes[0]
  const task = s.task(w, taskId!)
  s.transaction(() =>
    app.queue.vault.decision(w, task.id, {
      commandId: uid(),
      expectedVersion: task.version,
      revisionId: revisionId!,
      decision: 'accept',
    }),
  )
  const candidate = app.offices.snapshot(w).revisions.find((r) => r.id === revisionId)!.checkpointId!
  const publish = {
    commandId: uid(),
    confirmed: true as const,
    revisionId: revisionId!,
    candidate,
    expectedMain: g.base,
    expectedVersion: s.task(w, task.id).version,
  }
  const c = await Client.connect(app)
  await c.login()
  assert.deepEqual(releases.list(w).blockedTasks, [task.id])
  await denied(c.write(scope(w) + '/versions/publish', publish), 409)
  assert.equal(releases.list(w).releases.length, 0)
  assert.equal(f.behavior.publications, 0)
  await releases.download(w, revisionId!, async (cwd) => assert.ok(existsSync(join(cwd, 'hello.txt'))))
  await app.queue.goals.complete(w, id, { commandId: uid(), expectedVersion: g.version, confirmed: true })
  assert.equal(releases.list(w).blockedTasks, undefined)
  f.behavior.dropReply = true
  await assert.rejects(releases.publish(w, publish), /lost reply/)
  // Simulate a pre-upgrade publication whose response was lost before completion.
  s.run("UPDATE goals SET status='review' WHERE id=?", id)
  await releases.reconcile(w, revisionId!)
  assert.equal(releases.list(w).releases[0].state, 'published')
  assert.equal(f.behavior.publications, 1)
})

test('目标 · 账单补齐未回报用量只影响累计，不重放已阻断的计划', async (t) => {
  const f = await setup(t)
  f.behavior.reportUsage = false
  const { step, plan, start, until, current } = workflow(f)
  const id = await start(plan(step('a'), step('b', ['a'])))
  const g = await until(id, 'blocked')
  assert.equal(g.usage.unknown, 1)
  const c = await Client.connect(f.app)
  await c.login()
  const path = scope(f.w) + '/usage/reconcile'
  const body = {
    commandId: uid(),
    confirmed: true,
    runId: g.nodes[0].runId,
    input: 43,
    cached: 4,
    output: 12,
    costUsd: 0.15,
    reason: '已按账单核对',
  }
  await c.json(c.write(path, body))
  await f.restart()
  f.app.queue.goals.orchestrator.tick()
  assert.deepEqual(current(id).usage, { attempts: 1, calls: 1, tokens: 55, dollars: 0.15, unknown: 0 })
  assert.equal(current(id).status, 'blocked')
  assert.equal(f.behavior.launches, 1)
  const origin = 'https://pine.invalid'
  await f.restart(undefined, origin)
  const headers = { origin, host: new URL(origin).host }
  const login = await f.app.api.inject({
    method: 'POST',
    url: '/api/session',
    headers,
    payload: { ticket: f.app.ticket },
  })
  const remoteHeaders = {
    ...headers,
    cookie: login.headers['set-cookie']!.toString().split(';')[0],
    'x-pine-csrf': login.json().csrf,
  }
  const post = await f.app.api.inject({ method: 'POST', url: path, headers: remoteHeaders, payload: body })
  assert.equal(post.statusCode, 403)
  const report = await f.app.api.inject({
    method: 'GET',
    url: scope(f.w) + '/usage',
    headers: remoteHeaders,
  })
  assert.equal(report.statusCode, 200)
  assert.doesNotMatch(report.body, /已按账单核对/)
})
