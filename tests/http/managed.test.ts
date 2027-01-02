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
import { Client, denied, lobbyPath, scope, sessionPath } from './client.js'

const { managedClient } = await import(new URL('../../scripts/upgrade-process.mjs', import.meta.url).href)
const { openRouter } = await import(new URL('../../scripts/upgrade-router.mjs', import.meta.url).href)
const age = 12 * 60 * 60 * 1000
type Session = { cookie: string; csrf: string; expiresAt: number }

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
  async function boot(managed = true) {
    const app = await createApp({ managed, data, layerCall: call })
    servers.add(app)
    return app
  }
  return { data, boot }
}

test('受管实例 · 会话隔离与普通会话期限', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const app = await setup(t).boot()
  const ordinary = await setup(t).boot(false)
  assert.equal(ordinary.renewManagedSession, undefined)
  const owner = await Client.connect(ordinary)
  await owner.login()
  const c = await Client.connect(app)
  const renew = app.renewManagedSession!
  assert.throws(renew, /尚未完成登录/)
  await c.login()
  await denied(c.write(sessionPath, { ticket: app.ticket }), 401)
  await denied(c.write(sessionPath + '/renew', {}), 404)
  await denied(c.write(sessionPath, { ticket: app.ticket, op: 'renew' }), 400)
  const fresh = renew()
  assert.equal(fresh.expiresAt, now + age)
  assert.notEqual(fresh.cookie, c.cookie)
  assert.notEqual(fresh.csrf, c.csrf)
  await denied(c.get(lobbyPath), 401)
  c.cookie = fresh.cookie
  const body = { commandId: uid(), name: '会话核对' }
  await denied(c.write(lobbyPath, body), 403)
  c.csrf = fresh.csrf
  await denied(c.write(lobbyPath, body), 409)
  assert.equal(app.managed!.status().draining, true)
  now += age - 1
  assert.equal((await owner.lobby()).workspaces.length, 1)
  assert.equal((await c.lobby()).workspaces.length, 1)
  now++
  await denied(owner.get(lobbyPath), 401)
  await denied(c.get(lobbyPath), 401)
  await denied(c.write(sessionPath, { ticket: app.ticket }), 401)
  c.cookie = renew().cookie
  assert.equal((await c.lobby()).workspaces.length, 1)
  await denied(owner.get(lobbyPath), 401)
})

// Real loopback, app and supervisor client. The private command channel and
// LayerFS are replaced here so the same clock can advance on both sides.
async function routed(t: TestContext, reply: (session: Session) => Session = (s) => s) {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const app = await setup(t).boot()
  const direct = await Client.connect(app, true)
  const router = await openRouter()
  t.after(() => router.close())
  let renewals = 0,
    writes = 0
  app.api.server.on('request', (req) => {
    if (req.method === 'POST' && req.url === lobbyPath) writes++
  })
  const { probe, target } = await managedClient(direct.origin, app.ticket, async (op: string) => {
    if (op === 'status') return app.managed!.status()
    assert.equal(op, 'renew')
    renewals++
    return reply(app.renewManagedSession!())
  })
  assert.equal((await probe()).total, 1)
  app.managed!.resume()
  router.route(target)
  const send = (name?: string) =>
    fetch(router.origin + lobbyPath, {
      method: name ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + router.token, 'content-type': 'application/json' },
      body: name ? JSON.stringify({ name, commandId: uid() }) : undefined,
      signal: AbortSignal.timeout(5000),
    })
  return {
    app,
    router,
    target,
    direct,
    probe,
    send,
    advance(ms: number) {
      now += ms
    },
    counts: () => ({ renewals, writes }),
  }
}

test('受管实例 · 跨过十二小时的探测和路由共享续期', async (t) => {
  const { router, target, direct, probe, send, advance, counts } = await routed(t)
  const origin = router.origin
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const old = target.withSession(async (session: Session) => {
    direct.cookie = session.cookie
    await wait
  })
  advance(age - 60_000)
  const first = probe()
  const write = send('跨期写入')
  try {
    for (let i = 0; !router.metrics().active && i < 100; i++) await sleep(10)
    assert.equal(router.metrics().active, 1)
    assert.deepEqual(counts(), { renewals: 0, writes: 0 })
    assert.equal((await direct.lobby()).workspaces.length, 1)
  } finally {
    release()
  }
  await Promise.all([old, first])
  assert.equal((await write).status, 200)
  await denied(direct.get(lobbyPath), 401)
  assert.deepEqual(counts(), { renewals: 1, writes: 1 })
  advance(age + 1)
  assert.equal((await send('休眠后写入')).status, 200)
  assert.equal((await probe()).total, 3)
  const read = await send()
  assert.equal(read.headers.get('set-cookie'), null)
  assert.equal(read.status, 200)
  assert.doesNotMatch(await read.text(), /csrf|cookie|expiresAt/)
  assert.deepEqual(counts(), { renewals: 2, writes: 2 })
  assert.equal(router.origin, origin)
  assert.equal(router.uncertainWrites(), 0)
  assert.deepEqual(router.metrics(), { active: 0, requests: 3, failed: 0 })
})

test('受管实例 · 续期失败关闭访问且不重放写入', async (t) => {
  for (const failure of ['lost', 'invalid']) {
    const { router, probe, send, advance, counts, app } = await routed(t, (session) => {
      if (failure === 'lost') throw new Error('模拟回执丢失')
      return { ...session, expiresAt: Date.now() + age + 1 }
    })
    advance(age)
    const rejected = await send('续期失败')
    assert.equal(rejected.status, 502)
    assert.deepEqual(await rejected.json(), {})
    await assert.rejects(probe(), /模拟回执丢失|会话无效/)
    assert.equal((await send()).status, 502)
    assert.deepEqual(counts(), { renewals: 1, writes: 0 })
    assert.equal(router.uncertainWrites(), 0)
    assert.equal(app.offices.lobby().workspaces.length, 1)
  }
  const { app, send, counts, probe } = await routed(t)
  app.renewManagedSession!()
  assert.equal((await send('意外鉴权失败')).status, 401)
  await assert.rejects(probe(), /实例探测失败/)
  assert.deepEqual(counts(), { renewals: 0, writes: 1 })
  assert.equal(app.offices.lobby().workspaces.length, 1)
})

test('受管实例 · 旧 v13 登录在原期限内可用，不能绕过续期', async (t) => {
  const request = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const response = await request(url, init)
    if (!url.endsWith(sessionPath)) return response
    const { csrf } = (await response.json()) as { csrf: string }
    return Response.json({ csrf }, { headers: { 'set-cookie': response.headers.get('set-cookie')! } })
  })
  const { send, advance, probe, counts } = await routed(t, () => {
    throw new Error('旧实例不支持续期')
  })
  advance(age - 60_001)
  assert.equal((await send()).status, 200)
  advance(1)
  await assert.rejects(probe(), /旧实例不支持续期/)
  assert.equal((await send('不允许继续写入')).status, 502)
  assert.deepEqual(counts(), { renewals: 1, writes: 0 })
})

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
  for (const path of [
    '/events',
    '/goals',
    '/emergency',
    '/maintenance',
    '/schedules',
    '/accounts',
    '/lodge?ids=' + first,
  ]) {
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
    assert.equal((await a.cmd('renew')).ok, false)
    const origin = 'http://127.0.0.1:' + ready.port
    const login = await fetch(origin + '/api/session', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: ready.ticket }),
    })
    assert.equal(login.status, 200)
    const initial = login.headers.get('set-cookie')!.split(';')[0]
    const { csrf: previous } = (await login.json()) as { csrf: string }
    a.child.send({ id: uid(), op: 'renew', expiresAt: Number.MAX_SAFE_INTEGER })
    const status = await a.cmd('status')
    assert.equal(status.session, undefined)
    assert.equal((await fetch(origin + lobbyPath, { headers: { cookie: initial } })).status, 200)
    const renewed = await a.cmd('renew')
    assert.deepEqual(Object.keys(renewed).sort(), ['id', 'ok', 'session'])
    const { cookie, csrf } = renewed.session
    assert.notEqual(cookie, initial)
    assert.notEqual(csrf, previous)
    assert.equal((await fetch(origin + lobbyPath, { headers: { cookie: initial } })).status, 401)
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
    assert.equal(a.log().includes(initial), false)
    assert.equal(a.log().includes(cookie), false)
    assert.equal(a.log().includes(csrf), false)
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

test('受管实例 · 六千办公室只探测摘要，固定入口分页保留初始身份', async (t) => {
  const { app, router, probe, send } = await routed(t)
  const db = app.offices.store
  const identity = (await probe()).identity
  const insert = db.db.prepare('INSERT INTO workspaces(id,name,created_at) VALUES(?,?,0)')
  db.transaction(() => {
    for (let i = 1; i < 6000; i++) insert.run(uid(), '演练'.repeat(12) + i)
  })
  const paths: string[] = []
  app.api.server.on('request', (req) => paths.push(req.url!))
  const health = await probe()
  assert.equal(health.identity, identity)
  assert.equal(health.total, 6000)
  assert.ok(JSON.stringify(health).length < 1024)
  assert.deepEqual(paths, [lobbyPath + '?summary=1'])
  const first = await send()
  assert.equal(first.status, 200)
  const bytes = await first.text()
  assert.ok(Buffer.byteLength(bytes) < 32 * 1024)
  const page = JSON.parse(bytes)
  assert.equal(page.total, 6000)
  assert.equal(page.nextOffset, 100)
  assert.equal(page.workspaces.length, 100)
  assert.equal(page.workspaces[0].id, identity)
  const get = (suffix: string) =>
    fetch(router.origin + lobbyPath + suffix, {
      headers: { authorization: 'Bearer ' + router.token },
    })
  const last = (await (await get('?offset=5900')).json()) as typeof page
  assert.equal(last.workspaces.length, 100)
  assert.equal(last.nextOffset, null)
  assert.equal(last.workspaces.at(-1).name, '演练'.repeat(12) + 5999)
  for (const suffix of ['?summary=1', '?offset=-1', '?offset=100&offset=0', '?offset=1e2'])
    assert.equal((await get(suffix)).status, 404)
  assert.equal((await get('?offset=0')).status, 200)
  assert.equal(router.metrics().failed, 0)
  assert.equal((await probe()).total, 6000)
})

test('受管实例 · 转发意图先落盘，回执落库失败及重启后逐项核对，拒绝陈旧确认', async (t) => {
  const { newLab, journal, supervisor } = await import(
    new URL('../../scripts/upgrade-control.mjs', import.meta.url).href
  )
  const home = newLab()
  const data = join(home, 'live', 'data')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const { call } = fixture(home)
  const app = await createApp({ data, managed: true, layerCall: call })
  t.after(() => app.api.close())
  const direct = await Client.connect(app, true)
  const { target, probe } = await managedClient(direct.origin, app.ticket, async () =>
    app.managed!.status(),
  )
  const { identity } = await probe()
  app.managed!.resume()
  const log = journal(home)
  const stable = { artifact: 'a'.repeat(64) }
  log.append('activate', { generation: 1, active: stable.artifact, identity, stable, phase: 'serving' })
  const router = await openRouter(log)
  t.after(() => router.close())
  router.route(target, 1)
  const post = (body: object) =>
    fetch(router.origin + lobbyPath, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + router.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const success = { commandId: uid(), name: '正常回执' }
  const lost = { commandId: uid(), name: '模拟丢失' }
  const absent = { commandId: uid(), name: '发送前中断', roots: [] }
  let writes = 0
  app.api.server.on('request', (req) => {
    if (req.method !== 'POST') return
    const latest = log.history().at(-1)
    assert.equal(latest.action, 'write.intent')
    assert.equal(latest.detail.commandId, ++writes === 1 ? success.commandId : lost.commandId)
    assert.equal(latest.detail.generation, 1)
    assert.equal(latest.detail.artifact, stable.artifact)
  })
  try {
    assert.throws(() => log.beginWrite(absent, 2), /代次/)
    assert.equal((await post(success)).status, 200)
    assert.equal(log.history().at(-1).action, 'write.confirmed')
    assert.deepEqual(log.view().pendingWrites, [])
    assert.equal((await post(success)).status, 409)
    t.mock.method(log, 'finishWrite', () => {
      throw new Error('模拟控制器收不到回执')
    })
    // A second in-flight intent can outlive the process before any response.
    log.beginWrite(absent, 1)
    assert.equal((await post(lost)).status, 502)
    assert.equal((await post({ commandId: uid(), name: '应当阻断' })).status, 503)
    assert.equal(writes, 2)
    assert.equal(log.view().pendingWrites.length, 2)
    assert.doesNotMatch(JSON.stringify(log.history()), /正常回执|模拟丢失|发送前中断/)
  } finally {
    await router.close()
    log.close()
  }
  let lab = await supervisor(home)
  t.after(async () => {
    await lab.close()
  })
  assert.throws(() => lab.inspect('reconcile'), /占用/)
  assert.equal(lab.summary().traffic.uncertainWrites, 2)
  await lab.close()
  const committedId = app.offices.lobby().workspaces.find((w) => w.name === lost.name)!.id
  await app.api.close()
  lab = await supervisor(home)
  assert.throws(() => lab.inspect('recover'), /未确认/)
  assert.throws(() => lab.inspect('stage'), /未确认/)
  const confirm = (plan: object) =>
    lab.execute('reconcile', { ...plan, id: uid(), reason: '复核命令和完整指纹' })
  const pending = lab.inspect('reconcile')
  assert.equal(pending.plan.intent.commandId, absent.commandId)
  assert.deepEqual(pending.plan.result, { outcome: 'absent' })
  const changed = new DatabaseSync(join(data, 'studio.sqlite'))
  changed.prepare('INSERT INTO workspaces(id,name) VALUES (?,?)').run(uid(), '模拟核对期间变化')
  changed.close()
  await assert.rejects(confirm(pending), /代次/)
  await confirm(lab.inspect('reconcile'))
  assert.equal(lab.summary().traffic.uncertainWrites, 1)
  await lab.close()
  lab = await supervisor(home)
  assert.throws(() => lab.inspect('recover'), /未确认/)
  const seen = lab.inspect('reconcile')
  assert.equal(seen.plan.intent.commandId, lost.commandId)
  assert.deepEqual(seen.plan.result, { outcome: 'committed', workspaceId: committedId })
  await confirm(seen)
  assert.equal(lab.summary().traffic.uncertainWrites, 0)
  assert.equal(lab.summary().connected, false)
  assert.throws(() => lab.inspect('reconcile'), /未决/)
  assert.equal(lab.inspect('recover').plan.identity, identity)
  assert.equal(
    lab.history().filter((e: { action: string }) => e.action === 'authorize.reconcile').length,
    2,
  )
  assert.equal(writes, 2)
})
