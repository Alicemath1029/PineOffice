import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { openStudio, validate } from '../../apps/server/store/database.js'
import { lockRestored } from '../../apps/server/store/emergency-schema.js'
import { Store, uid } from '../../apps/server/store/index.js'
import { applyRestore, Maintenance } from '../../apps/server/store/maintenance.js'
import { migrations } from '../../apps/server/store/migrations.js'
import { restoreConfirmation } from '../../packages/shared/maintenance.js'
import { setup } from '../workspace/fixture.js'

const project = `
  INSERT INTO workspaces(id,name) VALUES ('w','历史项目');
  INSERT INTO employees VALUES ('e','w','01','阿青','撰稿人');
  INSERT INTO workspace_roots(id,workspace_id,label,identity,root_path,access_mode)
    VALUES ('p','w','旧项目','root','/project','write');
  INSERT INTO tasks(rowid,id,workspace_id,employee_id,title)
    VALUES (7,'done','w','e','历史交付'),(91,'open','w','e','保留现场');
  INSERT INTO runs(rowid,id,workspace_id,task_id,employee_id,root_id,kind,mode,attempt,status,exclusive_write)
    VALUES (18,'source','w','done','e','p','implementation','write',1,'completed',0),
           (73,'unknown','w','open','e','p','implementation','write',1,'unknown',0);
  INSERT INTO revisions(id,task_id,source_run_id,base_commit,tree_hash,patch_ref)
    VALUES ('r','done','source','base','hash','patch');
  UPDATE tasks SET status='accepted',current_revision_id='r',accepted_by='owner' WHERE id='done';
  INSERT INTO events(type,workspace_id,task_id,run_id,version,payload_json)
    VALUES ('task.accepted','w','done','source',0,'{}');
  INSERT INTO model_runs(run_id,workspace_id,profile_version,provider,model,inherit,recall,input,reported)
    VALUES ('source','w',1,'codex','',0,0,83,1);
  INSERT INTO task_board(workspace_id,task_id,priority) VALUES('w','open',3);`

const textHistory = `
  INSERT INTO tasks(id,workspace_id,employee_id,title) VALUES ('text','w','e','历史摘要');
  INSERT INTO general_rounds(workspace_id,task_id,round,plan_json,scope_json,digest,feedback,created_at)
    VALUES ('w','text',1,'{}','{}','plan','',1);
  INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,status)
    VALUES ('text-run','w','text','e','review','general',1,'completed');
  INSERT INTO general_steps(workspace_id,task_id,round,slot,run_id,role,capability,depends_json)
    VALUES ('w','text',1,0,'text-run','撰稿人','writing','[]');
  INSERT INTO general_deliveries(workspace_id,task_id,round,digest,text,created_at,decision,decided_at)
    VALUES ('w','text',1,'out','已验收的摘要',2,'accepted',3);
  UPDATE tasks SET status='accepted',accepted_by='owner' WHERE id='text';`

function capture(db: DatabaseSync, general = false) {
  const history = [
    'tasks',
    'runs',
    'revisions',
    'model_runs',
    'events',
    'task_board',
    'growth_awards',
    'emergency_state',
    ...(general ? ['general_rounds', 'general_steps', 'general_deliveries', 'emergency_actions'] : []),
  ]
  const rows = history.map((table) => db.prepare('SELECT rowid,* FROM ' + table + ' ORDER BY rowid').all())
  const guards = db
    .prepare(
      `SELECT name,sql FROM sqlite_schema WHERE tbl_name IN ('tasks','runs')
      AND type IN ('trigger','index') ORDER BY name`,
    )
    .all()
  return { rows, guards }
}

function historical(t: TestContext, version: 14 | 15 = 14) {
  const data = mkdtempSync(join(tmpdir(), 'pine-general-migration-'))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const db = new DatabaseSync(join(data, 'studio.sqlite'))
  try {
    db.exec(
      'BEGIN;' + migrations.slice(0, version).join('\n') + 'PRAGMA user_version=' + version + ';' + project,
    )
    if (version === 15) db.exec(textHistory)
    db.exec("UPDATE workspaces SET status='paused'")
    lockRestored(db)
    db.exec('COMMIT')
    validate(db, version)
    return { data, history: capture(db, version === 15) }
  } finally {
    db.close()
  }
}

// Keep the v14 -> v15 rebuild and its rollback checks pinned to that exact release.
function onlyThroughV15(t: TestContext) {
  const later = migrations.splice(15)
  t.after(() => {
    migrations.push(...later)
  })
}

test('v15 迁移保留研发交付、稀疏行号、在途运行与原有约束', (t) => {
  onlyThroughV15(t)
  const { data, history } = historical(t)
  const s = new Store(data)
  try {
    assert.equal(s.version, 15)
    assert.equal(s.readOnly, false)
    assert.throws(() => new Store(data), /已有服务/)
    const { db } = s
    const after = capture(db)
    assert.deepEqual(after.rows, history.rows)
    for (const guard of history.guards)
      assert.deepEqual(
        after.guards.find((row) => row.name === guard.name),
        guard,
      )
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name GLOB 'v15_ref_*'").get(), undefined)
    assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1)
    assert.equal(db.prepare('PRAGMA defer_foreign_keys').get()?.defer_foreign_keys, 0)
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
    assert.equal(db.prepare('SELECT revision_id FROM accepted_sources').get()?.revision_id, 'r')
    assert.throws(() => db.exec("UPDATE runs SET status='running' WHERE id='unknown'"), /emergency stop/)
    assert.throws(
      () => db.exec("UPDATE tasks SET current_revision_id=NULL WHERE id='done'"),
      /missing accepted delivery/,
    )
    assert.throws(
      () =>
        db.exec(
          "UPDATE tasks SET status='accepted',current_revision_id='r',accepted_by='owner' WHERE id='open'",
        ),
      /FOREIGN KEY/,
    )
    const name = readdirSync(data).find((name) => /^backup-v14-\d+\.sqlite$/.test(name))
    assert.ok(name)
    const backup = new DatabaseSync(join(data, name), { readOnly: true })
    try {
      validate(backup, 14)
      assert.equal(backup.prepare("SELECT status FROM runs WHERE id='unknown'").get()?.status, 'unknown')
    } finally {
      backup.close()
    }
  } finally {
    s.close()
  }
})

test('v15 重建中断后仍可只读打开原 v14，再次启动完整迁移', (t) => {
  onlyThroughV15(t)
  const { data, history } = historical(t)
  const step = migrations[14]
  // Fail at the point where runs exists only in the temporary copy.
  migrations[14] = step.replace('DROP TABLE runs;', 'DROP TABLE runs; INSERT INTO missing_v15 VALUES(1);')
  try {
    const old = new Store(data)
    try {
      assert.equal(old.version, 14)
      assert.equal(old.readOnly, true)
      assert.deepEqual(capture(old.db), history)
      assert.throws(() => old.db.exec("UPDATE workspaces SET status='active'"), /readonly/)
    } finally {
      old.close()
    }
  } finally {
    migrations[14] = step
  }
  const recovered = new Store(data)
  try {
    assert.equal(recovered.version, 15)
    assert.deepEqual(capture(recovered.db).rows, history.rows)
  } finally {
    recovered.close()
  }
})

test('v15 升级保留两类交付、未知运行和急停，迁移中断回到原库且拒绝受管接管', (t) => {
  const { data, history } = historical(t, 15)
  const step = migrations[15]
  assert.ok(step)
  assert.throws(() => openStudio(data, true), /拒绝自动迁移/)
  migrations[15] = step + '\nINSERT INTO missing_v16 VALUES(1);'
  try {
    const old = new Store(data)
    try {
      assert.equal(old.readOnly, true)
      assert.equal(old.version, 15)
      validate(old.db, 15)
      assert.deepEqual(capture(old.db, true), history)
      assert.throws(() => old.db.exec("UPDATE workspaces SET status='active'"), /readonly/)
    } finally {
      old.close()
    }
  } finally {
    migrations[15] = step
  }

  const upgraded = new Store(data)
  try {
    assert.equal(upgraded.readOnly, false)
    assert.equal(upgraded.version, migrations.length)
    validate(upgraded.db, migrations.length)
    assert.deepEqual(capture(upgraded.db, true), history)
    assert.throws(() => new Store(data), /已有服务/)
    assert.throws(
      () => upgraded.db.exec("UPDATE runs SET status='running' WHERE id='unknown'"),
      /emergency stop/,
    )
    assert.throws(() => upgraded.db.exec('DELETE FROM general_deliveries'), /retained text delivery/)
  } finally {
    upgraded.close()
  }
  assert.throws(() => openStudio(data, true), /拒绝自动迁移/)
  const backups = readdirSync(data).filter((name) => /^backup-v15-\d+\.sqlite$/.test(name))
  assert.equal(backups.length, 2)
  for (const name of backups) {
    const backup = new DatabaseSync(join(data, name), { readOnly: true })
    try {
      validate(backup, 15)
      assert.deepEqual(capture(backup, true), history)
    } finally {
      backup.close()
    }
  }
})

test('通用交付必须逐轮验收，不能混用源码修订和仓库权限', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('BEGIN;' + migrations.join('\n') + project + 'COMMIT')
    const plan =
      db.prepare(`INSERT INTO general_rounds(workspace_id,task_id,round,plan_json,scope_json,digest,feedback,created_at)
      VALUES('w',?,?,'{}','{}','plan','',1)`)
    assert.throws(() => plan.run('open', 1), /cannot change task workflow/)
    db.exec("INSERT INTO tasks(id,workspace_id,employee_id,title) VALUES('text','w','e','摘要')")
    plan.run('text', 1)
    const run =
      db.prepare(`INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,root_id,read_root_id,attempt,status)
       VALUES('text-run','w','text','e',?,?,?,?,1,'completed')`)
    assert.throws(() => run.run('review', 'read', null, 'p'), /incompatible workflow/)
    assert.throws(() => run.run('review', 'general', null, 'p'), /CHECK/)
    assert.throws(() => run.run('implementation', 'general', 'p', null), /CHECK/)
    run.run('review', 'general', null, null)
    assert.throws(
      () => db.exec("UPDATE runs SET mode='report' WHERE id='text-run'"),
      /workflow is immutable/,
    )
    assert.throws(
      () =>
        db.exec("INSERT INTO revisions(id,task_id,base_commit,tree_hash) VALUES('v','text','base','hash')"),
      /cannot attach source/,
    )
    const accept = () => db.exec("UPDATE tasks SET status='accepted',accepted_by='owner' WHERE id='text'")
    db.exec(`INSERT INTO general_deliveries(workspace_id,task_id,round,digest,text,created_at)
      VALUES('w','text',1,'out','定稿',2)`)
    assert.throws(accept, /missing accepted delivery/)
    db.exec("UPDATE general_deliveries SET decision='accepted', decided_at=3")
    assert.throws(() => db.exec("UPDATE tasks SET status='accepted' WHERE id='text'"), /CHECK/)
    assert.throws(
      () => db.exec("UPDATE tasks SET status='accepted',accepted_by=' ' WHERE id='text'"),
      /CHECK/,
    )
    accept()
    assert.equal(
      db.prepare("SELECT current_revision_id FROM tasks WHERE id='text'").get()?.current_revision_id,
      null,
    )
    assert.throws(() => plan.run('text', 2), /cannot change task workflow/)
    db.exec("UPDATE tasks SET status='active',accepted_by=NULL WHERE id='text'")
    plan.run('text', 2)
    assert.throws(accept, /missing accepted delivery/)
  } finally {
    db.close()
  }
})

test('快照在预约和恢复时均拒绝回退通用任务与命令回执', async (t) => {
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
  const key = uid()
  s.command(w, 'general.start', { commandId: key }, () => ({ id: 'sample' }))
  await assert.rejects(restore(), /通用任务/)
  s.run('DELETE FROM commands WHERE command_id=?', key)
  await restore()
  // Simulate a persisted plan without a new event so the history check,
  // rather than the event cursor, has to protect it.
  const id = uid()
  s.transaction(() => {
    s.run(
      'INSERT INTO tasks(id,workspace_id,employee_id,title) VALUES (?,?,?,?)',
      id,
      w,
      o.team(w)[0].id,
      '待处理',
    )
    s.run(
      `INSERT INTO general_rounds(workspace_id,task_id,round,plan_json,scope_json,digest,feedback,created_at)
      VALUES(?,?,1,'{}','{}','scope','',1)`,
      w,
      id,
    )
  })
  await f.app.api.close()
  await applyRestore(s.data)
  const restarted = await f.restart()
  assert.match((await new Maintenance(restarted).state(w)).last, /未恢复.*通用任务/)
  assert.equal(restarted.store.task(w, id).title, '待处理')
})
