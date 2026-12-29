import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request, type RequestListener } from 'node:http'
import { connect } from 'node:net'
import { test, type TestContext } from 'node:test'

type Target = { origin: string; cookie: string; csrf: string }
type Router = {
  origin: string
  token: string
  route(target: Target): void
  pause(): Promise<void>
  close(): Promise<void>
  uncertainWrites(): number
  metrics(): { active: number; requests: number; failed: number }
}
const { openRouter }: { openRouter(): Promise<Router> } = await import(
  new URL('../../scripts/upgrade-router.mjs', import.meta.url).href
)
const path = '/api/workspaces'
const office = {
  id: randomUUID(),
  name: '测试数据',
  status: 'active',
  version: 1,
  createdAt: 1,
  open: 0,
  pending: 0,
}
const lobby = {
  storage: 'layerfs',
  workspaces: [office],
  readOnly: false,
  providers: [],
  codex: false,
  picker: false,
  available: [],
}
const command = { commandId: randomUUID(), name: '隔离写入' }
const post = (body: unknown = command) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

async function backend(t: TestContext, handle: RequestListener): Promise<Target> {
  const server = createServer(handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const done = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeAllConnections()
    await done
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return {
    origin: 'http://127.0.0.1:' + address.port,
    cookie: 'pine_test=' + randomUUID(),
    csrf: randomUUID(),
  }
}
function routeTest(name: string, run: (t: TestContext, router: Router) => Promise<void>) {
  test('升级入口 · ' + name, { timeout: 15_000 }, async (t) => {
    let router: Router
    try {
      router = await openRouter()
    } catch (error) {
      const e = error as NodeJS.ErrnoException
      if (process.env.PINE_REQUIRE_LOOPBACK !== '1' && e.syscall === 'listen' && e.code === 'EPERM') {
        t.skip('本机不允许监听回环端口')
        return
      }
      throw error
    }
    t.after(() => router.close())
    await run(t, router)
  })
}
function send(r: Router, init: RequestInit = {}, suffix = path) {
  return fetch(r.origin + suffix, {
    ...init,
    headers: { authorization: 'Bearer ' + r.token, ...init.headers },
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  })
}

routeTest('拒绝跨站、越权和路径旁路，凭据不跨实例透传', async (t, r) => {
  let seen = ''
  const upstream = await backend(t, async (req, res) => {
    for await (const chunk of req) seen += chunk
    seen += JSON.stringify(req.headers)
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'set-cookie': upstream.cookie })
    const payload = req.method === 'POST' ? { id: office.id } : lobby
    res.end(JSON.stringify({ ...payload, debug: { cookie: upstream.cookie, csrf: upstream.csrf } }))
  })
  assert.match(r.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(JSON.stringify(r).includes(r.token), false)
  assert.equal((await send(r)).status, 503)
  for (const origin of [
    r.origin,
    upstream.origin + '/',
    upstream.origin + '@example.org',
    'http://127.0.0.1:80',
    'http://localhost:4567',
    'https://127.0.0.1:8888',
    'http://127.0.0.1:90000',
  ]) {
    assert.throws(() => r.route({ ...upstream, origin }), /无效/)
  }
  assert.throws(() => r.route({ ...upstream, cookie: 'bad=header\r\nfoo: bar' }), /无效/)
  r.route(upstream)
  assert.equal((await fetch(r.origin + path)).status, 403)
  for (const [key, value] of Object.entries({
    authorization: 'Bearer x',
    cookie: 'a=b',
    origin: r.origin,
    referer: 'https://example.invalid',
    'sec-fetch-site': 'cross-site',
  })) {
    assert.equal((await send(r, { headers: { [key]: value } })).status, 403)
  }
  for (const suffix of [
    '/api/session',
    path + '?q=1',
    path + '/',
    path + '/root/stop',
    '/api/%77orkspaces',
    '//api/workspaces',
  ]) {
    assert.equal((await send(r, {}, suffix)).status, 404)
  }
  assert.equal((await send(r, { method: 'DELETE' })).status, 404)
  const raw = request(r.origin + path, {
    headers: { authorization: 'Bearer ' + r.token, host: 'not-localhost:3000' },
  })
  const reply = once(raw, 'response')
  raw.end()
  const [badHost] = await reply
  assert.equal(badHost.statusCode, 403)
  badHost.resume()
  assert.equal((await send(r, { method: 'POST', body: '{}' })).status, 415)
  for (const body of [
    { ...command, roots: ['secret'] },
    { ...command, grant: true },
    { name: 'no-command' },
    null,
  ]) {
    assert.equal((await send(r, post(body))).status, 400)
  }
  assert.equal((await send(r, post('x'.repeat(2048)))).status, 413)
  assert.equal(seen, '')
  const get = await send(r)
  assert.equal(get.status, 200)
  assert.equal(get.headers.get('set-cookie'), null)
  assert.deepEqual(await get.json(), lobby)
  const write = await send(r, {
    ...post(),
    headers: { 'content-type': 'application/json', 'x-pine-csrf': 'attacker' },
  })
  assert.equal(write.status, 200)
  assert.deepEqual(await write.json(), { id: office.id })
  assert.ok(
    seen.includes(upstream.cookie) && seen.includes(upstream.csrf) && seen.includes(upstream.origin),
  )
  assert.ok(!seen.includes('attacker') && !seen.includes(r.token))
  assert.ok(seen.includes(JSON.stringify({ ...command, roots: [] })))
  assert.deepEqual(r.metrics(), { active: 0, requests: 2, failed: 0 })
})

routeTest('暂停立即拒绝新流量，旧写入排空后才能切换，延迟请求不跨代', async (t, r) => {
  let release!: () => void, entered!: () => void
  const busy = new Promise<void>((resolve) => {
    entered = resolve
  })
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const calls: string[] = []
  const old = await backend(t, async (_, res) => {
    calls.push('old')
    entered()
    await wait
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: office.id }))
  })
  const next = await backend(t, (_, res) => {
    calls.push('new')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(lobby))
  })
  r.route(old)
  assert.throws(() => r.route(next), /排空/)
  const pending = send(r, post())
  await busy
  const socket = connect(+new URL(r.origin).port, '127.0.0.1')
  t.after(() => {
    socket.destroy()
  })
  await once(socket, 'connect')
  socket.write('GET ' + path + ' HTTP/1.1\r\nHost: ' + new URL(r.origin).host + '\r\n')
  const drained = r.pause()
  assert.equal(drained, r.pause())
  assert.equal((await send(r)).status, 503)
  assert.throws(() => r.route(next), /排空/)
  assert.deepEqual(r.metrics(), { active: 1, requests: 1, failed: 0 })
  release()
  await drained
  r.route(next)
  const late = once(socket, 'data')
  socket.write('Authorization: Bearer ' + r.token + '\r\n\r\n')
  assert.match(String((await late)[0]), /^HTTP\/1.1 503/)
  assert.deepEqual(await (await pending).json(), { id: office.id })
  assert.equal((await send(r)).status, 200)
  assert.deepEqual(calls, ['old', 'new'])
  assert.deepEqual(r.metrics(), { active: 0, requests: 2, failed: 0 })
  await Promise.all([r.close(), r.close()])
  assert.throws(() => r.route(old), /关闭/)
})

routeTest('重定向、响应异常或丢失回执均不重放写入', async (t, r) => {
  let count = 0
  const upstream = await backend(t, (_, res) => {
    count++
    if (count === 1) {
      res.destroy()
      return
    }
    if (count === 2) {
      res.writeHead(307, { location: upstream.origin + path })
      res.end()
      return
    }
    if (count === 3) {
      res.writeHead(500)
      res.end(upstream.cookie)
      return
    }
    if (count === 4) {
      res.writeHead(409)
      res.end(upstream.csrf)
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    if (count === 5) res.end(JSON.stringify({ id: upstream.csrf }))
    else if (count === 6) res.end('x'.repeat(512 * 1024 + 1))
    else res.end('not-json')
  })
  r.route(upstream)
  for (const expected of [502, 502, 502, 409, 502, 502, 502]) {
    const response = await send(r, post())
    assert.equal(response.status, expected)
    assert.deepEqual(await response.json(), {})
    if (expected === 502) {
      assert.equal(r.uncertainWrites(), 1)
      assert.equal((await send(r, post({ ...command, commandId: randomUUID() }))).status, 503)
      await r.pause()
      r.route(upstream)
    } else assert.equal(r.uncertainWrites(), 0)
  }
  assert.equal(count, 7)
  assert.deepEqual(r.metrics(), { active: 0, requests: 7, failed: 6 })
})

routeTest('拒绝协议切换并对停滞的上游响应限时排空', async (t, r) => {
  let count = 0,
    enter!: () => void
  const waiting = new Promise<void>((resolve) => {
    enter = resolve
  })
  r.route(
    await backend(t, (_, res) => {
      if (++count === 1) {
        res.writeHead(101, { Connection: 'upgrade', Upgrade: 'websocket' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{')
      enter()
    }),
  )
  assert.equal((await send(r)).status, 502)
  const response = send(r, post())
  await waiting
  await r.pause()
  assert.equal((await response).status, 502)
  assert.deepEqual(r.metrics(), { active: 0, requests: 2, failed: 2 })
  assert.equal(count, 2)
})

routeTest('旧 v13 的大列表分页与共享续期，未决写入阻断已排队请求', async (t, r) => {
  const { managedClient } = await import(new URL('../../scripts/upgrade-process.mjs', import.meta.url).href)
  const workspaces = Array.from({ length: 6000 }, (_, i) => ({
    ...office,
    id: randomUUID(),
    name: '演练'.repeat(12) + i,
  }))
  const bytes = JSON.stringify({ ...lobby, workspaces })
  assert.ok(Buffer.byteLength(bytes) > 1024 * 1024)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const age = 12 * 60 * 60 * 1000
  const session = () => ({
    csrf: randomUUID().replaceAll('-', '') + 'x'.repeat(11),
    cookie: 'pine_' + 'a'.repeat(12) + '=' + randomUUID().replaceAll('-', '') + 'y'.repeat(11),
    expiresAt: now + age,
  })
  let writes = 0,
    renewals = 0
  let entered!: () => void, release!: () => void
  const sent = new Promise<void>((resolve) => {
    entered = resolve
  })
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const target = await backend(t, async (req, res) => {
    if (req.url === '/api/session') {
      const login = session()
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': login.cookie })
      res.end(JSON.stringify({ csrf: login.csrf }))
      return
    }
    if (req.method === 'POST') {
      writes++
      entered()
      await waiting
      res.destroy()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(bytes)
  })
  const client = await managedClient(target.origin, 'ticket', async (op: string) => {
    if (op === 'status') return { rss: 1, failed: 0, pending: 0, stopped: false, unknown: 0 }
    assert.equal(op, 'renew')
    renewals++
    return session()
  })
  const { total, identity } = await client.probe()
  assert.equal(total, 6000)
  assert.equal(identity, workspaces[0].id)
  r.route(client.target)
  const result = await send(r, {}, path + '?offset=5900')
  assert.equal(result.status, 200)
  const last = (await result.json()) as { workspaces: typeof workspaces; total: number; nextOffset: number }
  assert.equal(last.total, 6000)
  assert.deepEqual(last.workspaces, workspaces.slice(5900))
  assert.equal(last.nextOffset, null)
  assert.equal(r.metrics().failed, 0)
  const first = send(r, post())
  await sent
  now += age
  const next = send(r, post({ ...command, commandId: randomUUID() }))
  try {
    for (let i = 0; i < 100 && r.metrics().active !== 2; i++)
      await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(r.metrics().active, 2)
    assert.equal(renewals, 0)
  } finally {
    release()
  }
  assert.equal((await first).status, 502)
  assert.equal((await next).status, 503)
  assert.equal(renewals, 1)
  assert.equal(r.uncertainWrites(), 1)
  assert.equal(writes, 1)
})
