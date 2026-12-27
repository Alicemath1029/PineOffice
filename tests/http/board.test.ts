import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { migrations } from '../../apps/server/store/migrations.js'
import { type Task } from '../../packages/shared/index.js'
import { type BoardData } from '../../packages/shared/board.js'
import { setup, id, scope, denied, type Client } from './client.js'

const base = (w: string) => scope(w) + '/board'
const board = (c: Client, w: string) => c.json<BoardData>(c.get(base(w)))
const item = (w: string, taskId: string, op: string) => base(w) + '/' + taskId + '/' + op
const guard = (task: Task) => ({ commandId: id(), expectedVersion: task.version })
const edit = (task: Task) => ({
  ...guard(task),
  title: task.title,
  details: task.details || undefined,
  employeeId: task.employeeId,
  parent: null,
  priority: 1,
})
const confirm = (task: Task) => ({ ...guard(task), confirmed: true })

async function project(t: TestContext) {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const state = await c.snapshot(w)
  const task = state.tasks[0]
  const get = async (taskId: string) => (await c.snapshot(w)).tasks.find((t) => t.id === taskId)!
  const write = (taskId: string, op: string, body: object) => c.write(item(w, taskId, op), body)
  const submit = (taskId: string, op: string, body: object) =>
    c.json<{ id: string }>(write(taskId, op, body))
  return { c, boot, w, state, task, get, write, submit }
}

test('工单修改校验成员、版本、字段和空间，重复请求不重复生效', async (t) => {
  const { c, w, state, task, get, write, submit } = await project(t)
  assert.deepEqual(await board(c, w), { entries: [], cursor: state.cursor })
  const b = await c.create('另一个项目')
  const other = (await c.snapshot(b)).employees[0].id
  const foreign = await c.json<{ id: string }>(
    c.write(scope(b) + '/tasks', { commandId: id(), title: '外部工单', employeeId: other }),
    201,
  )
  const body = {
    ...edit(task),
    title: '  规格选择  ',
    details: '测试缺货选项',
    employeeId: state.employees[1].id,
    priority: 2,
  }
  await denied(c.write(item(b, task.id, 'edit'), { ...body, employeeId: other }), 404)
  await denied(write(task.id, 'edit', { ...body, employeeId: other }), 409)
  await denied(write(task.id, 'edit', { ...body, parent: { id: foreign.id, version: 0 } }), 404)
  for (const bad of [
    { title: '  ' },
    { priority: 4 },
    { status: 'accepted' },
    { expectedVersion: undefined },
  ]) {
    await denied(write(task.id, 'edit', { ...body, ...bad }), 400)
  }
  assert.equal((await c.snapshot(w)).cursor, state.cursor)
  assert.deepEqual(await submit(task.id, 'edit', body), { id: task.id })
  const updated = await get(task.id)
  assert.equal(updated.title, '规格选择')
  assert.equal(updated.details, body.details)
  assert.equal(updated.employeeId, state.employees[1].id)
  assert.equal(updated.version, task.version + 1)
  const meta = await board(c, w)
  assert.deepEqual(meta.entries, [{ taskId: task.id, priority: 2, parentId: null }])
  assert.deepEqual((await board(c, b)).entries, [])
  await submit(task.id, 'edit', body)
  await denied(write(task.id, 'edit', { ...body, title: '复用编号' }), 409)
  await denied(write(task.id, 'edit', { ...body, commandId: id() }), 409)
  await denied(write(task.id, 'priority', { ...guard(task), priority: 1 }), 409)
  await denied(write(task.id, 'cancel', confirm(task)), 409)
  await denied(write(task.id, 'delete', confirm(task)), 409)
  assert.deepEqual(await board(c, w), meta)
  const responses = await Promise.all(
    [0, 3].map((priority) => write(task.id, 'priority', { ...guard(updated), priority })),
  )
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  assert.equal((await get(task.id)).version, task.version + 2)
})

test('创建子任务原子写入，父项版本受保护，拒绝多层环和误删整棵任务树', async (t) => {
  const { c, w, task, get, write, submit } = await project(t)
  const child = { ...guard(task), employeeId: task.employeeId, title: '子任务', priority: 3 }
  const sub = await submit(task.id, 'children', child)
  assert.deepEqual(await submit(task.id, 'children', child), sub)
  await denied(write(task.id, 'children', { ...child, commandId: id() }), 409)
  const grand = await submit(sub.id, 'children', { ...child, ...guard(await get(sub.id)), title: '孙任务' })
  const parent = await get(task.id)
  assert.equal(parent.version, task.version + 1)
  await denied(write(task.id, 'delete', confirm(parent)), 409)
  for (const target of [task.id, sub.id, grand.id]) {
    const link = await get(target)
    await denied(
      write(task.id, 'edit', { ...edit(parent), parent: { id: target, version: link.version } }),
      409,
    )
  }
  assert.equal((await c.snapshot(w)).tasks.length, 3)
  await submit(sub.id, 'priority', { ...guard(await get(sub.id)), priority: 0 })
  assert.deepEqual(
    (await board(c, w)).entries.find((e) => e.taskId === sub.id),
    { taskId: sub.id, parentId: task.id, priority: 0 },
  )
  await submit(sub.id, 'edit', edit(await get(sub.id)))
  assert.equal((await get(parent.id)).version, parent.version + 1)
  const detached = await get(sub.id)
  await denied(
    write(sub.id, 'edit', { ...edit(detached), parent: { id: parent.id, version: task.version } }),
    409,
  )
  const current = await get(parent.id)
  await submit(sub.id, 'edit', { ...edit(detached), parent: { id: parent.id, version: current.version } })
  await submit(task.id, 'cancel', confirm(await get(task.id)))
  assert.equal((await get(task.id)).status, 'cancelled')
  assert.equal((await get(sub.id)).status, 'draft')
  assert.equal((await board(c, w)).entries.find((e) => e.taskId === sub.id)?.parentId, parent.id)
  await denied(write(task.id, 'delete', confirm(await get(task.id))), 409)
  await denied(write(task.id, 'cancel', confirm(await get(task.id))), 409)
})

test('未执行草稿需确认删除，保留审计但无法列出、更新或派发，重启后仍生效', async (t) => {
  const { c, w, task, boot, write, submit } = await project(t)
  const sample = await c.sample(w)
  const body = confirm(task)
  await denied(write(task.id, 'delete', { ...body, confirmed: false }), 400)
  await denied(write(task.id, 'cancel', guard(task)), 400)
  await submit(task.id, 'delete', body)
  const after = await c.snapshot(w)
  assert.deepEqual(after.tasks, [])
  assert.deepEqual((await board(c, w)).entries, [])
  assert.equal(after.events[0].type, 'task.deleted')
  assert.equal(after.events[0].taskId, null)
  assert.equal((await c.lobby()).workspaces[0].open, 0)
  await submit(task.id, 'delete', body)
  const s = c.app.offices.store
  assert.equal(
    s.need<{ n: number }>("SELECT count(*) n FROM events WHERE task_id=? AND type='task.deleted'", task.id)
      .n,
    1,
  )
  assert.throws(() => s.run("UPDATE tasks SET status='draft' WHERE id=?", task.id), /already deleted/)
  await denied(write(task.id, 'edit', { ...edit(task), expectedVersion: task.version + 1 }), 404)
  await denied(c.write(sample.path, { ...sample.body, expectedVersion: task.version + 1 }), 404)
  await c.app.api.close()
  const next = await boot()
  await next.login()
  assert.deepEqual((await next.snapshot(w)).tasks, [])
  await denied(next.write(item(w, task.id, 'priority'), { ...guard(task), priority: 3 }), 404)
})

test('有排队、执行、待核对或待交接记录的工单不可修改，历史运行阻止草稿删除', async (t) => {
  const { c, w, state, task, write } = await project(t)
  const s = c.app.offices.store
  const run = id()
  s.run(
    "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,read_root_id,attempt) VALUES(?,?,?,?,'review','read',?,1)",
    run,
    w,
    task.id,
    task.employeeId,
    state.roots[0].id,
  )
  for (const status of ['queued', 'running', 'waiting_approval', 'unknown', 'completed']) {
    s.run(
      'UPDATE runs SET status=?,followup=? WHERE id=?',
      status,
      status === 'completed' ? 'pending' : null,
      run,
    )
    await denied(write(task.id, 'edit', { ...edit(task), title: '不要覆盖' }), 409)
    await denied(write(task.id, 'priority', { ...guard(task), priority: 2 }), 409)
    await denied(write(task.id, 'cancel', confirm(task)), 409)
    await denied(write(task.id, 'delete', confirm(task)), 409)
  }
  s.run('UPDATE runs SET followup=NULL WHERE id=?', run)
  await denied(write(task.id, 'delete', confirm(task)), 409)
  assert.equal((await c.snapshot(w)).cursor, state.cursor)
})

test('暂停时可管理草稿，归档后所有写入锁定', async (t) => {
  const { c, w, task, state, get, submit, write } = await project(t)
  const status = (status: string, expectedVersion: number) =>
    c.json(c.write(scope(w), { commandId: id(), status, expectedVersion }, 'PATCH'))
  await status('paused', state.workspace.version)
  await submit(task.id, 'priority', { ...guard(task), priority: 3 })
  await status('archived', (await c.snapshot(w)).workspace.version)
  const archived = await get(task.id)
  await denied(write(task.id, 'priority', { ...guard(archived), priority: 2 }), 409)
  await denied(write(task.id, 'edit', { ...edit(archived), title: '禁止修改' }), 409)
  await denied(write(task.id, 'cancel', confirm(archived)), 409)
  await denied(write(task.id, 'delete', confirm(archived)), 409)
  assert.equal((await board(c, w)).entries[0].priority, 3)
})

test('调度优先选择紧急工单，仍先执行该工单的基线验证', async (t) => {
  const { c, w, task, submit } = await project(t)
  const { body } = await c.sample(w)
  const second = await c.json<{ id: string }>(
    c.write(scope(w) + '/tasks', {
      title: '优先执行',
      employeeId: task.employeeId,
      commandId: id(),
    }),
    201,
  )
  await submit(second.id, 'priority', { commandId: id(), expectedVersion: 0, priority: 3 })
  const { queue, offices } = c.app
  // Put the two dispatches in the same transaction so neither has started yet.
  offices.store.transaction(() => {
    const input = { ...body, confirmModel: false, mode: 'sample' as const }
    queue.dispatch(w, task.id, input)
    queue.dispatch(w, second.id, { ...input, commandId: id(), expectedVersion: 1 })
  })
  queue.kick()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const first = offices.store.need<{ taskId: string; mode: string }>(
    "SELECT r.task_id,r.mode FROM events e JOIN runs r ON r.id=e.run_id WHERE e.type='run.starting' ORDER BY e.seq LIMIT 1",
  )
  assert.deepEqual(first, { taskId: second.id, mode: 'verify' })
})

test('旧版升级回退时看板仍能打开，禁止写入', async (t) => {
  const { boot, config } = await setup(t)
  const data = config.data + '-legacy'
  await mkdir(data, { mode: 0o700 })
  const db = new DatabaseSync(join(data, 'studio.sqlite'))
  try {
    db.exec(migrations[0])
    db.exec(`PRAGMA user_version=1;
      INSERT INTO workspaces(id,name) VALUES ('old','旧版项目');
      INSERT INTO employees VALUES ('member','old','01','小屿','开发');
      INSERT INTO tasks(id,workspace_id,employee_id,title) VALUES ('task','old','member','旧工单');
      CREATE TABLE reports (id TEXT PRIMARY KEY) STRICT;`)
  } finally {
    db.close()
  }
  const legacy = await boot({ ...config, data })
  await legacy.login()
  assert.equal((await legacy.lobby()).readOnly, true)
  assert.deepEqual(await board(legacy, 'old'), { entries: [], cursor: 0 })
  const task = (await legacy.snapshot('old')).tasks[0]
  await denied(legacy.write(item('old', task.id, 'delete'), confirm(task)), 503)
})
