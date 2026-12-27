import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { CodexResult } from '../../apps/server/codex/index.js'
import { createApp } from '../../apps/server/http/app.js'
import { migrations } from '../../apps/server/store/migrations.js'
import { Client, denied, id, scope, setup } from './client.js'

const notes = (w: string) => scope(w) + '/notes'
const edit = (w: string, n: string) => notes(w) + '/' + n + '/update'
const remove = (w: string, n: string) => notes(w) + '/' + n + '/delete'
async function add(c: Client, w: string, employeeId: string | null, content: string) {
  const result = await c.json<{ id: string }>(c.write(notes(w), { commandId: id(), employeeId, content }))
  assert.deepEqual(Object.keys(result), ['id'])
  return result.id
}

test('手动记忆按项目与员工隔离，正文不进入事件或幂等回执，删除后重试不会恢复', async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const b = await c.create('记账应用')
  const aBefore = await c.snapshot(w)
  const bBefore = await c.snapshot(b)
  const aStaff = aBefore.employees[0],
    bStaff = bBefore.employees[0]
  assert.equal(aStaff.name, bStaff.name)
  assert.deepEqual(aBefore.notes, [])
  assert.deepEqual(bBefore.notes, [])
  const body = { commandId: id(), employeeId: aStaff.id, content: '  松林专属记录\n只在森林中使用。  ' }
  const saved = await c.json<{ id: string }>(c.write(notes(w), body))
  assert.deepEqual(Object.keys(saved), ['id'])
  assert.deepEqual(await c.json(c.write(notes(w), body)), saved)
  await denied(c.write(notes(w), { ...body, content: '尝试覆盖' }), 409)
  await denied(c.write(notes(b), body), 409)
  await denied(c.write(notes(b), { ...body, commandId: id() }), 404)
  const project = await add(c, w, null, '整间办公室的决策')
  const first = await c.snapshot(w)
  const privateItem = first.notes.find((note) => note.id === saved.id)!
  assert.ok(privateItem.updatedAt > 0)
  assert.deepEqual(privateItem, {
    id: saved.id,
    employeeId: aStaff.id,
    version: 0,
    content: body.content.trim(),
    updatedAt: privateItem.updatedAt,
  })
  assert.equal(first.notes.find((note) => note.id === project)!.employeeId, null)
  assert.equal(first.events.filter((e) => e.type === 'note.created').length, 2)
  assert.deepEqual(await c.snapshot(b), bBefore)
  const changes = { commandId: id(), expectedVersion: 0, content: '松林专属修订记录' }
  await denied(c.write(edit(b, saved.id), changes), 404)
  await denied(c.write(remove(b, saved.id), { commandId: id(), expectedVersion: 0 }), 404)
  const competing = await Promise.all([
    c.write(edit(w, saved.id), changes),
    c.write(edit(w, saved.id), { ...changes, commandId: id() }),
  ])
  assert.deepEqual(competing.map((result) => result.status).sort(), [200, 409])
  assert.deepEqual(await competing.find((response) => response.ok)!.json(), saved)
  const after = await c.snapshot(w)
  const changed = after.notes.find((note) => note.id === saved.id)!
  assert.equal(changed.version, 1)
  assert.equal(changed.content, changes.content)
  assert.ok(changed.updatedAt > privateItem.updatedAt)
  await denied(c.write(remove(w, saved.id), { commandId: id(), expectedVersion: 0 }), 409)
  const db = c.app.offices.store
  assert.throws(
    () => db.run('UPDATE notes SET employee_id=NULL,version=version+1 WHERE id=?', saved.id),
    /scope/,
  )
  assert.throws(
    () =>
      db.run(
        'INSERT INTO notes(id,workspace_id,employee_id,content) VALUES (?,?,?,?)',
        id(),
        b,
        aStaff.id,
        'invalid',
      ),
    /FOREIGN KEY/,
  )
  assert.throws(() => db.run('UPDATE notes SET content=? WHERE id=?', 'invalid', saved.id), /version/)
  assert.throws(
    () =>
      db.transaction(() => {
        c.app.offices.memory.remove(w, saved.id, { commandId: id(), expectedVersion: 1 })
        throw new Error('abort')
      }),
    /abort/,
  )
  assert.deepEqual(await c.snapshot(w), after)
  await c.app.api.close()
  const next = await boot()
  await next.login()
  assert.deepEqual((await next.snapshot(w)).notes, after.notes)
  const del = { commandId: id(), expectedVersion: 1 }
  assert.deepEqual(await next.json(next.write(remove(w, saved.id), del)), saved)
  assert.deepEqual(await next.json(next.write(remove(w, saved.id), del)), saved)
  assert.deepEqual(await next.json(next.write(notes(w), body)), saved)
  await denied(next.write(remove(w, saved.id), { ...del, commandId: id() }), 404)
  const remaining = await next.snapshot(w)
  assert.deepEqual(
    remaining.notes.map((note) => note.id),
    [project],
  )
  assert.equal(remaining.events.filter((e) => e.type === 'note.updated').length, 1)
  assert.equal(remaining.events.filter((e) => e.type === 'note.deleted').length, 1)
  const store = next.app.offices.store
  const history = JSON.stringify([
    store.all('SELECT * FROM events'),
    store.all('SELECT * FROM commands'),
    await next.lobby(),
    await next.snapshot(b),
  ])
  assert.doesNotMatch(history, /松林专属|只在森林中使用|整间办公室的决策/)
})

test('校验明确归属、正文、版本与每间办公室 64 条限额。归档只读，恢复暂停后可整理', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const b = await c.create('独立项目')
  const before = await c.snapshot(w)
  const body = { commandId: id(), employeeId: null, content: '决定' }
  const invalid = [
    { employeeId: undefined },
    { employeeId: '' },
    { employeeId: '../staff' },
    { content: '' },
    { content: ' \n ' },
    { content: 'a'.repeat(501) },
    { content: 'a\0b' },
    { content: 'a\ud800b' },
    { workspaceId: b },
    { expectedVersion: 0 },
  ]
  for (const change of invalid) await denied(c.write(notes(w), { ...body, ...change }), 400)
  await denied(c.write(notes(w), body, 'POST', { 'x-pine-csrf': '' }), 403)
  assert.deepEqual(await c.snapshot(w), before)
  const first = await add(c, w, before.employees[0].id, '甲'.repeat(500))
  await denied(c.write(edit(w, first), { ...body, expectedVersion: 0 }), 400)
  await denied(c.write(edit(w, first), { commandId: id(), content: '无版本' }), 400)
  await denied(c.write(edit(w, first), { commandId: id(), expectedVersion: -1, content: '旧版本' }), 400)
  await denied(c.write(remove(w, first), { commandId: id(), expectedVersion: 0, content: '无效字段' }), 400)
  for (let i = 1; i < 64; i++) await add(c, w, null, '决策 ' + i)
  await denied(c.write(notes(w), body), 409)
  assert.equal((await c.snapshot(w)).notes.length, 64)
  assert.throws(
    () =>
      c.app.offices.store.run(
        'INSERT INTO notes(id,workspace_id,content) VALUES (?,?,?)',
        id(),
        w,
        'overflow',
      ),
    /capacity/,
  )
  await add(c, b, null, '不同的办公室')
  const set = async (status: string) => {
    const version = (await c.snapshot(w)).workspace.version
    await c.json(c.write(scope(w), { commandId: id(), status, expectedVersion: version }, 'PATCH'))
  }
  await set('archived')
  await denied(c.write(edit(w, first), { commandId: id(), expectedVersion: 0, content: '归档修改' }), 409)
  await denied(c.write(remove(w, first), { commandId: id(), expectedVersion: 0 }), 409)
  assert.equal((await c.snapshot(w)).notes.length, 64)
  await set('paused')
  await c.json(c.write(remove(w, first), { commandId: id(), expectedVersion: 0 }))
  await c.json(c.write(notes(w), body))
  assert.equal((await c.snapshot(w)).notes.length, 64)
})

for (const version of [1, 2])
  test('v' + version + ' 数据库升级失败时仍能读取历史，记忆为空且不能写入', async (t) => {
    const data = await mkdtemp(join(tmpdir(), 'pine-legacy-memory-'))
    t.after(() => rm(data, { recursive: true, force: true }))
    const db = new DatabaseSync(join(data, 'studio.sqlite'))
    try {
      db.exec(migrations.slice(0, version).join('\n'))
      db.exec("INSERT INTO workspaces(id,name) VALUES ('old','旧项目'); PRAGMA user_version=" + version)
    } finally {
      db.close()
    }
    // Fail a later migration in this isolated test process. None of v3's
    // tables should survive the rollback, even for an otherwise valid v2.
    migrations.push('INSERT INTO missing_table VALUES (1);')
    const app = await createApp({ data }).finally(() => migrations.pop())
    try {
      const c = new Client(app, await app.api.listen({ host: '127.0.0.1', port: 0 }))
      await c.login()
      assert.equal((await c.lobby()).readOnly, true)
      assert.equal(app.offices.store.version, version)
      assert.deepEqual((await c.snapshot('old')).notes, [])
      await denied(c.write(notes('old'), { commandId: id(), employeeId: null, content: '不得写入' }), 503)
      assert.equal(app.offices.store.one("SELECT 1 FROM sqlite_schema WHERE name='notes'"), undefined)
    } finally {
      await app.api.close()
    }
  })

// Only the model process is replaced. Dispatch, command transactions,
// SQL references and task ordering use the live application and Git copies.
async function withModel(t: TestContext) {
  const data = await mkdtemp(join(tmpdir(), 'pine-selected-memory-'))
  const prompts: string[] = []
  const complete: ((result: CodexResult) => void)[] = []
  const app = await createApp({
    data,
    codex: true,
    start(options) {
      const result = new Promise<CodexResult>((resolve) => complete.push(resolve))
      const finish = complete.at(-1)!
      prompts.push(options.prompt)
      options.onIdentity(id(), id())
      return {
        result,
        async steer() {},
        async interrupt() {
          finish({ status: 'interrupted', text: '已停止' })
        },
        dispose() {
          finish({ status: 'interrupted', text: '已关闭' })
        },
      }
    },
  })
  t.after(async () => {
    try {
      await app.api.close()
    } finally {
      await rm(data, { recursive: true, force: true })
    }
  })
  const c = new Client(app, await app.api.listen({ host: '127.0.0.1', port: 0 }))
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const employees = (await c.snapshot(w)).employees
  const sample = await c.sample(w)
  const start = {
    mode: 'read',
    expectedVersion: sample.task.version,
    rootId: sample.body.rootId,
    expectedBase: sample.body.expectedBase,
    employeeId: employees[0].id,
    commandId: id(),
    confirmModel: true,
  }
  const waitFor = async (check: () => boolean) => {
    const end = Date.now() + 12_000
    while (!check()) {
      assert.ok(Date.now() < end, '等待受控执行超时')
      await sleep(12)
    }
  }
  return { c, w, employees, start, sample, prompts, complete, waitFor }
}

test('只有主动选择的项目与本人记忆进入本轮上下文，模型不会自动写入，引用仅保留 ID 和版本', async (t) => {
  const { c, w, employees, start, sample, prompts, complete, waitFor } = await withModel(t)
  const b = await c.create('跨项目边界')
  const project = await add(c, w, null, '项目内共享决策')
  const staff = await add(c, w, start.employeeId, '当前工程师确认的记录')
  const other = await add(c, w, employees[1].id, '另一位工程师的记录')
  const unselected = await add(c, w, null, '未选择的项目记录')
  const outside = await add(c, b, null, '另一个工作空间的记录')
  const state = await c.snapshot(w)
  const selected = [
    { id: project, version: 0 },
    { id: staff, version: 0 },
  ]
  await denied(c.write(sample.path, { ...sample.body, notes: selected }), 409)
  for (const refs of [
    [{ id: other, version: 0 }],
    [{ id: outside, version: 0 }],
    [{ id: staff, version: 1 }],
    [...selected, ...selected],
  ]) {
    await denied(c.write(sample.path, { ...start, notes: refs }), 409)
  }
  await denied(c.write(sample.path, { ...start, notes: Array(9).fill(selected[0]) }), 400)
  assert.deepEqual(await c.snapshot(w), state)
  const run = await c.json<{ id: string }>(c.write(sample.path, { ...start, notes: selected }), 202)
  await waitFor(() => prompts.length === 1)
  assert.match(prompts[0], /项目内共享决策/)
  assert.match(prompts[0], /当前工程师确认的记录/)
  assert.doesNotMatch(prompts[0], /另一位工程师的记录|未选择的项目记录|另一个工作空间的记录/)
  const store = c.app.offices.store
  assert.throws(() => store.run('INSERT INTO run_notes VALUES(?,?,?)', run.id, other, 0), /scope/)
  assert.throws(() => store.run('INSERT INTO run_notes VALUES(?,?,?)', run.id, outside, 0), /scope/)
  assert.throws(() => store.run('INSERT INTO run_notes VALUES(?,?,?)', run.id, unselected, 9), /version/)
  complete[0]({ status: 'completed', text: '追加一条记忆的建议' })
  const answered = await c.until(w, (x) => x.tasks[0].status === 'answered')
  assert.deepEqual(answered.notes, state.notes)
  const second = { ...start, commandId: id(), expectedVersion: answered.tasks[0].version }
  await c.json(c.write(sample.path, second), 202)
  await waitFor(() => prompts.length === 2)
  assert.doesNotMatch(
    prompts[1],
    /项目内共享决策|当前工程师确认的记录|另一位工程师的记录|未选择的项目记录|另一个工作空间的记录/,
  )
  complete[1]({ status: 'completed', text: '完成' })
  await c.until(w, (x) => x.tasks[0].status === 'answered')
  await c.json(c.write(remove(w, project), { commandId: id(), expectedVersion: 0 }))
  const refs = store.all<{ runId: string; noteId: string; noteVersion: number }>('SELECT * FROM run_notes')
  assert.deepEqual(refs.map((r) => r.noteId).sort(), [project, staff].sort())
  assert.ok(refs.every((r) => r.runId === run.id && r.noteVersion === 0))
  assert.doesNotMatch(
    JSON.stringify([refs, store.all('SELECT * FROM events'), store.all('SELECT * FROM commands')]),
    /项目内共享决策|当前工程师确认的记录/,
  )
})

test('排队期间编辑已选记忆，旧版本无法在用户不知情时送入模型', async (t) => {
  const { c, w, start, sample, prompts, complete, waitFor } = await withModel(t)
  const selected = await add(c, w, null, '此前授权的内容')
  await c.json(c.write(sample.path, start), 202)
  await waitFor(() => prompts.length === 1)
  const task = await c.json<{ id: string }>(
    c.write(scope(w) + '/tasks', { commandId: id(), title: '排队验证', employeeId: start.employeeId }),
    201,
  )
  const waiting = await c.json<{ id: string }>(
    c.write(scope(w) + '/tasks/' + task.id + '/runs', {
      ...start,
      commandId: id(),
      notes: [{ id: selected, version: 0 }],
    }),
    202,
  )
  assert.equal((await c.snapshot(w)).runs.find((r) => r.id === waiting.id)?.status, 'queued')
  await c.json(
    c.write(edit(w, selected), { commandId: id(), expectedVersion: 0, content: '修改后未确认的内容' }),
  )
  complete[0]({ status: 'completed', text: '首轮完成' })
  const done = await c.until(w, (x) => x.runs.some((r) => r.id === waiting.id && r.status === 'failed'))
  assert.match(done.runs.find((r) => r.id === waiting.id)!.result, /记忆已变更/)
  assert.equal(prompts.length, 1)
})
