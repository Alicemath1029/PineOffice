import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  rename,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, type TestContext } from 'node:test'
import { createApp } from '../../apps/server/http/app.js'
import { migrations } from '../../apps/server/store/migrations.js'
import { createSample } from '../../apps/server/checkout/index.js'
import { git } from '../../apps/server/checkout/git-cli.js'
import { Client, denied, id, scope, setup } from './client.js'
import { sha, Store } from '../../apps/server/store/index.js'
import { usageReport, checkBudget } from '../../apps/server/domain/meter.js'
import { defaultBudget } from '../../packages/shared/execution.js'

async function temp(t: TestContext) {
  const data = await mkdtemp(join(tmpdir(), 'pine-http-'))
  t.after(() => rm(data, { recursive: true, force: true }))
  return data
}

function previous(data: string, conflict = false) {
  const db = new DatabaseSync(join(data, 'studio.sqlite'))
  try {
    db.exec(migrations[0])
    db.exec(`PRAGMA user_version=1;
      INSERT INTO workspaces(id,name) VALUES ('previous','升级前的工作室');
      INSERT INTO employees(id,workspace_id,seat_key,name,role) VALUES ('employee','previous','01','小屿','开发');
      INSERT INTO tasks(id,workspace_id,employee_id,title) VALUES ('task1','previous','employee','迁移前工单');`)
    if (conflict) db.exec('CREATE TABLE reports (id TEXT PRIMARY KEY) STRICT')
  } finally {
    db.close()
  }
}

function verifyOriginal(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1)
    assert.equal(db.prepare('PRAGMA quick_check').get()?.quick_check, 'ok')
    assert.equal(db.prepare("SELECT title FROM tasks WHERE id='task1'").get()?.title, '迁移前工单')
    assert.equal(
      db.prepare("SELECT 1 FROM pragma_table_info('checks') WHERE name='metrics_json'").get(),
      undefined,
    )
  } finally {
    db.close()
  }
}

async function backup(data: string) {
  const name = (await readdir(data)).find((f) => /^backup-v1-\d+\.sqlite$/.test(f))
  assert.ok(name, '迁移前缺少可回退的数据库备份')
  return join(data, name)
}

test('旧版升级前备份可独立读回，升级后原办公室及工单不丢失', async (t) => {
  const data = await temp(t)
  previous(data)
  const { api, offices } = await createApp({ storage: 'git', data })
  try {
    await api.ready()
    const state = offices.snapshot('previous')
    assert.equal(state.tasks[0].title, '迁移前工单')
    assert.equal(state.tasks[0].employeeId, 'employee')
    assert.equal(
      offices.store.one<{ userVersion: number }>('PRAGMA user_version')?.userVersion,
      migrations.length,
    )
    assert.ok(offices.store.one("SELECT 1 FROM pragma_table_info('checks') WHERE name='metrics_json'"))
    verifyOriginal(await backup(data))
    await assert.rejects(createApp({ storage: 'git', data }), /已有服务/)
  } finally {
    await api.close()
  }
})

test('v12 正常升级保留旧库、Git 工作室和已用预算，不补发目标授权或触发紧急停止', async (t) => {
  const data = await temp(t)
  const db = new DatabaseSync(join(data, 'studio.sqlite'))
  try {
    for (const sql of migrations.slice(0, 12)) db.exec(sql)
    db.exec(`PRAGMA user_version=12;
      INSERT INTO workspace_storage VALUES(1,'git');
      INSERT INTO workspaces(id,name) VALUES ('legacy','历史工单');
      INSERT INTO employees(id,workspace_id,seat_key,name,role) VALUES ('agent','legacy','01','小屿','开发');
      INSERT INTO workspace_roots(id,workspace_id,label,identity,root_path,access_mode)
        VALUES('project','legacy','仓库','legacy','/legacy','read');
      INSERT INTO tasks(id,workspace_id,employee_id,title,status) VALUES('task','legacy','agent','旧版本核对','answered');
      INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,read_root_id,attempt,status,ended_at)
        VALUES('paid','legacy','task','agent','review','read','project',1,'completed',1001);
      INSERT INTO model_runs(run_id,workspace_id,profile_version,provider,model,inherit,recall,began_at,input,output,cost_usd,reported)
        VALUES('paid','legacy',0,'codex','fixture',0,0,1000,11,12,0.1,1);`)
    db.prepare("INSERT INTO project_budget VALUES('legacy',?)").run(
      JSON.stringify({ ...defaultBudget(), calls: 1 }),
    )
  } finally {
    db.close()
  }
  const store = new Store(data)
  try {
    assert.equal(store.version, migrations.length)
    assert.ok(!store.readOnly)
    assert.equal(store.db.prepare('SELECT kind FROM workspace_storage').get()?.kind, 'git')
    assert.equal(store.db.prepare('SELECT stopped FROM emergency_state').get()?.stopped, 0)
    assert.equal(store.db.prepare('SELECT count(*) n FROM goals').get()?.n, 0)
    const { totals } = usageReport(store, 'legacy')
    assert.equal(totals.calls, 1)
    assert.equal(totals.tokens, 23)
    assert.equal(totals.dollars, 0.1)
    assert.throws(() => checkBudget(store, 'legacy'), /上限/)
  } finally {
    store.close()
  }
  const original = (await readdir(data)).find((name) => /^backup-v12-\d+\.sqlite$/.test(name))
  assert.ok(original)
  const copy = new DatabaseSync(join(data, original), { readOnly: true })
  try {
    assert.equal(copy.prepare('PRAGMA user_version').get()?.user_version, 12)
    assert.equal(copy.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='goals'").get()?.n, 0)
    assert.equal(copy.prepare("SELECT input+output n FROM model_runs WHERE run_id='paid'").get()?.n, 23)
  } finally {
    copy.close()
  }
})

test('升级中遇到表结构冲突，事务回滚且原库和备份都可重新打开', async (t) => {
  const data = await temp(t)
  previous(data, true)
  const app = await createApp({ storage: 'git', data, codex: true })
  try {
    const c = await Client.connect(app)
    const store = app.offices.store
    assert.equal(store.version, 1)
    assert.equal(store.readOnly, true)
    assert.equal(store.one<{ queryOnly: number }>('PRAGMA query_only')?.queryOnly, 1)
    assert.throws(() => store.transaction(() => undefined), /升级/)
    assert.throws(() => store.run('DELETE FROM tasks'), /升级/)
    assert.throws(() => store.db.exec('DELETE FROM tasks'), /readonly/i)
    assert.equal((await readdir(data)).includes('storefront'), false)
    await c.login()
    const lobby = await c.lobby()
    assert.equal(lobby.readOnly, true)
    assert.equal(lobby.codex, false)
    const state = await c.snapshot('previous')
    assert.equal(state.tasks[0].title, '迁移前工单')
    await denied(c.write('/api/workspaces', { commandId: id(), name: '不允许新建' }), 503)
    await denied(
      c.write(
        scope('previous'),
        { commandId: id(), status: 'paused', expectedVersion: state.workspace.version },
        'PATCH',
      ),
      503,
    )
    await denied(
      c.write(scope('previous') + '/tasks', {
        commandId: id(),
        title: '不允许新建',
        employeeId: 'employee',
      }),
      503,
    )
    assert.deepEqual(await c.snapshot('previous'), state)
  } finally {
    await app.api.close()
  }
  verifyOriginal(join(data, 'studio.sqlite'))
  verifyOriginal(await backup(data))
})

test('数据库写满时真实 HTTP 派单事务回滚，恢复容量后原请求可以重试并跨重启去重', async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const before = await c.snapshot(w)
  const path = scope(w) + '/tasks'
  const request = {
    commandId: id(),
    employeeId: before.employees[0].id,
    title: '容量测试',
    details: '松'.repeat(6000),
  }
  const store = c.app.offices.store
  const previous = store.need<{ maxPageCount: number }>('PRAGMA max_page_count').maxPageCount
  const pages = store.need<{ pageCount: number }>('PRAGMA page_count').pageCount
  // Use SQLite's own page quota. No disks are filled and no database calls are mocked.
  store.db.exec('PRAGMA max_page_count=' + pages)
  try {
    await denied(c.write(path, request), [500, 507])
    assert.deepEqual(await c.snapshot(w), before)
    assert.equal(store.one('SELECT 1 FROM commands WHERE command_id=?', request.commandId), undefined)
    assert.equal(store.db.isTransaction, false)
  } finally {
    store.db.exec('PRAGMA max_page_count=' + previous)
  }
  const saved = await c.json<{ id: string }>(c.write(path, request), 201)
  const committed = await c.snapshot(w)
  assert.equal(committed.tasks.length, before.tasks.length + 1)
  assert.equal(committed.events[0].taskId, saved.id)
  await c.app.api.close()
  const second = await boot()
  await second.login()
  assert.deepEqual(await second.json(second.write(path, request), 201), saved)
  assert.deepEqual(await second.snapshot(w), committed)
})

test('启动拒绝其他用户可读的数据目录、符号链接和共用同一个 Git 仓库的两处工作树', async (t) => {
  const dir = await temp(t)
  const data = join(dir, 'data')
  await mkdir(data)
  await chmod(data, 0o755)
  await assert.rejects(createApp({ storage: 'git', data }), /独占/)
  await chmod(data, 0o700)
  const alias = join(dir, 'shortcut')
  await symlink(data, alias)
  await assert.rejects(createApp({ storage: 'git', data: alias }), /独占/)
  const source = join(dir, 'external')
  const other = join(dir, 'other')
  await createSample(source)
  await git(source, ['worktree', 'add', '--quiet', '--detach', other, 'HEAD'])
  await assert.rejects(
    createApp({
      storage: 'git',
      data,
      grants: [
        { path: source, write: true },
        { path: other, write: false },
      ],
    }),
    /重复|底层仓库/,
  )
})

test('更高版本迁移中断后，前面已执行的结构更新和版本号也一起撤回', async (t) => {
  const data = await temp(t)
  previous(data)
  // Inject one failing *future* step only into this isolated test process.
  migrations.push(
    'CREATE TABLE future_change(id INTEGER PRIMARY KEY); INSERT INTO missing_table VALUES (1);',
  )
  try {
    const app = await createApp({ storage: 'git', data })
    try {
      assert.equal(app.offices.store.readOnly, true)
      assert.equal(app.offices.store.version, 1)
      assert.equal(
        app.offices.store.one("SELECT 1 FROM sqlite_schema WHERE name IN ('reports','future_change')"),
        undefined,
      )
    } finally {
      await app.api.close()
    }
  } finally {
    migrations.pop()
  }
  verifyOriginal(join(data, 'studio.sqlite'))
  verifyOriginal(await backup(data))
})

test('新版、未知结构、损坏数据和无效外键必须拒绝启动', async (t) => {
  for (const fixture of ['newer', 'foreign', 'corrupt', 'invalid-key', 'missing-trigger']) {
    const data = await temp(t)
    const path = join(data, 'studio.sqlite')
    if (fixture === 'corrupt') await writeFile(path, 'invalid sqlite data')
    else {
      if (fixture !== 'foreign') previous(data)
      const db = new DatabaseSync(path)
      try {
        if (fixture === 'newer') db.exec('PRAGMA user_version=9999')
        if (fixture === 'foreign') db.exec('CREATE TABLE unrelated (id INTEGER); PRAGMA user_version=1')
        if (fixture === 'invalid-key')
          db.exec("PRAGMA foreign_keys=OFF; UPDATE tasks SET employee_id='missing'")
        if (fixture === 'missing-trigger') db.exec('DROP TRIGGER employee_stays')
      } finally {
        db.close()
      }
    }
    const original = await readFile(path)
    await assert.rejects(createApp({ storage: 'git', data }), Error, fixture)
    assert.deepEqual(await readFile(path), original)
    assert.equal(
      (await readdir(data)).some((name) => name.startsWith('backup-')),
      false,
    )
  }
})

test('实例锁、主数据库与日志路径拒绝符号链接和硬链接', async (t) => {
  for (const name of [
    'studio.sqlite',
    'instance.sqlite',
    'studio.sqlite-wal',
    'studio.sqlite-shm',
    'instance.sqlite-journal',
  ]) {
    for (const bind of [link, symlink]) {
      const data = await temp(t)
      const saved = join(data, 'original.txt')
      await writeFile(saved, '必须保留')
      await bind(saved, join(data, name))
      await assert.rejects(createApp({ storage: 'git', data }), /链接/)
      assert.equal(await readFile(saved, 'utf8'), '必须保留')
    }
  }
})

test(
  'v1 待验收工单携带真实补丁、截图和旧格式报告升级，核对原验证轮后可以验收',
  { timeout: 60_000 },
  async (t) => {
    const { client: c, boot, config } = await setup(t)
    await c.login()
    const w = (await c.lobby()).workspaces[0].id
    const sample = await c.sample(w)
    await c.json(c.write(sample.path, sample.body), 202)
    const before = await c.until(w, (state) => state.tasks[0].status === 'in_review')
    const task = before.tasks[0]
    const candidate = before.revisions.find((x) => x.id === task.currentRevisionId)!
    const suite = before.runs.find((x) => x.kind === 'verification' && x.revisionId === candidate.id)!
    const reportRun = before.runs.find((x) => x.mode === 'report' && x.revisionId === candidate.id)!
    const report = before.artifacts.find((x) => x.kind === 'report' && x.revisionId === candidate.id)!
    const file = c.app.queue.vault.get(w, report.id).file
    // Freeze v1's wording and check order independently of today's report renderer.
    const v1Result = [
      '验收项目已通过，请复核补丁。',
      ...[
        ['desktop', '桌面端 · 1440 × 900'],
        ['mobile', '手机端 · 390 × 844'],
      ].map(([name, label]) => {
        const check = before.checks.find((x) => x.runId === suite.id && x.caseId === name)
        assert.ok(check && check.status === 'passed')
        return label + ' · 通过　' + check.summary
      }),
    ].join('\n')
    const oldText = [
      task.title,
      '基线 ' + candidate.baseCommit,
      '版本 ' + candidate.treeHash,
      '验证 ' + suite.id,
      v1Result,
      '变更文件',
      ...candidate.files,
    ].join('\n')
    await c.app.api.close()
    // Recreate the previous release's database and text format without keeping
    // its service code in the runtime. This fixture includes real browser checks.
    await writeFile(file, oldText)
    const path = join(config.data, 'studio.sqlite')
    await rename(path, path + '.current')
    const db = new DatabaseSync(path)
    try {
      db.exec(migrations[0])
      db.exec('PRAGMA foreign_keys=OFF')
      db.prepare('ATTACH DATABASE ? AS modern').run(path + '.current')
      for (const { name } of db
        .prepare("SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")
        .all()) {
        const columns = db
          .prepare('PRAGMA main.table_info("' + name + '")')
          .all()
          .map((c) => '"' + c.name + '"')
          .join(',')
        db.exec(
          `INSERT INTO main."${name}" (${columns}) SELECT ${columns} FROM modern."${name}" ORDER BY rowid`,
        )
      }
      db.exec('PRAGMA user_version=1')
      db.prepare('UPDATE runs SET result=? WHERE id=?').run(v1Result, reportRun.id)
      db.prepare('UPDATE artifacts SET digest=? WHERE id=?').run(sha(oldText), report.id)
    } finally {
      db.close()
    }
    const second = await boot()
    await second.login()
    assert.equal((await second.lobby()).readOnly, false)
    const association = second.app.offices.store.need<{ suiteId: string }>(
      'SELECT suite_id FROM reports WHERE artifact_id=?',
      report.id,
    )
    assert.equal(association.suiteId, suite.id)
    const url = scope(w) + '/artifacts/' + report.id
    const response = await second.get(url)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), oldText)
    const decide = {
      commandId: id(),
      expectedVersion: task.version,
      revisionId: candidate.id,
      decision: 'accept',
    }
    await second.json(second.write(scope(w) + '/tasks/' + task.id + '/decision', decide))
    assert.equal((await second.snapshot(w)).tasks[0].status, 'accepted')
    const backupDb = new DatabaseSync(await backup(config.data), { readOnly: true })
    try {
      assert.equal(backupDb.prepare('PRAGMA user_version').get()?.user_version, 1)
      assert.equal(
        backupDb.prepare('SELECT status FROM tasks WHERE id=?').get(task.id)?.status,
        'in_review',
      )
    } finally {
      backupDb.close()
    }
  },
)

test('迁移不猜测最近的验证轮，保留但不采信伪造、缺失或来源不明确的旧报告', async (t) => {
  const data = await temp(t)
  previous(data)
  const db = new DatabaseSync(join(data, 'studio.sqlite'))
  const records = [
    'genuine',
    'tampered',
    'forged',
    'wrong-suite',
    'missing',
    'symlink',
    'hardlink',
    'ambiguous',
    'duplicate',
  ]
  try {
    db.exec(`INSERT INTO workspace_roots(id,workspace_id,label,identity,root_path,access_mode)
      VALUES ('repo','previous','项目','git-id','/virtual/path','write');
    UPDATE tasks SET acceptance_json='["rebuild"]' WHERE id='task1';
    INSERT INTO runs(id,workspace_id,task_id,employee_id,root_id,kind,mode,base,attempt,status)
      VALUES ('impl','previous','task1','employee','repo','implementation','write','base',1,'completed');
    INSERT INTO revisions(id,task_id,source_run_id,base_commit,tree_hash,files_json,patch_ref)
      VALUES ('rev','task1','impl','base','tree','["a.txt"]','patch');`)
    const add =
      db.prepare(`INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,base,revision_id,attempt,status)
       VALUES(?,'previous','task1','employee',?,?,'base','rev',?,'completed')`)
    for (const [i, record] of records.entries()) {
      const suiteId = 'qa-' + (record === 'duplicate' ? 'ambiguous' : record)
      const runId = 'report-' + record
      if (record !== 'duplicate') {
        add.run(suiteId, 'verification', 'verify', 2 * i + 2)
        db.prepare('INSERT INTO checks VALUES (?,?,?,?,?)').run(
          'rev',
          suiteId,
          'rebuild',
          'passed',
          '独立重建通过',
        )
      }
      add.run(runId, 'review', 'report', 2 * i + 3)
      const text = [
        '迁移前工单',
        '基线 base',
        '版本 tree',
        '验证 ' + (record === 'wrong-suite' ? 'unknown' : suiteId),
        '验收项目已通过，请复核补丁。',
        '补丁重建 · 通过　' + (record === 'forged' ? '内容未核实' : '独立重建通过'),
        '变更文件',
        'a.txt',
      ].join('\n')
      const relative = join('artifacts', 'previous', runId, 'report.txt')
      await mkdir(join(data, 'artifacts', 'previous', runId), { recursive: true })
      const location = join(data, relative)
      if (record === 'symlink' || record === 'hardlink') {
        const outside = join(data, record + '.txt')
        await writeFile(outside, text)
        if (record === 'symlink') await symlink(outside, location)
        else await link(outside, location)
      } else if (record !== 'missing') await writeFile(location, text)
      db.prepare('INSERT INTO artifacts VALUES (?,?,?,?,?,?)').run(
        record,
        'rev',
        runId,
        'report',
        relative,
        sha(record === 'tampered' ? 'edited' : text),
      )
    }
  } finally {
    db.close()
  }
  const store = new Store(data)
  try {
    assert.equal(store.readOnly, false)
    assert.deepEqual(store.all('SELECT * FROM reports'), [{ artifactId: 'genuine', suiteId: 'qa-genuine' }])
    assert.equal(store.all("SELECT id FROM artifacts WHERE kind='report'").length, records.length)
  } finally {
    store.close()
  }
})
