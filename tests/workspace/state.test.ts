import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { statePage } from '../../apps/server/domain/state.js'
import { uid } from '../../apps/server/store/index.js'
import { mergeState } from '../../packages/shared/state.js'
import { setup } from './fixture.js'

test('历史分页按事件游标同步，三千条长答复按需读取且保留在途工单', async (t) => {
  const f = await setup(t)
  const {
    w,
    rootId,
    app: { offices: o },
  } = f
  const s = o.store
  const employeeId = o.team(w)[0].id
  const base = (await o.inspect(w, rootId, false)).info.base
  const text = '历史结果'.repeat(250)
  const old = uid()
  const { id: active } = s.transaction(() => o.newTask(w, { title: '等候审批', employeeId }))
  s.transaction(() => {
    for (let n = 0; n < 3000; n++) {
      const id = n ? uid() : old
      s.run(
        "INSERT INTO tasks(id,workspace_id,title,employee_id,details,status) VALUES(?,?,?,?,?,'answered')",
        id,
        w,
        '历史分析' + n,
        employeeId,
        '摘要'.repeat(100),
      )
      s.run(
        "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,read_root_id,base,status,result,ended_at) VALUES(?,?,?,?,'review','read',1,?,?,'completed',?,?)",
        uid(),
        w,
        id,
        employeeId,
        rootId,
        base,
        text,
        Date.now(),
      )
    }
  })
  const start = performance.now()
  const first = statePage(o, w, { view: 'recent' })
  const size = Buffer.byteLength(JSON.stringify(first))
  t.diagnostic('首屏 ' + size + ' bytes，组装与序列化 ' + (performance.now() - start).toFixed(1) + ' ms')
  assert.ok(size < 120000)
  assert.equal(first.runs.length, 40)
  assert.ok(first.tasks.some((t) => t.id === active))
  assert.ok(!first.tasks.some((t) => t.id === old))
  const next = { view: 'recent', generation: first.sync.generation, after: first.cursor }
  const idle = statePage(o, w, next)
  assert.equal(idle.tasks.length + idle.runs.length + idle.events.length, 0)
  assert.ok(Buffer.byteLength(JSON.stringify(idle)) < 16000)
  const older = statePage(o, w, { ...next, before: first.sync.before })
  const loaded = mergeState(first, older)
  assert.equal(loaded.runs.length, 80)
  assert.equal(new Set(loaded.runs.map((r) => r.id)).size, 80)
  const detail = statePage(o, w, { ...next, detail: old })
  assert.deepEqual(
    detail.runs.map((r) => r.result),
    [text],
  )
  const another = s.transaction(() => o.create('其他工作室', [])).id
  const foreign = statePage(o, another, { view: 'recent', detail: old })
  assert.equal(foreign.sync.detail, undefined)
  assert.ok(!JSON.stringify(foreign).includes(text))
  assert.equal(o.snapshot(w).runs.length, 3000)
  s.transaction(() => {
    s.event(w, 'task.deleted', '删除草稿', active)
    s.run('INSERT INTO task_board(workspace_id,task_id,deleted_at) VALUES(?,?,?)', w, active, Date.now())
  })
  const delta = statePage(o, w, next)
  assert.equal(delta.events.length, 1)
  assert.deepEqual(delta.sync.removed, [active])
  const deleted = mergeState(loaded, delta)
  assert.ok(deleted.tasks.every((t) => t.id !== active))
  assert.ok(deleted.events.every((e) => e.taskId !== active))
  assert.equal(deleted.sync.before, loaded.sync.before)
  s.transaction(() => {
    for (let i = 0; i < 122; i++) s.event(w, 'note.added', '新增记录')
  })
  assert.equal(statePage(o, w, next).sync.reset, true)
  const restarted = await f.restart()
  const reset = statePage(restarted, w, { ...next, after: restarted.snapshot(w).cursor, before: 1 })
  assert.ok(reset.sync.reset)
  assert.equal(reset.runs.length, 40)
})

test('增量替换同一工单的修订证据，文件列表只在查看详情时返回', async (t) => {
  const f = await setup(t)
  const {
    w,
    app: { offices: o },
  } = f
  const first = statePage(o, w, { view: 'recent' })
  const { id } = await f.run()
  const delta = statePage(o, w, { view: 'recent', generation: o.generation, after: first.cursor })
  assert.equal(delta.sync.reset, false)
  const revision = delta.revisions.find((r) => r.taskId === id)!
  assert.deepEqual(revision.files, [])
  assert.ok(revision.fileCount)
  const summary = mergeState(first, delta)
  const detail = statePage(o, w, {
    view: 'recent',
    generation: o.generation,
    after: summary.cursor,
    detail: id,
  })
  const merged = mergeState(summary, detail)
  assert.equal(merged.revisions.find((r) => r.id === revision.id)?.files.length, revision.fileCount)
  for (const key of ['checks', 'artifacts', 'revisions', 'runs'] as const)
    assert.equal(merged[key].length, o.snapshot(w)[key].length)
})
