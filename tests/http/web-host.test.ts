import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'
import { createApp, siteOrigin } from '../../apps/server/http/app.js'
import { prepareEntry, requestEntry } from '../../apps/server/http/entry.js'

const host = 'studio.example',
  origin = 'https://' + host
function temp(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pine-web-')))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const runtime = join(root, 'run'),
    data = join(root, 'data')
  return { root, runtime, data, path: join(runtime, 'entry.sock') }
}

test('远程入口 · 独立私有目录，拒绝链接、重叠和已占用路径', async (t) => {
  const { root, runtime, data, path } = temp(t)
  for (const value of [
    '',
    'http://studio.example',
    origin + '/',
    origin + '?q=1',
    'https://user@studio.example',
    'bad',
  ])
    assert.throws(() => siteOrigin(value), /HTTPS/)
  assert.throws(() => prepareEntry(path, root, []), /分开/)
  assert.throws(() => prepareEntry(path, data, [join(runtime, 'project')]), /分开/)
  assert.ok(!existsSync(runtime))
  mkdirSync(runtime, { mode: 0o700 })
  chmodSync(runtime, 0o755)
  assert.throws(() => prepareEntry(path, data, []), /700/)
  chmodSync(runtime, 0o700)
  symlinkSync(runtime, join(root, 'alias'))
  assert.throws(() => prepareEntry(join(root, 'alias', 'key.sock'), data, []), /链接/)
  writeFileSync(path, 'keep')
  assert.throws(() => prepareEntry(path, data, []), /占用/)
  await assert.rejects(requestEntry(path), /账号/)
})

test('远程入口 · 并发兑付、会话隔离、过期与只读就绪状态', async (t) => {
  const { data } = temp(t)
  const { api, offices, issueEntry, ticket } = await createApp({
    data,
    storage: 'git',
    codex: false,
    publicOrigin: origin,
  })
  t.after(() => api.close())
  const login = (key: string, cookie = '') =>
    api.inject({
      method: 'POST',
      url: '/api/session',
      headers: { host, origin, cookie },
      payload: { ticket: key },
    })
  const get = (url: string, cookie = '') => api.inject({ method: 'GET', url, headers: { host, cookie } })
  assert.equal((await api.inject('/health/ready')).statusCode, 403)
  assert.deepEqual((await get('/health/ready')).json(), { ready: true })
  const results = await Promise.all([login(ticket), login(ticket)])
  assert.deepEqual(results.map((x) => x.statusCode).sort(), [200, 401])
  const a = results.find((x) => x.statusCode === 200)!,
    b = await login(issueEntry!())
  const one = String(a.headers['set-cookie']).split(';')[0],
    two = String(b.headers['set-cookie']).split(';')[0]
  assert.ok(one !== two && two.includes('='))
  const next = issueEntry!()
  assert.equal((await login(next, one)).json().csrf, a.json().csrf)
  assert.equal((await login(next)).statusCode, 401)
  const ws = '/api/workspaces/' + offices.lobby().workspaces[0].id
  for (const path of ['/git/demo', '/isolation', '/maintenance']) {
    assert.equal((await get(ws + path, one)).statusCode, 403, path)
  }
  assert.equal(
    (
      await api.inject({
        method: 'GET',
        url: '/api/workspaces',
        headers: { host, cookie: two, 'x-pine-csrf': a.json().csrf },
      })
    ).statusCode,
    401,
  )
  assert.equal(
    (
      await api.inject({
        method: 'POST',
        url: ws + '/roots/pick',
        headers: { host, origin, cookie: one, 'x-pine-csrf': a.json().csrf },
        payload: {},
      })
    ).statusCode,
    403,
  )
  const old = issueEntry!()
  for (let i = 0; i < 8; i++) issueEntry!()
  assert.equal((await login(old)).statusCode, 401)
  const expires = issueEntry!(),
    now = Date.now()
  t.mock.method(Date, 'now', () => now + 601000)
  assert.equal((await login(expires)).statusCode, 401)
  t.mock.restoreAll()
  const db = offices.store
  Object.assign(db, { readOnly: true })
  try {
    const ready = await get('/health/ready')
    assert.equal(ready.statusCode, 503)
    assert.deepEqual(ready.json(), { ready: false })
    assert.equal(
      (
        await api.inject({
          method: 'POST',
          url: '/api/session/end',
          headers: { host, origin, cookie: one, 'x-pine-csrf': a.json().csrf },
          payload: {},
        })
      ).statusCode,
      200,
    )
    assert.equal((await get('/api/session', one)).statusCode, 401)
    assert.equal((await get('/api/session', two)).statusCode, 200)
  } finally {
    Object.assign(db, { readOnly: false })
  }
})

const main = 'dist/apps/server/main.js'
function instance(t: TestContext, data: string, extra: NodeJS.ProcessEnv) {
  const env = {
    ...process.env,
    PINE_DESKTOP: '0',
    PINE_PUBLIC_ORIGIN: undefined,
    PINE_CONTAINER: '0',
    PINE_ENTRY_SOCKET: undefined,
    PINE_REMOTE_MODELS: '0',
    ...extra,
  }
  const child = spawn(
    process.execPath,
    [main, '--port', '0', '--data', data, '--storage', 'git', '--offline'],
    { env },
  )
  const exited = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  child.stderr.resume()
  const stop = async () => {
    if (child.exitCode === null) child.kill('SIGTERM')
    assert.equal((await exited)[0], 0)
  }
  t.after(stop)
  const until = async (pattern: RegExp) => {
    for (;;) {
      const { value, done } = await lines.next()
      assert.ok(!done, '服务提前退出')
      if (extra.PINE_PUBLIC_ORIGIN) assert.ok(!value.includes('#entry='))
      if (pattern.test(value)) return value as string
    }
  }
  return { child, env, until, stop }
}

test('远程入口 · 真实进程仅从私有通道签发，退出后释放路径', { timeout: 30000 }, async (t) => {
  const { path, data } = temp(t)
  const { env, until, stop } = instance(t, data, { PINE_ENTRY_SOCKET: path, PINE_PUBLIC_ORIGIN: origin })
  await until(/Web 工作室已启动/)
  const [first, second] = await Promise.all([
    requestEntry(path, origin),
    promisify(execFile)(process.execPath, [main, '--entry'], { env }),
  ])
  assert.ok(first !== second.stdout.trim() && second.stdout.trim().startsWith(origin + '/#entry='))
  await assert.rejects(requestEntry(path, 'https://another.example'), /站点地址/)
  await stop()
  assert.equal(existsSync(path), false)
})

test('桌面增强 · 原生管道申请同一回环服务的独立浏览器入口', { timeout: 30000 }, async (t) => {
  const { data } = temp(t)
  const { child, until } = instance(t, data, { PINE_DESKTOP: '1' })
  const initial = new URL(await until(/^http:/))
  child.stdin.write('open-browser\n')
  const follow = new URL((await until(/^PINE_BROWSER /)).slice('PINE_BROWSER '.length))
  assert.ok(initial.origin === follow.origin && follow.hash !== initial.hash)
  for (const [url, status] of [
    [initial, 200],
    [follow, 200],
    [follow, 401],
  ] as const) {
    const response = await fetch(initial.origin + '/api/session', {
      method: 'POST',
      headers: { origin: initial.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: url.hash.slice(7) }),
    })
    assert.equal(response.status, status)
    await response.text()
  }
})
