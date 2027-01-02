import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Store, uid } from '../../apps/server/store/index.js'
import { Showcase } from '../../apps/server/domain/showcase.js'
import { migrations } from '../../apps/server/store/migrations.js'
import { applyRestore, Maintenance } from '../../apps/server/store/maintenance.js'
import { restoreConfirmation } from '../../packages/shared/maintenance.js'
import { setup } from '../workspace/fixture.js'

const pin = (itemId: string | null, expectedVersion = 0) => ({ commandId: uid(), itemId, expectedVersion })
test('旧工作室 · v17 迁移中断时保留只读查阅，升级后老工单可分页、定位和上屏', (t) => {
  const data = mkdtempSync(join(tmpdir(), 'pine-showcase-'))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const db = new DatabaseSync(join(data, 'studio.sqlite'))
  try {
    db.exec(
      'BEGIN;' +
        migrations.slice(0, 16).join('\n') +
        `
      PRAGMA user_version=16;
      INSERT INTO workspaces(id,name) VALUES ('w','工作室');
      INSERT INTO employees VALUES('e','w','01','阿青','分析师');
      INSERT INTO workspace_roots(id,workspace_id,label,identity,root_path,access_mode)
        VALUES('p','w','旧项目','root','/project','read');
      INSERT INTO filter_views(id,workspace_id,name,filters_json)
        VALUES('f','w','上周','{"q":"","status":"","employeeId":"","from":"","to":""}');
      COMMIT;`,
    )
    // More accepted/answered tasks than the default state page. Results are
    // deliberately long and never belong in either metadata response.
    for (let n = 1; n <= 59; n++) {
      db.prepare(
        "INSERT INTO tasks(id,workspace_id,employee_id,title,status) VALUES(?,'w','e',?,'answered')",
      ).run('t' + n, '旧任务 ' + n)
      db.prepare(
        `INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status,read_root_id,ended_at,result)
        VALUES(?,'w',?,'e','review','read',1,'completed','p',?,?)`,
      ).run('r' + n, 't' + n, n, '私有正文'.repeat(256))
    }
  } finally {
    db.close()
  }
  const step = migrations[16]
  migrations[16] = step + 'INSERT INTO missing_v17 VALUES(1);'
  try {
    const s = new Store(data)
    try {
      assert.equal(s.version, 16)
      assert.equal(s.readOnly, true)
      const hub = new Showcase(s)
      assert.equal(hub.page('w', {}).summary.count, 59)
      assert.throws(() => hub.pin('w', pin('answer_r1')), /升级/)
    } finally {
      s.close()
    }
  } finally {
    migrations[16] = step
  }

  const s = new Store(data)
  try {
    assert.equal(s.readOnly, false)
    assert.ok(s.one("SELECT 1 FROM filter_views WHERE id='f'"))
    const hub = new Showcase(s)
    const first = hub.page('w', {})
    assert.equal(first.summary.display?.runId, 'r59')
    assert.equal(first.summary.count, 59)
    assert.doesNotMatch(JSON.stringify(first), /私有正文/)
    const all: string[] = []
    for (let offset: number | null = 0; offset !== null;) {
      const p = hub.page('w', { offset })
      assert.equal(p.offset, offset)
      assert.ok(p.groups.length <= p.pageSize)
      all.push(...p.groups.map(([a]) => a.runId))
      offset = p.nextOffset
    }
    assert.deepEqual(
      all,
      Array.from({ length: 59 }, (_, i) => 'r' + (59 - i)),
    )
    const last = hub.page('w', { itemId: 'answer_r1' })
    assert.ok(last.offset > 0)
    assert.equal(last.nextOffset, null)
    assert.equal(last.groups.at(-1)![0].taskId, 't1')
    const select = pin('answer_r1')
    assert.throws(
      () =>
        s.command('w', 'showcase.pin', select, () => {
          throw new Error('中断')
        }),
      /中断/,
    )
    hub.pin('w', select)
    assert.deepEqual(hub.page('w', {}).summary.display, last.groups.at(-1)![0])
    assert.throws(() => s.run('UPDATE showcase_pins SET version=4'), /version/)
    assert.throws(() => s.run("UPDATE showcase_pins SET version=2, task_id='t2'"), /FOREIGN KEY/)
    assert.equal(s.one('PRAGMA foreign_key_check'), undefined)
  } finally {
    s.close()
  }
})

test('LayerFS 替身 · 返工创建新修订时，固定屏保留历史记录，解锁后跟随最新交付', async (t) => {
  const f = await setup(t)
  const hub = f.app.offices.showcase
  const { id } = await f.run(undefined, 'return')
  const first = hub.page(f.w, {})
  assert.deepEqual(
    first.groups.map(([a]) => a.kind),
    ['code', 'checks', 'report'],
  )
  const code = first.groups[0][0]
  assert.equal(code.status, 'changes_requested')
  hub.pin(f.w, pin(code.id))
  await f.run(id)
  const history = hub.page(f.w, {})
  assert.equal(history.summary.count, 3)
  assert.equal(history.groups[0].length, 2)
  const [current, old] = history.groups[0]
  assert.equal(history.summary.display?.id, code.id)
  assert.equal(old.id, code.id)
  assert.equal(old.current, false)
  assert.equal(current.current, true)
  assert.equal(current.status, 'accepted')
  hub.pin(f.w, pin(null, 1))
  assert.deepEqual(hub.page(f.w, {}).summary.display, current)
  assert.equal(f.behavior.publications, 0)
})

test('快照预约与恢复都保护展示记录及其命令回执', async (t) => {
  const f = await setup(t)
  const { w } = f
  const o = f.app.offices,
    s = o.store
  const m = new Maintenance(o)
  await m.run(w, { action: 'create', confirm: true, commandId: uid() })
  const restore = async () => {
    const view = await m.state(w)
    return m.run(w, {
      action: 'restore',
      confirm: true,
      commandId: uid(),
      id: view.backups[0].id,
      token: view.token,
      phrase: restoreConfirmation,
    })
  }
  // No event in this SQL fixture, so only the history comparison can catch it.
  const key = uid()
  s.command(w, 'showcase.pin', { commandId: key }, () => ({ id: w }))
  await assert.rejects(restore(), /成果展示屏/)
  s.run('DELETE FROM commands WHERE command_id=?', key)
  await restore()
  s.run('INSERT INTO showcase_pins(workspace_id,version) VALUES(?,1)', w)
  await f.app.api.close()
  await applyRestore(s.data)
  const restarted = await f.restart()
  assert.match((await new Maintenance(restarted).state(w)).last, /未恢复.*成果展示屏/)
  assert.equal(restarted.showcase.page(w, {}).summary.version, 1)
})
