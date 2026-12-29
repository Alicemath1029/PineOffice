// This client switches only its own requests. Never reads an existing office or controls a supervisor.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.umask(0o077)
const instances = new Set()

async function stop(instance, signal = 'SIGTERM') {
  if (!instances.delete(instance)) return
  const { child, closed } = instance
  const sent = child.kill(signal)
  const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
  const [code, reason] = await closed.finally(() => clearTimeout(timer))
  assert.ok(sent && (signal === 'SIGKILL' ? reason === signal : code === 0), '服务未按预期退出')
}

async function start(data) {
  const child = spawn(
    process.execPath,
    ['dist/apps/server/main.js', '--offline', '--data', data, '--port', '0'],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const closed = once(child, 'close')
  const instance = { child, closed }
  instances.add(instance)
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  try {
    // Keep the single-use ticket and session cookie out of logs and evidence.
    const entry = await new Promise((resolve, reject) => {
      let output = ''
      child.stdout.on('data', (chunk) => {
        output += chunk
        const match = output.match(/(http:\/\/127\.0\.0\.1:\d+)\/#entry=(\S+)\s/)
        if (match) resolve(match)
        if (output.length > 8192) reject(new Error('服务就绪输出异常'))
      })
      closed.then(() => reject(new Error('服务提前退出')), reject)
    })
    const [, origin, ticket] = entry
    const request = (path, init) =>
      fetch(origin + path, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      })
    const page = await request('/')
    assert.ok(page.ok && (await page.text()).includes('id="root"'), '界面未就绪')
    const login = await request('/api/session', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket }),
    })
    assert.equal(login.status, 200)
    const cookie = login.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    instance.probe = async () => {
      const response = await request('/api/workspaces', { headers: { cookie } })
      assert.equal(response.status, 200)
      const lobby = await response.json()
      assert.equal(lobby.storage, 'layerfs')
      assert.equal(lobby.readOnly, false)
      assert.equal(lobby.codex, false)
      assert.deepEqual(lobby.providers, [])
      assert.equal(lobby.workspaces.length, 1)
      const id = lobby.workspaces[0].id
      assert.ok(id)
      return id
    }
    return instance
  } finally {
    clearTimeout(timer)
  }
}

try {
  const baseline = await start(await mkdtemp(join(tmpdir(), 'stable-')))
  const original = await baseline.probe()
  const data = await mkdtemp(join(tmpdir(), 'candidate-'))
  const candidate = await start(data)
  const isolated = await candidate.probe()
  assert.notEqual(original, isolated)
  let active = baseline
  const route = async () => active.probe()
  assert.equal(await route(), original)
  active = candidate
  assert.equal(await route(), isolated)
  await stop(candidate, 'SIGKILL')
  await assert.rejects(route())
  active = baseline
  assert.equal(await route(), original)
  const recovered = await start(data)
  assert.equal(await recovered.probe(), isolated)
  assert.equal(await route(), original)
} finally {
  await Promise.all([...instances].map((instance) => stop(instance)))
}
console.log('Isolated LayerFS readiness, local client cutover, crash rollback and restart passed.')
