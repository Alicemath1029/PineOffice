import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createApp } from '../../apps/server/http/app.js'
import { sha, uid } from '../../apps/server/store/index.js'
import { migrations } from '../../apps/server/store/migrations.js'
import { lockInstance, openStudio } from '../../apps/server/store/database.js'
import { lockRestored } from '../../apps/server/store/emergency-schema.js'
import { fixture } from '../workspace/fixture.js'

const script = new URL('../../scripts/upgrade-data.mjs', import.meta.url).href
const { inspectData, checkMigration, schemaHash, managedSchemaHash } = await import(script)

function sandbox(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pine-preflight-')))
  const data = join(dir, 'isolated')
  mkdirSync(data, { mode: 0o700 })
  const file = join(data, 'studio.sqlite')
  function edit(fn: (db: DatabaseSync) => void) {
    const db = new DatabaseSync(file)
    try {
      fn(db)
    } finally {
      db.close()
    }
  }
  const { call } = fixture(dir)
  const boot = () => createApp({ data, managed: true, layerCall: call })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, data, file, edit, boot }
}

test('升级数据 · v12 离线副本升级后兼容交接，原库不变，未知版本和结构拒绝切换', (t) => {
  const { dir, data, file, edit } = sandbox(t)
  const original = join(dir, 'archive-v12.sqlite')
  const db = new DatabaseSync(original)
  const id = uid()
  try {
    for (const sql of migrations.slice(0, 12)) db.exec(sql)
    db.exec("PRAGMA user_version=12; INSERT INTO workspace_storage VALUES(1,'layerfs')")
    db.prepare("INSERT INTO workspaces(id,name) VALUES(?,'旧办公室')").run(id)
    const sample = join(data, 'storefront')
    const project = 'pine/p' + uid().replaceAll('-', '')
    const identity = 'layerfs:' + project
    db.prepare("INSERT INTO workspace_roots VALUES(?,?,'演练',?,1,?,1,'write')").run(
      uid(),
      id,
      identity,
      sample,
    )
    db.prepare('INSERT INTO version_projects VALUES(?,?,?,?)').run(
      sample,
      project,
      identity,
      '32' + 'f'.repeat(64),
    )
    assert.notEqual(schemaHash(db), managedSchemaHash)
  } finally {
    db.close()
  }
  const bytes = readFileSync(original)
  // Simulate offline maintenance on a separate rehearsal copy, never a live office.
  const lock = lockInstance(data, true)
  mkdirSync(join(data, 'layerfs'), { mode: 0o700 })
  mkdirSync(join(data, 'storefront'), { mode: 0o700 })
  copyFileSync(original, file)
  lock.close()
  assert.throws(() => inspectData(data), /不兼容/)
  assert.deepEqual(readFileSync(file), bytes)
  const maintenance = lockInstance(data, true)
  // Reproduce the previous release's offline migration on this copy only.
  // Normal startup cannot select v13, and managed startup cannot migrate.
  const later = migrations.splice(13)
  try {
    assert.throws(() => openStudio(data, true), /拒绝自动迁移/)
    const upgraded = openStudio(data)
    try {
      assert.equal(upgraded.version, 13)
      assert.equal(upgraded.readOnly, false)
      assert.equal(schemaHash(upgraded.db), managedSchemaHash)
    } finally {
      upgraded.db.close()
    }
  } finally {
    migrations.push(...later)
    maintenance.close()
  }
  assert.deepEqual(readFileSync(original), bytes)
  assert.ok(readdirSync(data).some((name) => name.startsWith('backup-v12-')))
  const current = inspectData(data)
  assert.equal(current.identity, id)
  assert.equal(current.schema, 13)
  checkMigration(current, inspectData(data))
  for (const invalid of [
    { ...current, schema: 12 },
    { ...current, schema: 14 },
    { ...current, schemaHash: 'a'.repeat(64) },
  ]) {
    assert.throws(() => checkMigration(current, invalid), /不兼容/)
    assert.throws(() => checkMigration(invalid, current), /不兼容/)
    assert.throws(() => checkMigration(invalid, invalid), /不兼容/)
  }
  edit((d) => d.exec('PRAGMA user_version=14'))
  assert.throws(() => inspectData(data), /不兼容/)
  edit((d) => d.exec('PRAGMA user_version=13; DROP INDEX task_list'))
  assert.throws(() => inspectData(data), /不兼容/)
})

test('升级数据 · 普通 v13 保留紧急停止与历史，升级 v14 后拒绝受管交接', async (t) => {
  // Exercise the historical v14 boundary even as later ordinary migrations ship.
  const later = migrations.splice(14)
  t.after(() => {
    migrations.push(...later)
  })
  const { data, file, edit } = sandbox(t)
  edit((db) => {
    for (const sql of migrations.slice(0, 13)) db.exec(sql)
    db.exec(`PRAGMA user_version=13; BEGIN;
      INSERT INTO workspace_storage VALUES(1,'layerfs');
      INSERT INTO workspaces(id,name) VALUES('old','旧办公室');
      INSERT INTO goals(id,workspace_id,generation,status,created_at,updated_at) VALUES('g','old',1,'draft',1,2);`)
    db.prepare("INSERT INTO goal_plans VALUES('g',1,'{}','{}',?,NULL,NULL,NULL)").run('a'.repeat(64))
    db.exec("INSERT INTO goal_events(goal_id,generation,at,message) VALUES('g',1,1,'旧草稿')")
    lockRestored(db)
    db.exec('COMMIT')
  })
  const lock = lockInstance(data)
  try {
    const { db, version, readOnly } = openStudio(data)
    try {
      assert.equal(version, 14)
      assert.equal(readOnly, false)
      assert.equal(db.prepare('SELECT stopped FROM emergency_state').get()?.stopped, 1)
      assert.equal(db.prepare('SELECT message FROM goal_events').get()?.message, '旧草稿')
      for (const table of ['learning_proposals', 'learning_uses', 'learning_events'])
        assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get()?.n, 0)
    } finally {
      db.close()
    }
  } finally {
    lock.close()
  }
  const name = readdirSync(data).find((name) => /^backup-v13-\d+\.sqlite$/.test(name))
  assert.ok(name)
  const old = new DatabaseSync(join(data, name), { readOnly: true })
  try {
    assert.equal(schemaHash(old), managedSchemaHash)
    assert.equal(old.prepare('SELECT stopped FROM emergency_state').get()?.stopped, 1)
    assert.equal(old.prepare('SELECT message FROM goal_events').get()?.message, '旧草稿')
  } finally {
    old.close()
  }
  const target = sandbox(t)
  const claim = lockInstance(target.data, true)
  try {
    mkdirSync(join(target.data, 'layerfs'), { mode: 0o700 })
    mkdirSync(join(target.data, 'storefront'), { mode: 0o700 })
    copyFileSync(file, target.file)
  } finally {
    claim.close()
  }
  const original = readFileSync(target.file)
  assert.throws(() => inspectData(target.data), /不兼容/)
  await assert.rejects(target.boot(), /拒绝自动迁移/)
  assert.deepEqual(readFileSync(target.file), original)
  // Matching user_version is insufficient if an audit guard is missing.
  edit((db) => db.exec('DROP TRIGGER immutable_learning_events'))
  const damaged = readFileSync(file)
  assert.throws(() => openStudio(data), /数据库结构/)
  assert.deepEqual(readFileSync(file), damaged)
})

test('升级数据 · 使用与受管实例相同的独占锁，交接前后核对身份和所有行', async (t) => {
  const { boot, data, file, edit } = sandbox(t)
  const app = await boot()
  const id = app.offices.lobby().workspaces[0].id
  try {
    const other = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {inspectData} from ${JSON.stringify(script)}
      import assert from 'node:assert/strict'
      assert.throws(()=>inspectData(process.argv[1]),/占用/)`,
        data,
      ],
      { timeout: 8_000, encoding: 'utf8' },
    )
    assert.equal(other.status, 0, other.stderr)
    assert.throws(() => inspectData(data), /占用/)
  } finally {
    await app.api.close()
  }
  const bytes = readFileSync(file)
  const original = inspectData(data)
  assert.equal(original.identity, id)
  assert.match(original.fingerprint, /^[0-9a-f]{64}$/)
  assert.deepEqual(readFileSync(file), bytes)
  const app2 = await boot()
  await app2.api.close()
  assert.deepEqual(inspectData(data), original)
  const change = (name: string, n: bigint) => {
    edit((d) => d.prepare('UPDATE employees SET name=?').run(name))
    edit((d) => d.prepare('UPDATE workspaces SET version=?').run(n))
    return inspectData(data)
  }
  const a = change('x\0a', 2n ** 53n)
  const b = change('x\0b', 2n ** 53n)
  const c = change('x\0b', 2n ** 53n + 1n)
  assert.equal(new Set([original, a, b, c].map((item) => item.fingerprint)).size, 4)
  assert.equal(c.identity, id)
  assert.equal(c.schemaHash, original.schemaHash)
  edit((d) => d.prepare("INSERT INTO workspaces(id,name) VALUES(?,'新写入')").run(uid()))
  assert.equal(inspectData(data).identity, id)
  assert.notEqual(inspectData(data).fingerprint, c.fingerprint)
})

test('升级数据 · 在途、未知、定时、研发目标、未关闭租约和紧急停止均阻止交接', async (t) => {
  const { boot, data, edit } = sandbox(t)
  const app = await boot()
  const { tasks, roots } = app.offices.snapshot(app.offices.lobby().workspaces[0].id)
  const workspace = app.offices.lobby().workspaces[0].id
  await app.api.close()
  const root = roots[0].id
  const task = tasks[0]
  const run = uid()
  const busy = () => assert.throws(() => inspectData(data), /在途/)
  edit((db) =>
    db
      .prepare("INSERT INTO schedules(id,workspace_id,job,next_at) VALUES(?,?,'{}',1000)")
      .run(uid(), workspace),
  )
  busy()
  edit((db) => {
    db.exec("UPDATE schedules SET state='cancelled'; BEGIN")
    db.prepare("INSERT INTO goals VALUES('test',?,1,0,'running','',0,0)").run(workspace)
    db.prepare("INSERT INTO goal_plans VALUES('test',1,'{}','{}',?,NULL,NULL,NULL)").run('a'.repeat(64))
    db.exec('COMMIT')
  })
  busy()
  edit((db) => {
    db.exec("UPDATE goals SET status='blocked'")
    db.prepare(
      `INSERT INTO runs(id,workspace_id,task_id,employee_id,root_id,kind,mode,attempt,status) VALUES(?,?,?,?,?,'implementation','sample',1,'queued')`,
    ).run(run, workspace, task.id, task.employeeId, root)
  })
  busy()
  edit((db) => db.exec("UPDATE runs SET status='unknown'"))
  busy()
  edit((db) => {
    db.exec("UPDATE runs SET status='interrupted'")
    db.prepare(
      "INSERT INTO workspace_leases SELECT ?,project,'r','x',NULL,'retained' FROM version_projects",
    ).run(run)
  })
  busy()
  edit((db) => db.exec("UPDATE workspace_leases SET state='closed'"))
  assert.equal(inspectData(data).identity, workspace)
  edit((db) => {
    db.exec('BEGIN')
    lockRestored(db)
    db.exec('COMMIT')
  })
  assert.throws(() => inspectData(data), /紧急停止/)
})

test('升级数据 · 核对时拒绝命令摘要、实际办公室与创建回执不符', async (t) => {
  const { boot, data, edit } = sandbox(t)
  const app = await boot()
  const commandId = uid()
  const body = { commandId, name: '创建后收到未知结果', roots: [] }
  const { data: created } = app.offices.store.command(undefined, 'create', body, () =>
    app.offices.create(body.name, []),
  )
  await app.api.close()
  const intent = { commandId, requestDigest: sha(JSON.stringify([null, 'create', body])) }
  const initial = inspectData(data, intent)
  assert.deepEqual(initial.write, { outcome: 'committed', workspaceId: created.id })
  assert.throws(() => inspectData(data, { ...intent, requestDigest: 'a'.repeat(64) }), /不一致/)
  edit((db) => db.prepare('UPDATE workspaces SET name=? WHERE id=?').run('异常改名', created.id))
  assert.throws(() => inspectData(data, intent), /不一致/)
  edit((db) => {
    db.prepare('UPDATE workspaces SET name=? WHERE id=?').run(body.name, created.id)
    db.prepare('UPDATE commands SET result_json=? WHERE command_id=?').run(
      JSON.stringify({ id: uid() }),
      commandId,
    )
  })
  assert.throws(() => inspectData(data, intent), /不一致/)
  edit((db) => db.prepare('DELETE FROM commands WHERE command_id=?').run(commandId))
  assert.throws(() => inspectData(data, intent), /缺少匹配回执/)
})

test('升级数据 · 未授权目录、待还原、SQLite 侧文件链接和外键损坏拒绝切换', async (t) => {
  const { boot, dir, file, data, edit } = sandbox(t)
  const app = await boot()
  await app.api.close()
  for (const sidecar of ['instance.sqlite-journal', 'studio.sqlite-wal', 'studio.sqlite-shm']) {
    const target = join(data, sidecar)
    symlinkSync(join(dir, 'missing'), target)
    assert.throws(() => inspectData(data), /不安全/)
    unlinkSync(target)
  }
  const alias = join(dir, 'linked')
  linkSync(file, alias)
  assert.throws(() => inspectData(data), /不安全/)
  unlinkSync(alias)
  const maintenance = join(data, 'maintenance')
  mkdirSync(maintenance, { recursive: true })
  const pending = join(maintenance, 'pending.json')
  writeFileSync(pending, '{}')
  assert.throws(() => inspectData(data), /待恢复/)
  unlinkSync(pending)
  edit((db) =>
    db.exec(
      "PRAGMA foreign_keys=OFF; INSERT INTO schedules(id,workspace_id,job,next_at,state) VALUES('a','missing','{}',0,'cancelled')",
    ),
  )
  assert.throws(() => inspectData(data), /外键/)
  writeFileSync(join(data, '.pine-managed.json'), JSON.stringify({ format: 1, data: dir }))
  assert.throws(() => inspectData(data), /标记/)
})
