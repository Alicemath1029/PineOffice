import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setup, scope, id, denied } from './client.js'
import { defaults, type StaffList, type StaffProfile } from '../../packages/shared/staff.js'
import { teamLimit } from '../../packages/shared/space.js'
import { dutyFor, staffFor } from '../../apps/server/domain/staff.js'

async function project(t: TestContext) {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const read = () => c.json<StaffList>(c.get(scope(w) + '/staff'))
  const write = (op: string, body: object) => c.write(scope(w) + '/staff/' + op, body)
  const submit = (op: string, body: object) =>
    c.json<{ id: string }>(write(op, body), op === 'hire' ? 201 : 200)
  const initial = await read()
  const get = (employeeId: string) => staffFor(c.app.offices, w, employeeId)
  const guard = (p: StaffProfile) => ({
    commandId: id(),
    expectedVersion: p.version,
    workspaceVersion: c.app.offices.store.office(w).version,
  })
  const retire = (p: StaffProfile, successor: StaffProfile) => ({
    ...guard(p),
    successorId: successor.id,
    confirmed: true,
  })
  const hire = (name: string) => ({
    commandId: id(),
    workspaceVersion: c.app.offices.store.office(w).version,
    name,
    role: '交付专员',
    settings: defaults('04'),
  })
  return { c, boot, w, get, guard, retire, hire, read, write, submit, initial }
}

test('默认团队可编辑换岗，模型、技能、工具、MCP 指引和外观按项目隔离，重启保留', async (t) => {
  const { c, w, boot, get, guard, write, submit, initial } = await project(t)
  const [dev, qa, delivery] = initial.profiles
  assert.deepEqual(qa.duties, ['test'])
  assert.deepEqual(delivery.duties, ['delivery'])
  const foreign = await c.create('隔离团队')
  const other = (await c.snapshot(foreign)).employees[0]
  const settings = {
    ...defaults(dev.seatKey),
    abilities: ['场景设计', '阅读测试'],
    skills: ['frontend', 'testing'],
    provider: 'claude',
    model: 'custom-model',
    tools: ['read'],
    mcp: ['delivery_checks', 'task_history'],
    tone: '简洁',
    personality: '细致',
    prompt: '避免遗漏边界',
    appearance: { hair: 'short', hairColor: '#ac5200', outfit: 'shirt', clothesColor: '#b12311' },
  }
  const body = { ...guard(dev), name: '阿红', role: '设计师', settings }
  const op = dev.id + '/update'
  await denied(write(other.id + '/update', body), 404)
  await denied(write(op, { ...body, name: qa.name }), 409)
  for (const patch of [
    { provider: 'bad' },
    { tools: ['write'] },
    { tools: ['read', 'read'] },
    { model: '--projects' },
    { mcp: ['unknown'] },
    { skills: ['file'] },
    { appearance: { ...settings.appearance, hairColor: 'red' } },
  ]) {
    await denied(write(op, { ...body, settings: { ...settings, ...patch } }), 400)
  }
  await submit(op, body)
  await submit(op, body)
  const updated = get(dev.id)
  assert.deepEqual(updated, {
    ...dev,
    ...settings,
    name: body.name,
    role: body.role,
    version: dev.version + 1,
  })
  await denied(write(op, { ...body, commandId: id() }), 409)
  await denied(write(op, { ...body, role: '再次修改' }), 409)
  await denied(write(op, { ...body, ...guard(dev) }), 409)
  assert.equal((await c.snapshot(w)).staff?.find((p) => p.id === dev.id)?.model, settings.model)
  assert.equal((await c.snapshot(foreign)).staff?.[0].model, '')
  await c.app.api.close()
  const next = await boot()
  await next.login()
  assert.deepEqual(staffFor(next.app.offices, w, dev.id), updated)
})

test('离职移交草稿和分工，保留历史关联，拒绝跨项目接任与再次派单', async (t) => {
  const { c, w, get, retire, guard, write, submit, initial, hire } = await project(t)
  const [dev, qa, delivery] = initial.profiles
  const b = await c.create('另一个项目')
  const outsider = (await c.snapshot(b)).employees[0]
  const duties = {
    commandId: id(),
    workspaceVersion: initial.workspaceVersion,
    testId: dev.id,
    deliveryId: dev.id,
  }
  await denied(write('duties', { ...duties, testId: outsider.id }), 404)
  await submit('duties', duties)
  assert.deepEqual(get(dev.id).duties, ['test', 'delivery'])
  const { task, path, body } = await c.sample(w)
  const old = await c.json<{ id: string }>(
    c.write(scope(w) + '/tasks', { commandId: id(), employeeId: dev.id, title: '历史工单' }),
    201,
  )
  await c.json(
    c.write(scope(w) + '/board/' + old.id + '/cancel', {
      commandId: id(),
      expectedVersion: 0,
      confirmed: true,
    }),
  )
  const action = dev.id + '/retire'
  const data = retire(get(dev.id), qa)
  await denied(write(action, { ...data, confirmed: false }), 400)
  await denied(write(action, { ...data, successorId: outsider.id }), 409)
  await denied(write(action, { ...data, successorId: dev.id }), 409)
  await submit(action, data)
  await submit(action, data)
  const state = await c.snapshot(w)
  assert.equal(state.employees.length, 2)
  assert.equal(state.alumni?.[0].id, dev.id)
  assert.equal(state.tasks.find((t) => t.id === old.id)?.employeeId, dev.id)
  assert.equal(state.tasks.find((t) => t.id === task.id)?.employeeId, qa.id)
  assert.equal(state.tasks.find((t) => t.id === task.id)?.version, task.version + 1)
  assert.ok(get(dev.id).retiredAt)
  assert.equal(dutyFor(c.app.offices, w, 'test').id, qa.id)
  assert.equal(dutyFor(c.app.offices, w, 'delivery').id, qa.id)
  await denied(write(action, retire(get(dev.id), delivery)), 404)
  await denied(c.write(path, { ...body, expectedVersion: task.version + 1 }), 409)
  await denied(
    c.write(scope(w) + '/tasks', { commandId: id(), title: '错误派发', employeeId: dev.id }),
    409,
  )
  await denied(
    c.write(scope(w) + '/board/' + task.id + '/edit', {
      commandId: id(),
      expectedVersion: task.version + 1,
      title: '错误转交',
      employeeId: dev.id,
      priority: 1,
      parent: null,
    }),
    409,
  )
  const newHire = await submit('hire', hire('阿圆'))
  assert.equal(get(newHire.id).seatKey, dev.seatKey)
  assert.deepEqual(get(newHire.id).duties, [])
  await denied(
    write(dev.id + '/update', {
      ...guard(get(dev.id)),
      name: '不可修改',
      role: dev.role,
      settings: defaults(dev.seatKey),
    }),
    404,
  )
  assert.equal((await c.snapshot(w)).alumni?.[0].name, dev.name)
})

test('旧项目第七人启用协作区，兼任两职及最后一人保护保持不变', async (t) => {
  const { c, w, initial, hire, write, submit, retire, get } = await project(t)
  const [dev, qa, delivery] = initial.profiles
  await submit(qa.id + '/retire', retire(qa, dev))
  await submit(delivery.id + '/retire', retire(delivery, dev))
  assert.deepEqual(get(dev.id).duties, ['test', 'delivery'])
  await denied(write(dev.id + '/retire', retire(dev, qa)), 409)
  const body = hire('产品负责人')
  assert.deepEqual(await submit('hire', body), await submit('hire', body))
  for (const name of ['小鱼', '小草', '小树', '飞飞']) await submit('hire', hire(name))
  const state = await c.snapshot(w)
  assert.equal(new Set(state.employees.map((p) => p.seatKey)).size, 6)
  assert.equal(state.alumni?.length, 2)
  assert.equal(state.space, undefined)
  await submit('hire', hire('第七名'))
  const expanded = await c.snapshot(w)
  assert.equal(expanded.space?.dynamic, false)
  assert.deepEqual(
    expanded.space?.slots.map((d) => d.area),
    [0, 0, 0, 0, 0, 0, 1],
  )
  assert.equal(expanded.employees[6].seatKey, '07')
  assert.deepEqual(expanded.employees.slice(0, 6), state.employees)
  for (let i = 7; i < teamLimit; i++) await submit('hire', hire('新同事' + i))
  await denied(write('hire', hire('超出上限')), 409)
  const full = await c.snapshot(w)
  assert.equal(new Set(full.employees.map((p) => p.seatKey)).size, teamLimit)
  assert.equal(new Set(full.space!.slots.map((d) => d.area + '-' + d.index)).size, teamLimit)
})

test('待验收、退回修改、执行和未知结果期间禁止解雇，归档后不允许修改档案', async (t) => {
  const { c, w, initial, guard, write, retire } = await project(t)
  const [dev, qa] = initial.profiles
  const state = await c.snapshot(w)
  const store = c.app.offices.store
  const task = state.tasks[0]
  const op = dev.id + '/retire'
  for (const status of ['in_review', 'changes_requested', 'active']) {
    store.run('UPDATE tasks SET status=? WHERE id=?', status, task.id)
    await denied(write(op, retire(dev, qa)), 409)
  }
  store.run("UPDATE tasks SET status='draft' WHERE id=?", task.id)
  const run = id()
  store.run(
    "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,read_root_id,attempt,status) VALUES(?,?,?,?,'review','read',?,1,'unknown')",
    run,
    w,
    task.id,
    qa.id,
    state.roots[0].id,
  )
  await denied(write(op, retire(dev, qa)), 409)
  await denied(write(qa.id + '/retire', retire(qa, dev)), 409)
  await denied(
    write(qa.id + '/update', { ...guard(qa), name: '修改', role: qa.role, settings: defaults(qa.seatKey) }),
    409,
  )
  store.run("UPDATE runs SET status='interrupted' WHERE id=?", run)
  await c.json(
    c.write(
      scope(w),
      { commandId: id(), expectedVersion: state.workspace.version, status: 'archived' },
      'PATCH',
    ),
  )
  await denied(write(op, retire(dev, qa)), 409)
})
