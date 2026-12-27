import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Lobby, Snapshot } from '../../packages/shared/index.js'
import { createSample } from '../../apps/server/checkout/index.js'
import { createApp } from '../../apps/server/http/app.js'

export type Server = Awaited<ReturnType<typeof createApp>>
type Grant = { path: string; write: boolean }
type Options = {
  data: string
  web: string
  grants: Grant[]
  picker?: (write: boolean) => Promise<string | null>
}

export async function setup(t: TestContext, access: boolean[] = []) {
  const base = await mkdtemp(join(tmpdir(), 'pine-api-'))
  const machines = new Set<Server>()
  t.after(async () => {
    try {
      for (const server of machines) {
        server.api.server.closeAllConnections()
        await server.api.close()
      }
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
  const grants: Grant[] = []
  for (const [index, write] of access.entries()) {
    const path = join(base, 'repo-' + index)
    await createSample(path)
    grants.push({ path, write })
  }
  const web = join(base, 'web')
  await mkdir(web)
  await mkdir(join(web, 'assets'))
  await mkdir(join(web, 'portraits'))
  await writeFile(join(web, 'mark.svg'), '<svg></svg>')
  await writeFile(join(web, 'index.html'), '<!doctype html><title>松屿工作室</title>')
  const config = { data: join(base, 'data'), web, grants }
  const boot = async (options: Options = config) => {
    const app = await createApp({
      ...options,
      codex: false,
      start() {
        throw new Error('HTTP 集成测试不允许启动真实模型任务')
      },
    })
    machines.add(app)
    const origin = await app.api.listen({ host: '127.0.0.1', port: 0 })
    return new Client(app, origin)
  }
  return { client: await boot(), config, boot }
}

export const id = () => randomUUID()
export const scope = (w: string) => '/api/workspaces/' + w
export const lobbyPath = '/api/workspaces'
export const sessionPath = '/api/session'

export class Client {
  cookie = ''
  csrf = ''
  constructor(
    readonly app: Server,
    readonly origin: string,
  ) {}
  request(path: string, init: RequestInit = {}) {
    return fetch(this.origin + path, { signal: AbortSignal.timeout(30_000), ...init })
  }
  async json<T>(pending: Promise<Response>, status = 200): Promise<T> {
    const response = await pending
    const body = await response.text()
    assert.equal(response.status, status, body.slice(0, 600))
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/)
    return JSON.parse(body) as T
  }
  get(path: string, headers: Record<string, string> = {}) {
    return this.request(path, { headers: { cookie: this.cookie, ...headers } })
  }
  write(path: string, body: unknown, method = 'POST', headers: Record<string, string> = {}) {
    return this.request(path, {
      method,
      body: JSON.stringify(body),
      headers: {
        cookie: this.cookie,
        origin: this.origin,
        'x-pine-csrf': this.csrf,
        'content-type': 'application/json',
        ...headers,
      },
    })
  }
  async login() {
    const result = await this.write(sessionPath, { ticket: this.app.ticket })
    assert.equal(result.status, 200)
    const cookie = result.headers.get('set-cookie')!
    assert.match(cookie, /HttpOnly/i)
    assert.match(cookie, /SameSite=Strict/i)
    assert.match(cookie, /Path=\/api(?:;|$)/i)
    this.cookie = cookie.split(';')[0]
    const body = (await result.json()) as { csrf: string }
    assert.match(body.csrf, /^[\w-]{32,}$/)
    this.csrf = body.csrf
  }
  lobby() {
    return this.json<Lobby>(this.get(lobbyPath))
  }
  snapshot(w: string) {
    return this.json<Snapshot>(this.get(scope(w) + '/state'))
  }
  async create(name: string, roots: string[] = []) {
    return (await this.json<{ id: string }>(this.write(lobbyPath, { name, roots, commandId: id() }))).id
  }
  async sample(w: string) {
    const state = await this.snapshot(w)
    const rootId = state.roots.find((r) => r.sample)!.id
    const root = await this.json<{ base: string; dirty: boolean }>(this.get(scope(w) + '/roots/' + rootId))
    const task = state.tasks[0]
    return {
      task,
      path: scope(w) + '/tasks/' + task.id + '/runs',
      body: {
        commandId: id(),
        employeeId: task.employeeId,
        rootId,
        expectedBase: root.base,
        expectedVersion: task.version,
        mode: 'sample',
        sampleFix: true,
        confirmWrite: true,
      },
    }
  }
  async until(w: string, done: (state: Snapshot) => boolean) {
    const end = Date.now() + 30_000
    do {
      const state = await this.snapshot(w)
      if (done(state)) return state
      const failed = state.runs.find((r) => r.status === 'failed' || r.status === 'unknown')
      if (failed) assert.fail('工单没有走完。' + failed.result)
      await sleep(50)
    } while (Date.now() < end)
    assert.fail('等待工单状态更新超时')
  }
}

export async function denied(pending: Promise<Response>, status: number | number[]) {
  const response = await pending
  const body = await response.text()
  assert.ok(
    [status].flat().includes(response.status),
    '预期 ' + status + '，收到 ' + response.status + ' ' + body.slice(0, 160),
  )
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/)
  assert.doesNotMatch(body, /sqlite|\.ts:\d+|[\\/]Users[\\/]|[\\/]var[\\/]folders|<script|api_key=/i)
  assert.equal(typeof JSON.parse(body).message, 'string')
}
