import { strict as assert } from 'node:assert'
import { execFile, spawnSync } from 'node:child_process'
import {
  chmod,
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { createApp } from '../../apps/server/http/app.js'
import { sha, uid } from '../../apps/server/store/index.js'
import { lockInstance, openStudio } from '../../apps/server/store/database.js'
import { Maintenance, applyRestore } from '../../apps/server/store/maintenance.js'
import { lockRestored } from '../../apps/server/store/emergency-schema.js'
import { restoreConfirmation } from '../../packages/shared/maintenance.js'
import { defaultBudget } from '../../packages/shared/execution.js'
import { defaultProject } from '../../packages/shared/project.js'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { getIsolation } from '../../apps/server/domain/isolation.js'
import { projectConfig } from '../../apps/server/checkout/project.js'
import { migrations } from '../../apps/server/store/migrations.js'
import { layerCLI, layerId, LayerStore, type Call } from '../../apps/server/workspace/layer-cli.js'
import { Releases } from '../../apps/server/domain/releases.js'
import { setup } from './fixture.js'

const cli = [
  '--import',
  'tsx',
  '--import',
  './tests/workspace/without-git.mjs',
  'scripts/offline-backup.ts',
]
async function offline(...args: string[]) {
  const { stdout } = await promisify(execFile)(process.execPath, [...cli, ...args], { timeout: 60000 })
  return JSON.parse(stdout)
}

function snapshots(f: Awaited<ReturnType<typeof setup>>) {
  const maintenance = new Maintenance(f.app.offices)
  const state = () => maintenance.state(f.w)
  const create = () => maintenance.run(f.w, { action: 'create', confirm: true, commandId: uid() })
  const restore = async () => {
    const view = await state()
    return maintenance.run(f.w, {
      action: 'restore',
      confirm: true,
      commandId: uid(),
      id: view.backups[0].id,
      token: view.token,
      phrase: restoreConfirmation,
    })
  }
  return { state, create, restore }
}

test('快照恢复在预约和重启时都检查紧急停止，不允许恢复旧版派单授权', async (t) => {
  const f = await setup(t)
  const s = f.app.offices.store
  const { create, restore } = snapshots(f)
  await create()
  await restore()
  // Simulate a control-plane update without a new workspace event. Sequence
  // equality alone cannot protect a pending restore from this transition.
  s.transaction(() => lockRestored(s.db))
  await f.app.api.close()
  await applyRestore(s.data)
  const restored = await f.restart()
  const safety = restored.store.db.prepare('SELECT stopped,version FROM emergency_state').get()
  assert.equal(safety?.stopped, 1)
  assert.equal(safety?.version, 1)
  const after = snapshots(f)
  const view = await after.state()
  assert.equal(view.pending, null)
  assert.match(view.last, /未恢复.*紧急停止/)
  await assert.rejects(after.restore(), /紧急停止/)
})

test('恢复快照不能放松页面验收或容器要求，重启后旧候选仍被拒绝', async (t) => {
  const f = await setup(t)
  const { w, rootId, releases } = f
  const { body } = await f.run()
  const s = f.app.offices.store
  const before = snapshots(f)
  await before.create()
  await before.restore()
  // Keep seq unchanged to exercise the second, pre-replacement check.
  const page = JSON.stringify({ ...defaultProject(), enabled: true, version: 1 })
  const container = JSON.stringify({
    ...defaultIsolation(),
    ai: 'container',
    requireContainer: true,
    version: 1,
  })
  s.run('INSERT INTO project_config VALUES(?,?,1,?)', w, rootId, page)
  s.run('INSERT INTO project_isolation VALUES(?,?)', w, container)
  await assert.rejects(releases.publish(w, body), /项目验证配置已变更/)
  await f.app.api.close()
  await applyRestore(s.data)
  const o = await f.restart()
  const after = snapshots(f)
  assert.match((await after.state()).last, /未恢复.*隔离要求/)
  assert.ok(getIsolation(o.store, w).requireContainer)
  assert.ok(projectConfig(o.store, w, rootId).enabled)
  const verified = new Releases(o, f.app.queue.vault, o.backend.versions!)
  await assert.rejects(verified.publish(w, body), /项目验证配置已变更/)
  await assert.rejects(after.restore(), /验收方案/)
  o.store.run('DELETE FROM project_config')
  await assert.rejects(after.restore(), /隔离要求/)
  o.store.run('INSERT INTO project_config VALUES(?,?,1,?)', w, rootId, page)
  await after.create()
  o.store.run('UPDATE project_config SET version=2')
  await assert.rejects(after.restore(), /验收方案/)
  o.store.run('UPDATE project_config SET version=1')
  o.store.run('DELETE FROM project_isolation')
  await assert.rejects(after.restore(), /隔离要求/)
})

test('快照保护配置、授权、核账和导出副本的独立命令回执', async (t) => {
  const f = await setup(t)
  const { create, restore } = snapshots(f)
  const s = f.app.offices.store
  await create()
  for (const name of [
    'project.configure/' + f.rootId,
    'isolation',
    'usage.reconcile',
    'import.intent',
    'project.write',
    'export.preserve',
    'filter-views/owner/create',
  ]) {
    const commandId = uid()
    s.command(f.w, name, { commandId }, () => ({ id: f.rootId }))
    await assert.rejects(restore(), /回执与快照不同/)
    s.run('DELETE FROM commands WHERE command_id=?', commandId)
  }
  await restore()
})

test('旧快照不能覆盖未派发需求或单独的组队回执，普通项目创建仍可恢复', async (t) => {
  const f = await setup(t)
  const o = f.app.offices
  const s = o.store
  const { create, restore } = snapshots(f)
  const w = s.command(undefined, 'create', { commandId: uid() }, () =>
    o.create('新项目', [], undefined, true),
  ).data.id
  await create()
  const request = '保留我还没有派发的需求'
  s.transaction(() => o.saveRequest(w, 0, request))
  await assert.rejects(restore(), /按需组队/)
  assert.equal(o.snapshot(w).initialRequest, request)
  await create()
  for (const name of ['/initial-request', '/assemble', '/space/clear', 'create']) {
    const commandId = uid()
    s.command(w, name, { commandId }, () => ({ id: w }))
    await assert.rejects(restore(), /按需组队.*回执/)
    s.run('DELETE FROM commands WHERE command_id=?', commandId)
  }
  s.command(undefined, 'create', { commandId: uid() }, () => o.create('普通项目', []))
  await restore()
})

test('已预约的恢复在重启时重新核对工位偏好，保留原组队回执', async (t) => {
  const f = await setup(t)
  const o = f.app.offices
  const s = o.store
  const w = s.transaction(() => o.create('按需组队', [], undefined, true)).id
  const request = '写一篇文章'
  s.transaction(() => o.saveRequest(w, 0, request))
  const body = { commandId: uid(), expectedVersion: 1, request, members: [{ name: '小满', role: '编辑' }] }
  const result = s.command(w, '/assemble', body, () => o.assemble(w, body)).data
  const before = snapshots(f)
  await before.create()
  await before.restore()
  // Simulate changed preferences without changing the event cursor.
  s.run('UPDATE project_desks SET preferred=2 WHERE workspace_id=?', w)
  await f.app.api.close()
  await applyRestore(s.data)
  const restarted = await f.restart()
  const after = snapshots(f)
  assert.match((await after.state()).last, /未恢复.*按需组队/)
  assert.deepEqual(restarted.store.replay(w, '/assemble', body), result)
  assert.equal(
    restarted.store.need<{ preferred: number }>(
      'SELECT preferred FROM project_desks WHERE workspace_id=?',
      w,
    ).preferred,
    2,
  )
  await assert.rejects(after.restore(), /按需组队/)
})

test('个人筛选视图不写入共享事件，恢复前仍会检查其变更', async (t) => {
  const f = await setup(t)
  const { create, restore } = snapshots(f)
  const s = f.app.offices.store
  await create()
  s.run(
    'INSERT INTO filter_views(id,workspace_id,name,filters_json) VALUES(?,?,?,?)',
    uid(),
    f.w,
    '我的待办',
    JSON.stringify({ q: '', employeeId: '', status: '', from: '', to: '' }),
  )
  await assert.rejects(restore(), /个人筛选视图/)
})

test('快照不能抹去中断的 Git 操作、后续状态或单次命令回执', async (t) => {
  const f = await setup(t)
  const { w, rootId } = f
  const s = f.app.offices.store
  const before = snapshots(f)
  await before.create()
  await before.restore()
  // Match the pre-I/O transaction of GitIntegration.apply. A process can
  // die after the external write but before finish() emits any event.
  const body = { commandId: uid() }
  const name = 'git:' + rootId
  s.command(w, name, body, () => {
    s.run(
      `INSERT INTO git_operations(id,workspace_id,root_id,kind,branch,state,created_at)
       VALUES(?,?,?,'branch','review','unconfirmed',?)`,
      body.commandId,
      w,
      rootId,
      Date.now(),
    )
    return { id: body.commandId }
  })
  await f.app.api.close()
  await applyRestore(s.data)
  const { store } = await f.restart()
  const after = snapshots(f)
  const view = await after.state()
  assert.equal(view.pending, null)
  assert.match(view.last, /未恢复.*Git/)
  assert.equal(store.db.prepare('SELECT state FROM git_operations').get()?.state, 'unconfirmed')
  assert.deepEqual(store.replay(w, name, body), { id: body.commandId })
  await assert.rejects(after.restore(), /Git/)
  await after.create()
  store.run("UPDATE git_operations SET state='completed' WHERE id=?", body.commandId)
  await assert.rejects(after.restore(), /Git/)
  await after.create()
  await after.restore()
  store.run('UPDATE commands SET request_digest=? WHERE command_id=?', sha('changed'), body.commandId)
  await f.app.api.close()
  await applyRestore(store.data)
  const restarted = await f.restart()
  const changed = snapshots(f)
  assert.match((await changed.state()).last, /未恢复.*Git/)
  await assert.rejects(changed.restore(), /Git/)
  assert.throws(() => restarted.store.replay(w, name, body), /请求编号/)
})

test('自建项目降为只读或移除后，旧快照不能恢复授权', async (t) => {
  const f = await setup(t)
  const {
    w,
    app: { offices },
  } = f
  const s = offices.store
  const { id } = await offices.newProject(w, {
    commandId: uid(),
    name: '内部工具',
    expectedVersion: s.office(w).version,
  })
  const before = snapshots(f)
  await before.create()
  s.transaction(() =>
    offices.changeRoot(w, { action: 'read', rootId: id, expectedVersion: s.office(w).version }),
  )
  await assert.rejects(before.restore(), /授权/)
  assert.throws(() => offices.root(w, id, true), /授权/)
  await before.create()
  await before.restore()
  // Isolate detachment from the access mode, primary flag and event cursor.
  s.run('INSERT INTO detached_roots(workspace_id,root_id) VALUES(?,?)', w, id)
  await f.app.api.close()
  await applyRestore(s.data)
  const restarted = await f.restart()
  const after = snapshots(f)
  assert.match((await after.state()).last, /未恢复.*授权/)
  await assert.rejects(after.restore(), /授权/)
  assert.throws(() => restarted.root(w, id), /移除/)
  assert.equal(restarted.snapshot(w).detached?.find((r) => r.id === id)?.accessMode, 'read')
  await after.create()
  await after.restore()
  await f.app.api.close()
  await applyRestore(s.data)
  const restored = await f.restart()
  assert.match((await snapshots(f).state()).last, /^已恢复/)
  assert.throws(() => restored.root(w, id), /移除/)
})

test('快照保留工作区人工核对的命令回执', async (t) => {
  const f = await setup(t)
  const { create, restore } = snapshots(f)
  const s = f.app.offices.store
  const body = { commandId: uid() }
  s.command(f.w, 'workspace.close', body, () => ({ reason: '已人工核对' }))
  await create()
  s.run("UPDATE commands SET result_json='{}' WHERE command_id=?", body.commandId)
  await assert.rejects(restore(), /工作区/)
})

test('快照恢复保留只新增了审计事件的目标，不能丢失目标历史', async (t) => {
  const f = await setup(t)
  const s = f.app.offices.store
  const { create, restore, state } = snapshots(f)
  s.transaction(() => {
    s.run(
      "INSERT INTO goals(id,workspace_id,generation,status,created_at,updated_at) VALUES ('draft',?,1,'draft',1,2)",
      f.w,
    )
    s.run(
      "INSERT INTO goal_plans(goal_id,generation,plan_json,scope_json,digest) VALUES('draft',1,'{}','{}',?)",
      '3'.repeat(64),
    )
  })
  await create()
  s.run("INSERT INTO goal_events(goal_id,generation,at,message) VALUES ('draft',1,3,'核对草稿')")
  await assert.rejects(restore(), /研发目标/)
  assert.equal((await state()).pending, null)
  assert.equal(s.db.prepare('SELECT message FROM goal_events').get()?.message, '核对草稿')
  // SQLite TEXT may contain NUL, and timestamps can exceed JS safe integers.
  s.run('UPDATE goals SET reason=?,updated_at=?', '核对\0甲', 2n ** 53n)
  await create()
  await restore()
  await new Maintenance(f.app.offices).run(f.w, {
    action: 'cancel',
    commandId: uid(),
    id: (await state()).pending!,
    confirm: true,
  })
  s.run('UPDATE goals SET reason=?', '核对\0乙')
  await assert.rejects(restore(), /研发目标/)
})

// Exercise storage in the quiet gap between observations. No worker or
// scheduler consumes these synthetic records, even after the deadline.
function startTrial(db: DatabaseSync, w: string, root: string) {
  db.prepare(
    `INSERT INTO learning_proposals
    (id,workspace_id,root_id,plan_json,digest,status,created_at,expires_at,use_limit)
    VALUES('study',?,?,'{}',?,'trial',1,2,2)`,
  ).run(w, root, sha(JSON.stringify(['study', '{}'])))
}

test('快照恢复拒绝回退策略审计，试用与采用期间禁止备份', async (t) => {
  const f = await setup(t)
  const s = f.app.offices.store
  const { create, restore, state } = snapshots(f)
  await f.run()
  await f.app.queue.close()
  await create()
  startTrial(s.db, f.w, f.rootId)
  assert.equal((await state()).busy, true)
  await assert.rejects(create(), /改进策略/)
  await assert.rejects(restore(), /改进策略/)
  s.run("UPDATE learning_proposals SET status='ready',version=version+1")
  assert.equal((await state()).busy, false)
  await assert.rejects(restore(), /改进策略/)
  s.run("UPDATE learning_proposals SET status='adopted',version=version+1")
  await assert.rejects(create(), /改进策略/)
  s.run(`INSERT INTO learning_uses(run_id,proposal_id,task_id,phase,at)
    SELECT id,'study',task_id,'adopted',1 FROM runs WHERE kind='verification'`)
  s.run("UPDATE learning_proposals SET status='rolled_back',expires_at=NULL,version=version+1")
  await assert.rejects(create(), /改进策略/)
  s.run("UPDATE learning_uses SET outcome='invalid'")
  await create()
  await restore()
  // A local audit may be appended without a new workspace event. Recheck
  // the actual learning history on restart before switching the database.
  s.run(
    `INSERT INTO commands(command_id,workspace_id,name,request_digest,result_json)
    VALUES('revoke',?,'learning.rollback/study',?,'{}')`,
    f.w,
    sha('withdraw'),
  )
  s.run(
    "INSERT INTO learning_events(proposal_id,at,message,command_id) VALUES('study',3,'人工回退','revoke')",
  )
  await f.app.api.close()
  await applyRestore(s.data)
  const restarted = await f.restart()
  const after = snapshots(f)
  assert.match((await after.state()).last, /未恢复.*改进策略/)
  await assert.rejects(after.restore(), /改进策略/)
  assert.equal(restarted.store.db.prepare('SELECT message FROM learning_events').get()?.message, '人工回退')
  await after.create()
  restarted.store.run("UPDATE commands SET request_digest=? WHERE command_id='revoke'", sha('changed'))
  await assert.rejects(after.restore(), /审批命令/)
})

test('离线备份拒绝仍在试用或采用的策略', async (t) => {
  const { app, dir, rootId, w } = await setup(t)
  const data = app.offices.store.data
  await app.api.close()
  const backup = join(dir, 'backup'),
    key = join(dir, 'key')
  await offline('keygen', key)
  for (const status of ['trial', 'adopted']) {
    const db = new DatabaseSync(join(data, 'studio.sqlite'))
    try {
      if (status === 'trial') startTrial(db, w, rootId)
      else {
        db.exec("UPDATE learning_proposals SET status='ready',version=version+1")
        db.exec("UPDATE learning_proposals SET status='adopted',version=version+1")
      }
    } finally {
      db.close()
    }
    await assert.rejects(offline('create', data, backup, key), /改进策略/)
    await assert.rejects(stat(backup), { code: 'ENOENT' })
  }
})

test('快照恢复拒绝回退计费清单和项目预算，即使交付与分支记录一致', async (t) => {
  const f = await setup(t)
  const s = f.app.offices.store
  const { create, restore, state } = snapshots(f)
  await f.run()
  await f.app.queue.close()
  await create()
  // The provider's charge can settle after an earlier local capture.
  s.run('UPDATE model_runs SET reported=1,input=21,output=9,cost_usd=0.2')
  await assert.rejects(restore(), /预算用量/)
  await create()
  s.run('INSERT INTO project_budget VALUES(?,?)', f.w, JSON.stringify({ ...defaultBudget(), calls: 1 }))
  await assert.rejects(restore(), /预算用量/)
  assert.equal((await state()).pending, null)
  assert.equal(s.db.prepare('SELECT sum(input+output) n FROM model_runs').get()?.n, 30)
})

test('离线备份拒绝运行队列暂空但仍在自动推进的目标，包括已越过截止时间的旧授权', async (t) => {
  const { app, dir, w } = await setup(t)
  const data = app.offices.store.data
  await app.api.close()
  // Simulate the gap between two attempts of a now-expired goal. No worker
  // is running and no service will see the synthetic plan in this fixture.
  const db = new DatabaseSync(join(data, 'studio.sqlite'))
  try {
    db.exec('BEGIN IMMEDIATE')
    db.prepare(
      "INSERT INTO goals(id,workspace_id,generation,status,created_at,updated_at) VALUES ('gap',?,1,'running',1,2)",
    ).run(w)
    db.prepare(
      "INSERT INTO commands(command_id,workspace_id,name,request_digest,result_json) VALUES('approval',?,'goal.approve',?,'{}')",
    ).run(w, '1'.repeat(64))
    db.prepare(
      "INSERT INTO goal_plans(goal_id,generation,plan_json,scope_json,digest,approved_at,expires_at,command_id) VALUES('gap',1,'{}','{}',?,1,2,'approval')",
    ).run('2'.repeat(64))
    db.exec('COMMIT')
    assert.equal(db.prepare('SELECT count(*) n FROM runs').get()?.n, 0)
  } finally {
    db.close()
  }
  const backup = join(dir, 'backup'),
    key = join(dir, 'key')
  await offline('keygen', key)
  await assert.rejects(offline('create', data, backup, key), /研发目标/)
  await assert.rejects(stat(backup), { code: 'ENOENT' })
})

test('离线备份 · 跨进程排斥写入者，拒绝嵌套路径、越权读取及遗留工作区', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-backup-policy-')))
  t.after(() => rm(dir, { recursive: true }))
  const data = join(dir, 'office'),
    key = join(dir, 'key'),
    backup = join(dir, 'archive')
  await mkdir(data, { mode: 0o700 })
  await offline('keygen', key)
  const create = () => offline('create', data, backup, key)
  await assert.rejects(create(), /数据目录/)
  await writeFile(join(data, 'studio.sqlite'), '')
  const lock = lockInstance(data)
  try {
    await assert.rejects(create(), /已有服务/)
  } finally {
    lock.close()
  }
  await assert.rejects(offline('create', data, join(data, 'nested'), key), /分开存放/)
  await assert.rejects(offline('keygen', key), /已经存在/)
  await chmod(key, 0o644)
  await assert.rejects(create(), /权限/)
  await chmod(key, 0o600)
  const linked = join(data, 'linked')
  await symlink(key, linked)
  await assert.rejects(create(), /链接/)
  await rm(linked)
  await writeFile(join(dir, 'private'), 'secret')
  await link(join(dir, 'private'), linked)
  await assert.rejects(create(), /链接/)
  await rm(linked)
  const pending = join(data, 'copies', 'office-a', 'run-a')
  await mkdir(pending, { recursive: true })
  await writeFile(join(pending, 'draft'), 'unsaved')
  await assert.rejects(create(), /未保存/)
  assert.equal(await readFile(join(pending, 'draft'), 'utf8'), 'unsaved')
  await assert.rejects(stat(backup), { code: 'ENOENT' })
})

test('离线备份 · 未裁决的异常发布阻断备份，不重发', async (t) => {
  const { run, w, releases, state, app, dir } = await setup(t)
  const { body } = await run()
  state.lost = true
  await assert.rejects(releases.publish(w, body), /lost/)
  const data = app.offices.store.data,
    backup = join(dir, 'archive'),
    key = join(dir, 'key')
  await app.api.close()
  await offline('keygen', key)
  await assert.rejects(offline('create', data, backup, key), /发布结果/)
  await assert.rejects(stat(backup), { code: 'ENOENT' })
  assert.equal(state.publications, 1)
})

// Kill only the disposable CLI after its copy of studio.sqlite is durable.
// No test switches or signals are exposed by the production command.
function interrupt(target: string, ...args: string[]) {
  const preload = `
    import fs from 'node:fs'
    import {syncBuiltinESMExports} from 'node:module'
    const flush=fs.fsyncSync
    fs.fsyncSync=fd=>{
      flush(fd)
      const file=fs.lstatSync(process.env.PINE_TEST_COPY,{throwIfNoEntry:false})
      if(file && fs.fstatSync(fd).ino===file.ino) process.kill(process.pid,'SIGKILL')
    }
    syncBuiltinESMExports()`
  const child = spawnSync(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(preload), ...cli, ...args],
    {
      timeout: 30000,
      encoding: 'utf8',
      env: { ...process.env, PINE_TEST_COPY: join(target, 'studio.sqlite') },
    },
  )
  assert.ifError(child.error)
  assert.equal(child.signal, 'SIGKILL', child.stderr)
}

async function createHistory(data: string, call: Call) {
  const app = await createApp({ data })
  try {
    const { offices } = app
    const w = offices.lobby().workspaces[0].id
    const command = { commandId: uid(), name: 'original', expectedVersion: offices.store.office(w).version }
    const { id } = await offices.newProject(w, command)
    const { info } = await offices.inspect(w, id, true)
    const { project } = offices.store.need<{ project: string }>(
      'SELECT project FROM version_projects WHERE identity=?',
      info.identity,
    )
    const branch = 'draft'
    await new LayerStore(call).fork({ project, branch: 'main', commit: info.base }, branch)
    const edit = async (base: string, from: string, to: string) => {
      const out = await call(
        'file',
        'edit',
        project,
        branch,
        '/README.md',
        '--old-string',
        from,
        '--new-string',
        to,
        '--expected',
        base,
      )
      return layerId.parse((out as { commit: unknown }).commit)
    }
    const first = await edit(info.base, 'original', 'first')
    const second = await edit(first, 'first', 'second')
    const learning = app.queue.learning
    const sample = learning.list(w).roots.find((r) => r.sample)!
    learning.propose(w, { commandId: uid(), rootId: sample.id })
    const proposals = learning.list(w).proposals
    assert.equal(proposals[0].status, 'blocked')
    assert.equal(proposals[0].events.length, 1)
    return { w, command, id, info, project, branch, first, second, proposals }
  } finally {
    await app.api.close()
  }
}

test(
  'LayerFS · 真实存储 · 仅恢复 SQLite 时拒绝启动，完整离线还原后能读取项目和历史版本',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    // This isolated home never runs models or mounts workspaces.
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-backup-')))
    t.after(() => rm(dir, { recursive: true }))
    const data = join(dir, 'office')
    const backup = join(dir, 'backup')
    const call = layerCLI(join(data, 'layerfs'))
    const history = await createHistory(data, call)
    assert.deepEqual(await call('workspace', 'list'), { items: [] })
    assert.deepEqual(await call('sandbox', 'list'), { items: [] })

    // PineOffice binds managed roots to their absolute path. Keep the original
    // offline and restore from the copy into the now-vacant path.
    const copy = { recursive: true, force: false, errorOnExist: true }
    const key = join(dir, 'key')
    await offline('keygen', key)
    const saved = await offline('create', data, backup, key)
    assert.equal(saved.projects, 2)
    assert.equal((await offline('verify', backup, key)).digest, saved.digest)
    await assert.rejects(offline('restore', data, backup, key), /已经存在/)
    await rename(data, join(dir, 'offline'))
    await mkdir(data, { mode: 0o700 })
    await cp(join(backup, 'payload', 'studio.sqlite'), join(data, 'studio.sqlite'), copy)
    await assert.rejects(async () => (await createApp({ data })).api.close(), /LayerFS 存储缺失/)
    await rename(data, join(dir, 'incomplete'))
    const receipt = await offline('restore', data, backup, key)
    assert.equal(receipt.restoredVersion, migrations.length)
    assert.equal(receipt.emergencyStopped, true)

    const restored = await createApp({ data })
    try {
      const s = restored.offices.store
      assert.equal(s.db.prepare('SELECT stopped FROM emergency_state').get()?.stopped, 1)
      assert.equal(s.db.prepare('SELECT actor FROM emergency_actions').get()?.actor, 'offline-restore')
      assert.deepEqual(restored.queue.learning.list(history.w).proposals, history.proposals)
      const { w, command, id, info, project, branch, first, second } = history
      assert.deepEqual((await restored.offices.inspect(w, id, true)).info, info)
      assert.deepEqual(await restored.offices.newProject(w, command), { id })
      assert.partialDeepStrictEqual(await call('store', 'verify', 'pine'), {
        status: 'ok',
        problems_count: 0,
      })
      assert.partialDeepStrictEqual(await call('branch', 'get', project, branch), { commit: second })
      for (const [commit, text] of [
        [info.base, 'original'],
        [first, 'first'],
        [second, 'second'],
      ]) {
        const out = join(dir, text)
        await restored.offices.backend.versions!.export({ project, branch, commit }, out)
        assert.equal(await readFile(join(out, 'README.md'), 'utf8'), '# ' + text + '\n')
      }
    } finally {
      await restored.api.close()
    }
  },
)

test(
  'LayerFS · 真实挂载 · 完整还原已发布的集成、证据和历史分支，允许再次挂载',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1', timeout: 240000 },
  async (t) => {
    const f = await setup(t, true)
    const { run, app, releases, w, dir, rootId } = f
    const backup = join(dir, 'archive'),
      key = join(dir, 'key'),
      data = app.offices.store.data
    await offline('keygen', key)
    f.behavior.disjoint = true
    const left = await run(),
      right = await run()
    const { body } = await run(undefined, 'accept', 0, [left.body.revisionId, right.body.revisionId])
    const published = await releases.publish(w, body)
    const integration = app.offices.store.need<{ project: string; branch: string; commitId: string }>(
      'SELECT * FROM integration_versions',
    )
    const evidence = app.offices.store.need<{ id: string }>(
      "SELECT id FROM artifacts WHERE kind='report' AND revision_id=?",
      body.revisionId,
    )
    const { file, bytes: original } = app.queue.vault.get(w, evidence.id)
    const charges = app.offices.store.all('SELECT * FROM model_runs ORDER BY run_id')
    assert.equal(charges.length, 3)
    // A restore of an already stopped studio must never release the old lock.
    app.offices.store.transaction(() => lockRestored(app.offices.store.db))
    const call = layerCLI(join(data, 'layerfs'))
    await app.api.close()
    await assert.rejects(offline('create', data, backup, key), /守护进程/)
    const deadline = Date.now() + 110000
    while (Date.now() < deadline) {
      const status = (await call('sandbox', 'get', 'host', '--detail')) as { daemons: { ended: boolean }[] }
      if (status.daemons.every((d) => d.ended)) break
      await sleep(1500)
    }
    const saved = await offline('create', data, backup, key)
    assert.equal(saved.versions, 5)
    assert.ok(saved.evidence >= 6)
    const copied = join(backup, 'payload', file.slice(data.length))
    await writeFile(copied, 'tampered')
    await assert.rejects(offline('verify', backup, key), /摘要/)
    await writeFile(copied, original)
    await rename(data, join(dir, 'source-offline'))
    await offline('restore', data, backup, key)
    const restored = await f.restart()
    assert.deepEqual(restored.store.all('SELECT * FROM model_runs ORDER BY run_id'), charges)
    assert.equal(
      restored.store.db.prepare('SELECT version FROM emergency_state WHERE stopped=1').get()?.version,
      2,
    )
    assert.equal(
      restored.store.db.prepare('SELECT count(*) n FROM emergency_actions WHERE stopped=1').get()?.n,
      2,
    )
    const versions = restored.backend.versions!
    const verified = new Releases(restored, f.app.queue.vault, versions)
    assert.equal((await restored.inspect(w, rootId, true)).info.base, published.id)
    assert.deepEqual(f.app.queue.vault.get(w, evidence.id).bytes, original)
    await verified.download(w, body.revisionId, async (out) => {
      for (let i = 1; i <= 3; i++)
        assert.equal(await readFile(join(out, 'file' + i + '.txt'), 'utf8'), 'content')
    })
    const store = new LayerStore(call),
      branch = 'recovered',
      out = join(dir, 'remount')
    await store.fork(
      { project: integration.project, branch: integration.branch, commit: integration.commitId },
      branch,
    )
    await mkdir(out, { mode: 0o700 })
    await store.mount(integration.project, branch, out, integration.commitId)
    try {
      assert.equal(await readFile(join(out, 'file2.txt'), 'utf8'), 'content')
      await assert.rejects(readFile(join(out, 'file3.txt')), { code: 'ENOENT' })
    } finally {
      await store.unmount(branch)
    }
  },
)

test(
  'LayerFS · 真实存储 · v11 备份还原抗中断和篡改，旧账号和计划不自动恢复',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-archive-legacy-')))
    t.after(() => rm(dir, { recursive: true }))
    const data = join(dir, 'studio'),
      backup = join(dir, 'archive'),
      key = join(dir, 'key')
    await mkdir(join(data, 'layerfs'), { recursive: true, mode: 0o700 })
    const project = 'pine/p' + uid().replaceAll('-', '')
    const source = join(data, 'storefront')
    await mkdir(source, { mode: 0o700 })
    await writeFile(join(source, 'sample.txt'), 'before migration')
    const versions = new LayerStore(layerCLI(join(data, 'layerfs')))
    await versions.init(false)
    const commit = await versions.import(project, source)
    const sqlite = join(data, 'studio.sqlite')
    const db = new DatabaseSync(sqlite)
    try {
      for (const step of migrations.slice(0, 11)) db.exec(step)
      db.exec(`PRAGMA user_version=11;
      INSERT INTO workspace_storage VALUES(1,'layerfs');
      INSERT INTO workspaces(id,name) VALUES('office','legacy');
      INSERT INTO accounts VALUES('account','office','former','editor','secret',9999999999999,NULL);
      INSERT INTO schedules(id,workspace_id,job,next_at) VALUES('due','office','{}',1);`)
      db.prepare('INSERT INTO version_projects VALUES(?,?,?,?)').run(
        source,
        project,
        'layerfs:' + project,
        commit,
      )
    } finally {
      db.close()
    }
    await offline('keygen', key)
    const partial = join(dir, 'partial')
    interrupt(join(partial, 'payload'), 'create', data, partial, key)
    await assert.rejects(offline('verify', partial, key), /摘要/)
    const saved = await offline('create', data, backup, key)
    assert.equal(saved.version, 11)
    const other = join(dir, 'other')
    await offline('keygen', other)
    await assert.rejects(offline('verify', backup, other), /签名/)
    await assert.rejects(offline('restore', join(dir, 'wrong'), backup, key), /原绝对路径/)
    await rename(data, join(dir, 'original'))
    const file = join(backup, 'payload', 'layerfs', 'home', 'store', 'pine', 'store.sqlite')
    const original = await readFile(file)
    await writeFile(file, Buffer.alloc(original.length))
    await assert.rejects(offline('restore', data, backup, key), /摘要/)
    await assert.rejects(stat(data), { code: 'ENOENT' })
    await writeFile(file, original)
    interrupt(data, 'restore', data, backup, key)
    assert.throws(() => lockInstance(data), /独立普通文件/)
    await assert.rejects(offline('restore', data, backup, key), /已经存在/)
    await rename(data, join(dir, 'interrupted'))
    const receipt = await offline('restore', data, backup, key)
    assert.equal(receipt.version, 11)
    assert.equal(receipt.restoredVersion, migrations.length)
    assert.equal(receipt.emergencyStopped, true)
    assert.ok((await readdir(data)).some((name) => /^backup-v11-\d+\.sqlite$/.test(name)))
    assert.equal((await offline('verify', backup, key)).digest, saved.digest)
    const loaded = openStudio(data)
    try {
      assert.equal(loaded.version, migrations.length)
      assert.equal(loaded.readOnly, false)
      assert.equal(loaded.db.prepare('SELECT stopped FROM emergency_state').get()?.stopped, 1)
      assert.ok(loaded.db.prepare('SELECT disabled_at FROM accounts').get()?.disabled_at)
      assert.equal(loaded.db.prepare('SELECT state FROM schedules').get()?.state, 'cancelled')
      assert.equal(await versions.head(project), commit)
    } finally {
      loaded.db.close()
    }
  },
)
