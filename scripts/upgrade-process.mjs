// Outside the application. The only executable chosen by the operator is
// the trusted host toolchain. Neither a project nor a package supplies flags.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { verifyArtifact } from './upgrade-artifact.mjs'
import { digest } from './self-policy.mjs'

// macOS rehearsal profile. The LayerFS worker also uses transient directories
// named by its PID and nonce in the Darwin user temp directory.
const profile = String.raw`(version 1)
(allow default)
(deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp")
 (subpath "/private/var/folders") (subpath "/private/var/root") (subpath "/private/var/tmp")
 (subpath "/Library/Keychains") (subpath "/System/Volumes/Data/Users"))
(deny file-write* process-exec network* signal process-info* mach-priv-task-port)
(allow signal (target self))
(allow process-info* (target self))
(allow file-write* (literal "/dev/null"))
(allow file-read-data (subpath (param "BUILD")) (literal (param "CLI")) (literal (param "DAEMON")))
(allow process-exec (literal (param "NODE")) (literal (param "CLI")) (literal (param "DAEMON")))
(allow file-read-data file-write* (subpath (param "SLOT")))
(allow file-read-data file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/([.]layerfs-store-pending-|layerfs-store-v2-)[0-9]+-[a-f0-9]+(/|$)"))
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network* (subpath (param "SLOT")))
`
export function hostTools() {
  assert.equal(process.platform, 'darwin', '仅支持隔离的 macOS 演练机。')
  const cli = realpathSync(process.env.PINE_LAYERFS_BIN ?? '.tools/layerfs-v2.0.1/bin/layerfs')
  const daemon = join(dirname(cli), 'layerfs-daemon')
  return {
    node: process.version,
    cli,
    layerfsBinary: digest(readFileSync(cli)),
    daemon: digest(readFileSync(daemon)),
  }
}

export function sandboxArgs(slot, build, cli) {
  const bindings = {
    NODE: process.execPath,
    BUILD: build,
    SLOT: slot,
    CLI: cli,
    DAEMON: join(dirname(cli), 'layerfs-daemon'),
  }
  return [
    ...Object.entries(bindings).flatMap(([name, value]) => ['-D', name + '=' + value]),
    '-p',
    profile,
    process.execPath,
  ]
}

function bounded(promise, ms) {
  let timeout
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('受管进程响应超时。')), ms)
    }),
  ]).finally(() => clearTimeout(timeout))
}

export function idle(s) {
  assert.ok(
    s.schema === 13 && s.draining && !s.active && !s.unknown && !s.pending && !s.stopped,
    '无法确认排空或仍有未知结果。',
  )
}

function valid(s) {
  assert.ok(s && s.schema === 13 && typeof s.draining === 'boolean' && typeof s.stopped === 'boolean')
  for (const field of ['pending', 'unknown', 'active', 'failed', 'rss'])
    assert.ok(Number.isSafeInteger(s[field]) && s[field] >= 0)
  return s
}

async function request(origin, path, init) {
  const r = await fetch(origin + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(2500) })
  assert.equal(r.status, 200, '实例探测失败。')
  const { body } = r
  const chunks = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.length
    assert.ok(size <= 1024 * 1024, '实例响应过大。')
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  return { headers: r.headers, data }
}

export function makeSlot(slot) {
  mkdirSync(slot, { mode: 0o700 })
  for (const dir of ['data', 'home', 'tmp']) mkdirSync(join(slot, dir), { mode: 0o700 })
}

export async function boot(slot, build, release) {
  verifyArtifact(build, release.artifact)
  for (const dir of [slot, ...['data', 'home', 'tmp'].map((d) => join(slot, d))]) {
    const st = lstatSync(dir)
    assert.ok(
      st.isDirectory() && st.uid === process.getuid() && !(st.mode & 0o077) && realpathSync(dir) === dir,
    )
  }
  const tools = hostTools()
  assert.deepEqual(release.host, tools, '运行时工具已变化。')
  const data = join(slot, 'data')
  const child = spawn(
    '/usr/bin/sandbox-exec',
    [
      ...sandboxArgs(slot, build, tools.cli),
      '--max-old-space-size=256',
      join(build, 'dist/apps/server/managed.js'),
      data,
    ],
    {
      cwd: build,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: {
        HOME: join(slot, 'home'),
        TMPDIR: join(slot, 'tmp'),
        PATH: '/usr/bin:/bin',
        LANG: 'en_US.UTF-8',
        PINE_LAYERFS_BIN: tools.cli,
      },
    },
  )
  child.stderr.resume()
  const ready = Promise.withResolvers(),
    closed = Promise.withResolvers()
  const commands = new Map()
  let ended = false
  const exit = (code) => {
    ended = true
    closed.resolve(code)
    const err = new Error('受管实例已退出。')
    ready.reject(err)
    for (const entry of commands.values()) entry.reject(err)
  }
  child.once('error', () => exit(null))
  child.once('exit', exit)
  child.on('message', (message) => {
    if (message?.type === 'ready') ready.resolve(message)
    const entry = commands.get(message?.id)
    if (entry)
      message.ok === true ? entry.resolve(message.status) : entry.reject(new Error('实例拒绝控制请求。'))
  })
  const command = async (op) => {
    const id = randomUUID(),
      entry = Promise.withResolvers()
    try {
      assert.ok(!ended && child.connected, '受管实例已断开。')
      commands.set(id, entry)
      child.send({ id, op }, (error) => {
        if (error) entry.reject(error)
      })
      return valid(await bounded(entry.promise, 3500))
    } finally {
      commands.delete(id)
    }
  }
  const terminate = async () => {
    if (!ended) child.kill('SIGTERM')
    return bounded(closed.promise, 8000)
  }
  try {
    const { port, ticket } = await bounded(ready.promise, 25000)
    assert.ok(
      Number.isInteger(port) &&
        port >= 1024 &&
        port < 65536 &&
        typeof ticket === 'string' &&
        ticket.length <= 256,
    )
    const origin = 'http://127.0.0.1:' + port
    const page = await request(origin, '/')
    assert.ok(page.data.equals(readFileSync(join(build, 'dist/web/index.html'))), '首页与核准制品不一致。')
    const login = await request(origin, '/api/session', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket }),
    })
    const cookie = login.headers.get('set-cookie')?.split(';')[0],
      csrf = JSON.parse(login.data).csrf
    assert.ok(cookie && typeof csrf === 'string')
    const probe = async () => {
      const status = await command('status')
      assert.ok(
        status.rss > 0 &&
          status.rss < 512 * 1024 * 1024 &&
          status.failed === 0 &&
          !status.stopped &&
          !status.pending &&
          !status.unknown,
        '资源、错误或任务状态不符合切换要求。',
      )
      const { data } = await request(origin, '/api/workspaces', { headers: { cookie } })
      const lobby = JSON.parse(data)
      assert.ok(
        lobby.storage === 'layerfs' &&
          lobby.codex === false &&
          lobby.providers?.length === 0 &&
          lobby.readOnly === false &&
          !lobby.picker &&
          lobby.workspaces?.length > 0,
        '应用未就绪或权限异常。',
      )
      const ids = lobby.workspaces.map((w) => w.id)
      assert.ok(
        ids.every((id) => typeof id === 'string' && id.length > 0) && new Set(ids).size === ids.length,
      )
      return { status, ids }
    }
    const initial = await probe()
    idle(initial.status)
    return {
      command,
      probe,
      terminate,
      initial,
      target: { origin, cookie, csrf },
      pid: child.pid,
      get ended() {
        return ended
      },
      async stop() {
        idle(await command('drain'))
        idle(await command('stop'))
        assert.equal(await bounded(closed.promise, 8000), 0, '未确认实例正常退出。')
      },
    }
  } catch (error) {
    await terminate()
    throw error
  }
}
