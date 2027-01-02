import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Store } from '../../apps/server/store/index.js'
import { migrations } from '../../apps/server/store/migrations.js'
import { lockRestored } from '../../apps/server/store/emergency-schema.js'
import { Offices } from '../../apps/server/domain/offices.js'
import { Lodge } from '../../apps/server/domain/lodge.js'
import { LayerBackend } from '../../apps/server/workspace/layer-backend.js'
import { defaults } from '../../packages/shared/staff.js'

function directory(t: TestContext) {
  const data = mkdtempSync(join(tmpdir(), 'pine-lodge-'))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  return data
}
function setup(t: TestContext) {
  const s = new Store(directory(t))
  t.after(() => s.close())
  const offices = new Offices(s, new LayerBackend(s), false)
  const w = s.transaction(() => offices.create('测试项目', [])).id
  const [writer, qa, reporter] = offices.team(w)
  s.run(
    "INSERT INTO workspace_roots(id,workspace_id,label,identity,root_path,access_mode) VALUES('p',?,'项目','root','/project','write')",
    w,
  )
  s.run(
    "INSERT INTO tasks(id,workspace_id,employee_id,title,status) VALUES('t',?,?,'改进页面','active')",
    w,
    writer.id,
  )
  const hub = new Lodge(offices)
  const room = () => hub.read(w, { ids: w }).rooms[0]
  return { s, w, room, writer, qa, reporter }
}

test('楼层按实际执行人展示，并发工作优先于队列，审批、未知结果和急停均中止动作', (t) => {
  const { s, w, room, writer, qa, reporter } = setup(t)
  s.run(
    "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status,root_id) VALUES('change',?,'t',?,'implementation','write',1,'running','p')",
    w,
    writer.id,
  )
  s.run(
    "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status) VALUES('verify',?,'t',?,'review','verify',1,'running')",
    w,
    qa.id,
  )
  s.run(
    "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status) VALUES('report',?,'t',?,'review','report',1,'starting')",
    w,
    reporter.id,
  )
  s.run(
    "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status,read_root_id) VALUES('queued',?,'t',?,'review','read',2,'queued','p')",
    w,
    writer.id,
  )
  const look = defaults('01')
  look.prompt = '私有指令'
  look.appearance.hairColor = '#dda000'
  s.run("INSERT INTO staff_profiles VALUES(?,?,?,1,'01',NULL)", w, writer.id, JSON.stringify(look))
  const before = room()
  assert.deepEqual(
    before.people.map((p) => p.activity),
    ['coding', 'testing', 'queued'],
  )
  assert.equal(before.people[0].runId, 'change')
  assert.equal(before.people[0].action, undefined)
  assert.deepEqual(before.people[0].appearance, look.appearance)
  s.transaction(() => {
    s.event(w, 'monitor.change', '私有详情', 't', 'change')
    s.event(w, 'monitor.check', '私有详情', 't', 'verify')
    s.run("UPDATE runs SET status='running' WHERE id='report'")
    s.event(w, 'run.running', '报告', 't', 'report')
  })
  const busy = room()
  assert.deepEqual(
    busy.people.map((p) => p.action),
    ['change', 'check', undefined],
  )
  assert.deepEqual(
    busy.people.map((p) => p.activity),
    ['coding', 'testing', 'reporting'],
  )
  assert.doesNotMatch(JSON.stringify(busy), /私有详情|私有指令|reader|settingsJson/)
  const clock = Date.now() + 5000
  t.mock.method(Date, 'now', () => clock)
  assert.equal(room().people[0].action, undefined)
  for (const [status, label] of [
    ['waiting_approval', '待审批'],
    ['unknown', '待核对'],
    ['cancelling', '停止中'],
  ]) {
    s.run("UPDATE runs SET status=? WHERE id='change'", status)
    const owner = room().people[0]
    assert.equal(owner.label, label)
    assert.equal(owner.action, undefined)
  }
  s.transaction(() => lockRestored(s.db))
  assert.ok(room().people.every((p) => p.stopped && p.label === '已急停' && !p.action))
})

test('失败检查归实际测试员工，重新验证后不复用旧缺陷，完成提示有时限', (t) => {
  const { s, w, room, qa } = setup(t)
  s.run("INSERT INTO revisions(id,task_id,base_commit,tree_hash) VALUES('v','t','base','tree')")
  function check(attempt: number, result: string) {
    const run = 'verify' + attempt
    s.transaction(() => {
      s.run(
        "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status,revision_id) VALUES(?,?,'t',?,'review','verify',?,'completed','v')",
        run,
        w,
        qa.id,
        attempt,
      )
      s.run("INSERT INTO checks(revision_id,run_id,case_id,status) VALUES('v',?,'mobile',?)", run, result)
      s.event(w, 'run.completed', '完成', 't', run)
    })
  }
  check(1, 'failed')
  assert.equal(room().people[1].bug, true)
  assert.equal(room().people[1].activity, 'error')
  check(2, 'passed')
  assert.equal(room().people[1].bug, false)
  assert.equal(room().people[1].activity, 'done')
  const later = Date.now() + 5000
  t.mock.method(Date, 'now', () => later)
  assert.equal(room().people[1].activity, 'idle')
})

test('会议议题仅显示给正在参会者，员工执行任务或急停后不再显示', (t) => {
  const { s, w, room, writer, qa } = setup(t)
  s.run(
    "INSERT INTO meetings(id,workspace_id,topic,members,created_at) VALUES('m',?,'排查缺陷',?,0)",
    w,
    JSON.stringify([writer.id, qa.id]),
  )
  assert.deepEqual(
    room().people.map((p) => p.task),
    ['排查缺陷', '排查缺陷', ''],
  )
  s.transaction(() => {
    s.run(
      "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status) VALUES('verify',?,'t',?,'review','verify',1,'running')",
      w,
      qa.id,
    )
    s.event(w, 'run.running', '运行中', 't', 'verify')
  })
  const busy = room()
  assert.deepEqual(busy.meeting, [writer.id])
  assert.deepEqual(
    busy.people.map((p) => p.task),
    ['排查缺陷', '改进页面', ''],
  )
  s.transaction(() => lockRestored(s.db))
  assert.deepEqual(room().meeting, [])
  assert.ok(room().people.every((p) => p.stopped && p.task !== '排查缺陷'))
})

test('旧版只读工作室可展示在职工位，缺失装修、档案和会议时使用兼容值', (t) => {
  const data = directory(t)
  const db = new DatabaseSync(join(data, 'studio.sqlite'))
  db.exec(
    migrations[0] +
      `
 PRAGMA user_version=1;
 CREATE TABLE reports(id TEXT);
 INSERT INTO workspaces(id,name) VALUES('w','旧项目');
 INSERT INTO employees VALUES('e','w','01','阿青','编辑');
 INSERT INTO employees VALUES('q','w','02','小屿','测试');
 INSERT INTO tasks(id,workspace_id,employee_id,title) VALUES('t','w','e','旧草稿');
 INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status)
   VALUES('verify','w','t','q','review','verify',1,'running');`,
  )
  db.close()
  const s = new Store(data)
  try {
    assert.equal(s.readOnly, true)
    assert.equal(s.version, 1)
    const hub = new Lodge(new Offices(s, new LayerBackend(s), false))
    const [old] = hub.read('w', { ids: 'w' }).rooms
    assert.equal(old.people[0].name, '阿青')
    assert.equal(old.people[0].task, '旧草稿')
    assert.equal(old.people[1].stopped, true)
    assert.equal(old.people[1].label, '待核对')
    assert.deepEqual(old.meeting, [])
    assert.equal(old.room.version, 0)
    assert.equal(old.showcase?.count, 0)
  } finally {
    s.close()
  }
})
