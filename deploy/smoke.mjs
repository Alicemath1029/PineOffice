// A separate project, throwaway volumes and a local TLS certificate. Never uses real project data.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { request } from 'node:https'
import { fileURLToPath } from 'node:url'
import { strict as assert } from 'node:assert'
import { setTimeout as wait } from 'node:timers/promises'

const cwd = fileURLToPath(new URL('.', import.meta.url))
const project = 'pine-test-' + randomUUID().slice(0, 12)
const env = { ...process.env, COMPOSE_PROJECT_NAME: project, PINE_HOST: 'localhost' }
const files = ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.smoke.yaml']
function docker(args, show = false) {
  try {
    return (
      execFileSync('docker', args, {
        cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', show ? 'inherit' : 'pipe', show ? 'inherit' : 'pipe'],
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
const compose = (args, show = false) => docker([...files, ...args], show)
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
          resolve({ bytes, data, headers: res.headers })
        })
      },
    )
    req.on('error', reject)
    req.setTimeout(15000, () => req.destroy(Error('HTTPS 请求超时。')))
    req.end(body ? JSON.stringify(body) : undefined)
  })
}
async function signedIn() {
  const log = compose(['logs', '--no-color', 'studio'])
  const ticket = [...log.matchAll(/https:\/\/localhost\/#entry=([\w-]+)/g)].at(-1)?.[1]
  if (!ticket) throw Error('未取得临时测试实例的一次性入口。')
  const login = await call('/api/session', { body: { ticket } })
  const auth = login.headers['set-cookie'][0]
  if (!['HttpOnly', 'SameSite=Strict', 'Secure'].every((k) => auth.includes(k)))
    throw Error('登录 Cookie 缺少保护属性。')
  csrf = login.data.csrf
  cookie = auth.split(';')[0]
  await call('/api/session', { status: 401, body: { ticket } })
  const { data } = await call('/api/workspaces')
  assert.equal(data.remote, true)
  assert.equal(data.codex, false)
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
      assert.ok(data.artifacts.some((a) => a.kind === 'report'))
      const current = data.checks.filter((c) => c.revisionId === data.tasks[0].currentRevisionId)
      assert.ok(current.length >= 2 && current.every((c) => c.status === 'passed'))
      return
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
  compose(['build', 'studio', 'proxy'], true)
  compose(['run', '--rm', '--no-deps', 'seed'], true)
  compose(['up', '-d', '--wait', '--wait-timeout', '100', '--no-build', 'studio', 'proxy'], true)
  const container = compose(['ps', '-q', 'studio'])
  const [info] = JSON.parse(docker(['inspect', container]))
  assert.ok(info.HostConfig.ReadonlyRootfs)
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
  const page = await call('/')
  assert.ok(page.headers['strict-transport-security'])
  await call('/api/workspaces', { status: 401 })
  const lobby = await signedIn()
  const w = await checkPreview(lobby)
  await checkSample(lobby.workspaces[0].id)
  compose(['restart', 'studio'], true)
  compose(['up', '--wait', '--wait-timeout', '100', '-d', '--no-build', 'studio'], true)
  await call('/api/workspaces', { status: 401 })
  cookie = ''
  csrf = ''
  const after = await signedIn()
  assert.ok(after.workspaces.some((row) => row.id === w))
  console.log('通过 · 本机 HTTPS、一次性会话、跨站拦截、只读项目双端截图、演练交付与重启持久化。')
} finally {
  compose(['down', '--volumes', '--remove-orphans', '--rmi', 'local'], true)
}
