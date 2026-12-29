import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setup, id, scope, denied } from './client.js'
import { recommend, type Collaboration } from '../../packages/shared/collab.js'
import { CollaborationService, inspectPatch } from '../../apps/server/domain/collab.js'

async function team(t: TestContext) {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const { task, body } = await c.sample(w)
  const state = await c.snapshot(w)
  const get = () => c.json<Collaboration>(c.get(scope(w) + '/collab'))
  const write = (taskId: string, op: string, data: object) =>
    c.write(scope(w) + '/collab/' + taskId + '/' + op, data)
  const submit = (taskId: string, op: string, data: object) =>
    c.json<{ id: string }>(write(taskId, op, data))
  const items = state.employees
    .slice(0, 2)
    .map(({ id: employeeId }, i) => ({ title: '商品页方案 ' + (i + 1), employeeId, rootId: body.rootId }))
  const plan = { commandId: id(), expectedVersion: task.version, kind: 'compare', parts: items }
  const approval = (index: number) => ({
    commandId: id(),
    expectedVersion: 0,
    employeeId: items[index].employeeId,
    profileVersion: 0,
    rootId: body.rootId,
    expectedBase: body.expectedBase,
    confirmed: true,
    confirmModel: false,
    sampleFix: true,
  })
  return { c, w, task, boot, get, write, submit, state, items, plan, approval }
}

test('讨论、委派和拆单仅限当前项目，拒绝冒用成员、越权派发和过期版本', async (t) => {
  const { c, w, task, state, get, write, submit, plan, items } = await team(t)
  const other = await c.create('外部成员')
  const outside = (await c.snapshot(other)).employees[0]
  const content = '先复现手机端问题，再排查规约。'
  await submit(task.id, 'comment', { commandId: id(), content })
  await denied(
    write(task.id, 'delegate', { commandId: id(), expectedVersion: 0, employeeId: outside.id }),
    404,
  )
  await denied(
    write(task.id, 'plan', { ...plan, parts: [items[0], { ...items[1], employeeId: outside.id }] }),
    409,
  )
  await denied(write(task.id, 'plan', { ...plan, parts: [items[0], { ...items[1], rootId: null }] }), 409)
  assert.equal((await c.snapshot(w)).tasks.length, 1)
  const assigned = state.employees[1].id
  await submit(task.id, 'delegate', {
    commandId: id(),
    expectedVersion: task.version,
    employeeId: assigned,
    content: '接手验证',
  })
  await denied(write(task.id, 'plan', plan), 409)
  await denied(
    write(task.id, 'ask', {
      commandId: id(),
      kind: 'plan',
      expectedVersion: 1,
      rootId: items[0].rootId,
      employeeId: assigned,
      profileVersion: 0,
      confirmed: true,
      content,
    }),
    409,
  )
  const delegated = (await c.snapshot(w)).tasks[0]
  assert.equal(delegated.employeeId, assigned)
  assert.equal(delegated.version, 1)
  const split = { ...plan, kind: 'split', expectedVersion: delegated.version }
  assert.deepEqual(await submit(task.id, 'plan', split), await submit(task.id, 'plan', split))
  const data = await get()
  assert.equal(data.plans[0].leaderId, assigned)
  assert.equal(data.messages.length, 2)
  assert.equal(data.messages[0].content, content)
  assert.equal(data.parts.length, 2)
  assert.equal((await c.snapshot(w)).runs.length, 0)
  assert.deepEqual((await c.json<Collaboration>(c.get(scope(other) + '/collab'))).plans, [])
  assert.equal(recommend('补充自动化测试', state.staff!, state.tasks)[0].person.id, assigned)
})

test(
  '同基线的方案逐项审批，自动审查、生成失败返工草稿，重新批准后选优验收',
  { timeout: 120000 },
  async (t) => {
    const { c, w, task, boot, get, write, submit, plan, approval } = await team(t)
    const { id: planId } = await submit(task.id, 'plan', plan)
    const [a, b] = (await get()).parts
    assert.equal(a.base, b.base)
    const bad = { ...approval(0), sampleFix: false }
    await denied(write(a.taskId, 'approve', { ...bad, confirmed: false }), 400)
    await denied(write(a.taskId, 'approve', { ...bad, expectedBase: '0'.repeat(40) }), 409)
    await denied(write(a.taskId, 'approve', { ...bad, profileVersion: 3 }), 409)
    await denied(write(b.taskId, 'approve', bad), 409)
    const first = await submit(a.taskId, 'approve', bad)
    assert.deepEqual(await submit(a.taskId, 'approve', bad), first)
    await denied(write(a.taskId, 'approve', { ...bad, commandId: id() }), 409)
    assert.equal(
      (await c.snapshot(w)).runs.some((r) => r.taskId === b.taskId),
      false,
    )
    await submit(b.taskId, 'approve', approval(1))
    const both = await c.until(w, (s) =>
      [a, b].every((p) => s.tasks.find((t) => t.id === p.taskId)?.status === 'in_review'),
    )
    const reviews = (await get()).reviews
    assert.equal(reviews.length, 2)
    const failed = reviews.find((r) => r.taskId === a.taskId)!
    assert.equal(failed.state, 'failed')
    assert.equal(reviews.find((r) => r.taskId === b.taskId)?.state, 'passed')
    const draft = both.tasks.find((t) => t.id === failed.draftId)!
    assert.equal(draft.status, 'draft')
    const old = both.tasks.find((t) => t.id === a.taskId)!
    // A Git patch cannot supply the LayerFS read checkpoint. Refuse before
    // spending a provider call or falling back to reviewing the main tree.
    c.app.offices.providers.push('codex')
    const unsupported = await write(old.id, 'ask', {
      commandId: id(),
      expectedVersion: old.version,
      employeeId: old.employeeId,
      rootId: a.rootId,
      profileVersion: 0,
      kind: 'review',
      confirmed: true,
      content: '检查候选',
    })
    assert.equal(unsupported.status, 409)
    assert.match(await unsupported.text(), /LayerFS/)
    assert.equal((await c.snapshot(w)).runs.length, both.runs.length)
    const versions = [a, b].map((p) => {
      const item = both.tasks.find((t) => t.id === p.taskId)!
      return { id: p.taskId, revisionId: item.currentRevisionId, version: item.version }
    })
    const choose = {
      commandId: id(),
      confirmed: true,
      winnerId: a.taskId,
      rationale: '更符合移动端要求',
      versions,
    }
    await denied(write(planId, 'choose', choose), 409)
    const retry = {
      ...approval(0),
      expectedVersion: old.version,
      draft: { id: draft.id, version: draft.version },
    }
    await denied(write(a.taskId, 'approve', { ...retry, draft: { ...retry.draft, version: 100 } }), 409)
    await submit(a.taskId, 'approve', retry)
    const fixed = await c.until(w, (s) => s.tasks.find((t) => t.id === a.taskId)?.status === 'in_review')
    assert.equal(fixed.tasks.find((t) => t.id === draft.id)?.status, 'cancelled')
    const updated = fixed.tasks.find((t) => t.id === a.taskId)!
    assert.notEqual(updated.currentRevisionId, old.currentRevisionId)
    assert.equal((await get()).reviews[0].state, 'passed')
    await denied(write(planId, 'choose', choose), 409)
    versions[0] = { id: a.taskId, version: updated.version, revisionId: updated.currentRevisionId }
    await submit(planId, 'choose', choose)
    await submit(planId, 'choose', choose)
    await denied(write(planId, 'choose', { ...choose, winnerId: b.taskId, commandId: id() }), 409)
    const selected = await c.snapshot(w)
    assert.equal(selected.tasks.find((t) => t.id === a.taskId)?.status, 'accepted')
    assert.equal(selected.tasks.find((t) => t.id === b.taskId)?.status, 'in_review')
    assert.equal((await get()).plans[0].chosenRevisionId, updated.currentRevisionId)
    await c.app.api.close()
    const next = await boot()
    await next.login()
    const loaded = await next.json<Collaboration>(next.get(scope(w) + '/collab'))
    assert.equal(loaded.reviews.length, 3)
    assert.equal(loaded.plans[0].winnerId, a.taskId)
  },
)

test('静态审查只读新增内容，不把补丁或潜在凭据写进结论', () => {
  const source = Buffer.from(
    [
      '--- a/test.ts',
      '+++ b/test.ts',
      '-debugger',
      '+test.only("x",work)',
      '+const password = "EXAMPLE_SECRET"',
      '+<<<<<<< local',
    ].join('\n'),
  )
  const result = inspectPatch(source)
  assert.equal(result.added, 3)
  assert.equal(result.flags.length, 3)
  assert.equal(result.blocking, true)
  assert.doesNotMatch(result.flags.join(' '), /EXAMPLE_SECRET|调试/)
})

test('负责人拆单仅提交一次只读分析，模型建议不会直接派发工单', async (t) => {
  const { c, w, task, state, get, write } = await team(t)
  const { offices, queue } = c.app
  const body = {
    commandId: id(),
    expectedVersion: task.version,
    rootId: state.roots[0].id,
    employeeId: task.employeeId,
    profileVersion: 0,
    content: '请拆分为两项工作',
    kind: 'plan' as const,
    confirmed: true as const,
  }
  await denied(write(task.id, 'ask', { ...body, confirmed: false }), 400)
  let calls = 0
  offices.providers.push('codex')
  const service = new CollaborationService(offices, queue, async (space, request) => {
    calls++
    assert.equal(space, w)
    assert.equal(request.employeeId, task.employeeId)
    assert.equal(request.profileVersion, 0)
    assert.equal(request.taskId, task.id)
    assert.equal(request.rootId, body.rootId)
    assert.match(request.prompt, /拆分为两项工作/)
    return JSON.stringify([{ title: '移动版' }, { title: '桌面版' }])
  })
  await assert.rejects(service.ask(w, task.id, { ...body, employeeId: state.employees[1].id }), /负责人/)
  await assert.rejects(service.ask(w, task.id, { ...body, profileVersion: 1 }), /配置/)
  const replies = await Promise.all([service.ask(w, task.id, body), service.ask(w, task.id, body)])
  assert.deepEqual(replies[0], replies[1])
  assert.equal(calls, 1)
  assert.equal((await get()).messages.at(-1)?.kind, 'plan')
  assert.equal((await c.snapshot(w)).tasks.length, 1)
  assert.equal((await c.snapshot(w)).runs.length, 0)
})

test('跨仓拆分绑定真实基线，禁止拿另一个仓库的授权派发', async (t) => {
  const { client: c } = await setup(t, [true, true])
  await c.login()
  const grants = (await c.lobby()).available
  const w = await c.create(
    '跨仓研发',
    grants.map((r) => r.id),
  )
  const state = await c.snapshot(w)
  const employeeId = state.employees[0].id
  const goal = await c.json<{ id: string }>(
    c.write(scope(w) + '/tasks', { commandId: id(), title: '跨仓调整', employeeId }),
    201,
  )
  const base = scope(w) + '/collab'
  const parts = state.roots.map((root, i) => ({
    rootId: root.id,
    employeeId: state.employees[i].id,
    title: '更新项目 ' + i,
  }))
  await c.json(
    c.write(base + '/' + goal.id + '/plan', { commandId: id(), kind: 'split', expectedVersion: 0, parts }),
  )
  const linked = await c.json<Collaboration>(c.get(base))
  assert.deepEqual(
    linked.parts.map((p) => p.rootId),
    parts.map((p) => p.rootId),
  )
  for (const part of linked.parts) assert.match(part.base!, /^[a-f\d]{40,64}$/)
  const job = linked.parts[0]
  const body = {
    commandId: id(),
    expectedVersion: 0,
    employeeId,
    expectedBase: job.base,
    profileVersion: 0,
    confirmed: true,
    confirmModel: true,
  }
  const url = base + '/' + job.taskId + '/approve'
  await denied(c.write(url, { ...body, rootId: linked.parts[1].rootId }), 409)
  await denied(c.write(url, { ...body, rootId: job.rootId, confirmModel: false }), 409)
  assert.equal((await c.snapshot(w)).runs.length, 0)
})
