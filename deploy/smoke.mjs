// A separate project, throwaway volumes and a local TLS certificate. Never uses real project data.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:https'
import { fileURLToPath } from 'node:url'
import { strict as assert } from 'node:assert'
import { setTimeout as wait } from 'node:timers/promises'

const cwd = fileURLToPath(new URL('.', import.meta.url))
const project = 'pine-test-' + randomUUID()
const env = { ...process.env, COMPOSE_PROJECT_NAME: project, PINE_HOST: 'localhost' }
const files = ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.smoke.yaml']
function docker(args, show = false, input) {
  try {
    return (
      execFileSync('docker', args, {
        cwd,
        env,
        encoding: 'utf8',
        input,
        stdio: [input ? 'pipe' : 'ignore', show ? 'inherit' : 'pipe', show ? 'inherit' : 'pipe'],
        maxBuffer: 2 * 1024 * 1024,
      })?.trim() ?? ''
    )
  } catch (e) {
    if (!show && e.stderr)
      console.error(
        String(e.stderr)
          .replace(/#entry=[^\s]+/g, '#entry=[redacted]')
          .slice(-1200),
      )
    throw Error('Docker 命令失败，请检查本机引擎与 Compose 版本。')
  }
}
const compose = (args, show, input) => docker([...files, ...args], show, input)
let ca,
  port,
  cookie = '',
  csrf = ''
function call(path, { body, status = 200, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        servername: 'localhost',
        ca,
        agent: false,
        path,
        method: body ? 'POST' : 'GET',
        headers: {
          host: 'localhost',
          ...(cookie ? { cookie } : {}),
          ...(body
            ? { origin: 'https://localhost', 'content-type': 'application/json', 'x-pine-csrf': csrf }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const key = res.socket.getPeerX509Certificate().publicKey
        const chunks = []
        res.on('data', (part) => chunks.push(part))
        res.on('error', reject)
        res.on('end', () => {
          if (res.statusCode !== status)
            return reject(Error(path + ' 预期 ' + status + '，实际 ' + res.statusCode))
          const bytes = Buffer.concat(chunks)
          const data = res.headers['content-type']?.includes('json')
            ? JSON.parse(bytes.toString('utf8'))
            : undefined
          resolve({ bytes, data, headers: res.headers, key })
        })
      },
    )
    req.on('error', reject)
    req.setTimeout(15000, () => req.destroy(Error('HTTPS 请求超时。')))
    req.end(body ? JSON.stringify(body) : undefined)
  })
}
const tickets = new Set()
function ownerEntry() {
  const entry = compose(['exec', '-T', 'studio', 'node', 'dist/apps/server/main.js', '--entry'])
  const ticket = /^https:\/\/localhost\/#entry=([\w-]+)$/.exec(entry)?.[1]
  if (!ticket || tickets.has(ticket)) throw Error('未取得新的临时所有者入口。')
  tickets.add(ticket)
  return { entry, ticket }
}
function checkPrivateLogs() {
  const log = compose(['logs', '--no-color', 'studio', 'proxy'])
  assert.ok(!log.includes('#entry=') && !Array.from(tickets).some((ticket) => log.includes(ticket)))
}
function checkMobile(key) {
  // Pin only this project's certificate, after Node has verified its chain and hostname.
  const pin = createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('base64')
  const script = readFileSync(new URL('./mobile-smoke.mjs', import.meta.url), 'utf8')
  const { entry } = ownerEntry()
  compose(
    ['run', '--rm', '--no-deps', '-T', 'mobile', 'node', '--input-type=module', '-e', script],
    false,
    JSON.stringify({ entry, pin }),
  )
}
async function signedIn() {
  const { ticket } = ownerEntry()
  const login = await call('/api/session', { body: { ticket } })
  const auth = login.headers['set-cookie'][0]
  if (!['HttpOnly', 'SameSite=Strict', 'Secure'].every((k) => auth.includes(k)))
    throw Error('登录 Cookie 缺少保护属性。')
  csrf = login.data.csrf
  cookie = auth.split(';')[0]
  await call('/api/session', { status: 401, body: { ticket } })
  const { data } = await call('/api/workspaces')
  assert.equal(data.remote, true)
  assert.equal(data.storage, 'git')
  assert.equal(data.codex, false)
  assert.deepEqual(data.providers, [])
  assert.equal(data.picker, false)
  await call('/api/workspaces/' + data.workspaces[0].id + '/maintenance', { status: 403 })
  return data
}

async function checkPreview(lobby) {
  const root = lobby.available[0]
  assert.equal(root.accessMode, 'read')
  const form = { commandId: randomUUID(), name: '只读容器测试', roots: [root.id] }
  await call('/api/workspaces', { body: form, status: 403, headers: { origin: 'https://outside.invalid' } })
  await call('/api/workspaces', { body: form, status: 403, headers: { 'x-pine-csrf': 'bad' } })
  const {
    data: { id },
  } = await call('/api/workspaces', { body: form, status: 200 })
  const path = '/api/workspaces/' + id + '/roots/' + root.id
  const { data: base } = await call(path)
  const {
    data: { config },
  } = await call(path + '/preview')
  config.pages[0].selector = 'h1'
  config.pages[0].text = 'Read only'
  await call(path + '/preview/run', {
    body: { commandId: randomUUID(), config, expectedBase: base.base, confirmContainer: false },
    status: 202,
  })
  const end = Date.now() + 60000
  for (;;) {
    const {
      data: { run },
    } = await call(path + '/preview')
    if (run.status !== 'running') {
      if (
        run.status !== 'completed' ||
        run.results.length !== 2 ||
        run.results.some((r) => r.status !== 'passed')
      )
        throw Error('隔离预览失败。' + JSON.stringify(run.results))
      const { bytes } = await call(path + '/preview/' + run.id + '/mobile')
      assert.equal(bytes.readUInt32BE(16), 390)
      assert.equal(bytes.readUInt32BE(20), 844)
      break
    }
    if (Date.now() > end) throw Error('等待项目预览超时。')
    await wait(350)
  }
  return id
}

async function checkSample(w) {
  const path = '/api/workspaces/' + w
  const { data: state } = await call(path + '/state')
  const task = state.tasks[0],
    root = state.roots.find((r) => r.sample)
  const { data: base } = await call(path + '/roots/' + root.id)
  await call(path + '/tasks/' + task.id + '/runs', {
    body: {
      commandId: randomUUID(),
      employeeId: task.employeeId,
      rootId: root.id,
      expectedVersion: task.version,
      expectedBase: base.base,
      mode: 'sample',
      sampleFix: true,
      confirmWrite: true,
    },
    status: 202,
  })
  const end = Date.now() + 90000
  for (;;) {
    const { data } = await call(path + '/state')
    if (data.tasks[0].status === 'in_review') {
      const report = data.artifacts.find((a) => a.kind === 'report')
      assert.ok(report)
      const current = data.checks.filter((c) => c.revisionId === data.tasks[0].currentRevisionId)
      assert.ok(current.length >= 2 && current.every((c) => c.status === 'passed'))
      const reportPath = path + '/artifacts/' + report.id
      const { bytes } = await call(reportPath)
      assert.ok(bytes.length > 0)
      return { reportPath, bytes }
    }
    if (Date.now() > end || data.runs.some((r) => r.status === 'failed' || r.status === 'unknown'))
      throw Error('演练未完成，请检查 Chromium 沙箱及 Git。')
    await wait(450)
  }
}

try {
  const config = JSON.parse(compose(['config', '--format', 'json']))
  assert.equal(config.services.proxy.ports.length, 1)
  assert.equal(config.services.proxy.ports[0].host_ip, '127.0.0.1')
  assert.ok(!config.services.studio.ports)
  assert.ok(config.networks.backend.internal)
  assert.deepEqual(Object.keys(config.services.studio.networks), ['backend'])
  assert.ok(config.services.studio.command.includes('--offline'))
  assert.equal(config.services.studio.environment.PINE_ENTRY_SOCKET, '/tmp/pine-owner/entry.sock')
  compose(['build', 'studio', 'proxy'], true)
  compose(['run', '--rm', '--no-deps', 'seed'], true)
  compose(['up', '-d', '--wait', '--wait-timeout', '100', '--no-build', 'studio', 'proxy'], true)
  const container = compose(['ps', '-q', 'studio'])
  const [info] = JSON.parse(docker(['inspect', container]))
  assert.ok(info.HostConfig.ReadonlyRootfs)
  assert.ok(!info.HostConfig.Privileged)
  assert.ok(info.HostConfig.CapDrop.includes('ALL'))
  assert.equal(info.State.Health.Status, 'healthy')
  assert.ok(!info.Mounts.some((m) => m.Type === 'bind'))
  assert.ok(info.Mounts.find((m) => m.Destination === '/workspace/project' && !m.RW))
  assert.ok(!info.Mounts.some((m) => m.Destination.endsWith('docker.sock')))
  assert.ok(!['root', '0', ''].includes(info.Config.User))
  port = Number(compose(['port', 'proxy', '443']).split(':').at(-1))
  for (let i = 0; i < 30; i++) {
    if (
      compose([
        'exec',
        '-T',
        'proxy',
        'sh',
        '-c',
        'if [ -f /data/caddy/pki/authorities/local/root.crt ]; then echo ready; fi',
      ]) === 'ready'
    )
      break
    await wait(400)
  }
  ca = compose(['exec', '-T', 'proxy', 'cat', '/data/caddy/pki/authorities/local/root.crt'])
  const ready = await call('/health/ready')
  assert.deepEqual(ready.data, { ready: true })
  assert.equal(ready.headers['set-cookie'], undefined)
  assert.equal(ready.headers['cache-control'], 'no-store')
  const page = await call('/')
  assert.ok(page.headers['strict-transport-security'])
  const asset = /src="(\/assets\/[\w-]+\.js)"/.exec(page.bytes.toString())?.[1]
  assert.ok(asset)
  const script = await call(asset, { headers: { 'accept-encoding': 'gzip' } })
  assert.equal(script.headers['content-encoding'], 'gzip')
  await call('/api/workspaces', { status: 401 })
  const lobby = await signedIn()
  checkMobile(page.key)
  checkPrivateLogs()
  const w = await checkPreview(lobby)
  const report = await checkSample(lobby.workspaces[0].id)
  const unused = ownerEntry()
  compose(['restart', 'studio'], true)
  compose(['up', '--wait', '--wait-timeout', '100', '-d', '--no-build', 'studio', 'proxy'], true)
  assert.deepEqual((await call('/health/ready')).data, { ready: true })
  await call('/api/workspaces', { status: 401 })
  cookie = ''
  csrf = ''
  await call('/api/session', { status: 401, body: { ticket: unused.ticket } })
  const after = await signedIn()
  assert.ok(after.workspaces.some((row) => row.id === w))
  assert.ok((await call(report.reportPath)).bytes.equals(report.bytes))
  checkPrivateLogs()
  console.log(
    '通过 · HTTPS 就绪、私有入口、手机登录与 SSE、跨站拦截、只读项目双端截图、演练交付与重启持久化。',
  )
} finally {
  compose(['down', '--volumes', '--remove-orphans', '--rmi', 'local'], true)
}
