import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createApp } from '../../apps/server/http/app.js'
import { Store, uid } from '../../apps/server/store/index.js'
import { lockInstance } from '../../apps/server/store/database.js'
import { fixture } from '../workspace/fixture.js'
import { Client, denied, lobbyPath, scope } from './client.js'

function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pine-worker-')))
  const data = join(dir, 'office')
  mkdirSync(data, { mode: 0o700 })
  const { call } = fixture(dir)
  const servers = new Set<Awaited<ReturnType<typeof createApp>>>()
  t.after(async () => {
    for (const app of servers) await app.api.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function boot() {
    const app = await createApp({ managed: true, data, layerCall: call })
    servers.add(app)
    return app
  }
  return { data, boot }
}

test('受管实例 · 仅允许隔离空办公室，排空期间拒绝新增写入', async (t) => {
  const { boot, data } = setup(t)
  await assert.rejects(createApp({ managed: true, data, storage: 'git' }), /外部权限/)
  await assert.rejects(createApp({ managed: true, data, codex: true }), /外部权限/)
  await assert.rejects(
    createApp({ managed: true, data, publicOrigin: 'https://example.invalid' }),
    /外部权限/,
  )
  const app = await boot()
  const m = app.managed!
  const c = await Client.connect(app)
  await c.login()
  const lobby = await c.lobby()
  assert.equal(lobby.storage, 'layerfs')
  assert.deepEqual(lobby.providers, [])
  assert.equal(lobby.picker, false)
  assert.equal(lobby.codex, false)
  const first = lobby.workspaces[0].id
  const snapshot = await c.snapshot(first)
  const root = snapshot.roots[0].id
  const body = { commandId: uid(), name: '演练数据', roots: [] }
  await denied(c.write(lobbyPath, body), 409)
  m.resume()
  await denied(c.write(lobbyPath, body, 'POST', { 'x-pine-csrf': 'bad' }), 403)
  await denied(c.write(lobbyPath, body, 'POST', { origin: 'https://example.invalid' }), 403)
  await denied(c.write(lobbyPath, { ...body, roots: [root] }), 403)
  for (const path of [
    '/roots/pick',
    '/goals',
    '/emergency/stop',
    '/maintenance',
    '/schedules',
    '/accounts',
    '/tasks',
  ]) {
    await denied(c.write(scope(first) + path, body), 403)
  }
  for (const path of ['/events', '/goals', '/emergency', '/maintenance', '/schedules', '/accounts']) {
    await denied(c.get(scope(first) + path), 403)
  }
  const results = await Promise.all([c.json(c.write(lobbyPath, body)), c.json(c.write(lobbyPath, body))])
  assert.deepEqual(results[0], results[1])
  assert.equal((await c.lobby()).workspaces.length, 2)
  app.offices.store.db.exec(
    "CREATE TEMP TRIGGER fail_write BEFORE INSERT ON workspaces BEGIN SELECT RAISE(ABORT,'simulated failure'); END",
  )
  await denied(c.write(lobbyPath, { commandId: uid(), name: '错误注入' }), 500)
  assert.equal(m.status().failed, 1)
  m.drain()
  assert.equal(m.status().active, 0)
  assert.equal(m.status().failed, 1)
  await denied(c.write(lobbyPath, body), 409)
  await app.api.close()
  assert.throws(() => new Store(data), /演练/)
  assert.throws(() => lockInstance(data), /演练/)
  const next = await boot()
  assert.equal(next.managed?.status().draining, true)
  assert.equal(next.offices.lobby().workspaces.length, 2)
})

test('受管实例 · 旧库、业务数据目录和待还原状态不得自动接管', async (t) => {
  const { boot, data } = setup(t)
  const current = await boot()
  await current.api.close()
  const file = join(data, 'studio.sqlite')
  const old = new DatabaseSync(file)
  old.exec('PRAGMA user_version=12')
  old.close()
  await assert.rejects(boot(), /拒绝自动迁移/)
  const inspect = new DatabaseSync(file, { readOnly: true })
  assert.equal(inspect.prepare('PRAGMA user_version').get()?.user_version, 12)
  inspect.close()
  assert.ok(readdirSync(data).every((name) => !name.startsWith('backup-v')))
  const unrelated = setup(t)
  writeFileSync(join(unrelated.data, 'draft'), 'test')
  await assert.rejects(unrelated.boot(), /演练/)
  assert.deepEqual(readdirSync(unrelated.data), ['draft'])
  const original = setup(t)
  const regular = new Store(original.data)
  regular.close()
  await assert.rejects(original.boot(), /演练/)
  const second = setup(t)
  const worker = await second.boot()
  mkdirSync(join(second.data, 'maintenance'))
  writeFileSync(join(second.data, 'maintenance', 'pending.json'), '{}')
  assert.equal(worker.managed!.status().unknown, 1)
  assert.throws(() => worker.managed!.resume(), /待处理/)
  await worker.api.close()
  await assert.rejects(second.boot(), /演练/)
})

test('受管实例 · 旧排队、未知运行、预览、定时任务和挂载现场不重放', async (t) => {
  const { boot } = setup(t)
  const app = await boot()
  const s = app.offices.store
  const w = app.offices.lobby().workspaces[0].id
  const { roots, tasks } = app.offices.snapshot(w)
  const id = roots[0].id
  const project = s.need<{ project: string }>('SELECT project FROM version_projects').project
  const first = uid()
  s.run("UPDATE tasks SET status='active' WHERE id=?", tasks[0].id)
  for (const [run, attempt, status] of [
    [first, 1, 'unknown'],
    [uid(), 2, 'queued'],
  ] as const)
    s.run(
      "INSERT INTO runs(id,workspace_id,task_id,employee_id,root_id,kind,mode,attempt,status) VALUES(?,?,?,?,?,'implementation','sample',?,?)",
      run,
      w,
      tasks[0].id,
      tasks[0].employeeId,
      id,
      attempt,
      status,
    )
  s.run(
    "INSERT INTO workspace_leases(run_id,project,branch,start_id,state) VALUES(?,?,'r','x','mounted')",
    first,
    project,
  )
  s.run(
    "INSERT INTO project_preview(id,workspace_id,root_id,base,config,status,created_at) VALUES(?,?,?,'x','{}','running',0)",
    uid(),
    w,
    id,
  )
  s.run("INSERT INTO schedules(id,workspace_id,job,next_at) VALUES(?,?,'{}',0)", uid(), w)
  await app.api.close()
  const after = await boot()
  assert.equal(after.managed!.status().pending, 4)
  assert.equal(after.managed!.status().unknown, 2)
  assert.throws(() => after.managed!.resume(), /待处理/)
  const db = after.offices.store
  assert.equal(db.need<{ state: string }>('SELECT state FROM workspace_leases').state, 'mounted')
  assert.equal(db.need<{ status: string }>('SELECT status FROM project_preview').status, 'running')
  assert.equal(db.need<{ state: string }>('SELECT state FROM schedules').state, 'active')
  assert.deepEqual(
    db.all<{ status: string }>('SELECT status FROM runs ORDER BY attempt').map((r) => r.status),
    ['unknown', 'queued'],
  )
})

test(
  '受管实例 · 真实 LayerFS 子进程交接排空、独占和父进程断开',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1', timeout: 60000 },
  async (t) => {
    const data = realpathSync(mkdtempSync(join(tmpdir(), 'pine-managed-')))
    t.diagnostic('LayerFS test data retained for safe offline cleanup ' + data)
    const start = () => {
      const child = fork('dist/apps/server/managed.js', [data], {
        execArgv: ['--import', './tests/workspace/without-git.mjs'],
        silent: true,
      })
      const closed = once(child, 'exit')
      let log = ''
      for (const fd of [child.stdout!, child.stderr!])
        fd.on('data', (bytes) => {
          log += bytes
        })
      t.after(async () => {
        if (child.connected) child.disconnect()
        await closed
      })
      const message = () =>
        Promise.race([once(child, 'message'), closed.then(() => assert.fail('受管实例过早退出'))])
      const cmd = async (op: string) => {
        const id = uid()
        const response = message()
        child.send({ id, op })
        const [msg] = await response
        assert.equal(msg.id, id)
        return msg
      }
      return { child, closed, cmd, message, log: () => log }
    }
    const a = start()
    const [ready] = await a.message()
    assert.equal(ready.type, 'ready')
    const origin = 'http://127.0.0.1:' + ready.port
    const login = await fetch(origin + '/api/session', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: ready.ticket }),
    })
    assert.equal(login.status, 200)
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const { csrf } = (await login.json()) as { csrf: string }
    assert.equal((await a.cmd('resume')).status.draining, false)
    const other = start()
    assert.equal((await other.closed)[0], 1)
    const headers = { origin, cookie, 'x-pine-csrf': csrf, 'content-type': 'application/json' }
    const slow = request(origin + lobbyPath, { method: 'POST', headers })
    const response = once(slow, 'response')
    slow.write('{"name":"演练",')
    let active = 0
    for (let i = 0; !active && i < 150; i++) {
      await sleep(10)
      active = (await a.cmd('status')).status.active
    }
    assert.equal(active, 1)
    assert.equal((await a.cmd('drain')).status.active, 1)
    assert.equal((await a.cmd('stop')).ok, false)
    assert.equal((await a.cmd('resume')).ok, false)
    const another = await fetch(origin + lobbyPath, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: uid(), name: '已拒绝' }),
    })
    assert.equal(another.status, 409)
    slow.end('"commandId":"' + uid() + '"}')
    const [reply] = await response
    assert.equal(reply.statusCode, 200)
    reply.resume()
    await once(reply, 'end')
    const drained = await a.cmd('stop')
    assert.equal(drained.ok, true)
    assert.equal((await a.closed)[0], 0)
    assert.equal(a.log().includes(ready.ticket), false)
    assert.equal(a.log().includes(cookie), false)
    const b = start()
    const [next] = await b.message()
    assert.equal(next.type, 'ready')
    assert.equal((await b.cmd('status')).status.draining, true)
    b.child.disconnect()
    assert.equal((await b.closed)[0], 0)
    const db = new DatabaseSync(join(data, 'studio.sqlite'), { readOnly: true })
    assert.equal(db.prepare("SELECT count(*) n FROM workspaces WHERE name='演练'").get()!.n, 1)
    assert.equal(db.prepare("SELECT count(*) n FROM workspaces WHERE name='已拒绝'").get()!.n, 0)
    db.close()
  },
)
