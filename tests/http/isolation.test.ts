import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { Client, setup, id, scope, denied } from './client.js'
import { createApp } from '../../apps/server/http/app.js'
import { defaultIsolation, type IsolationPolicy } from '../../packages/shared/isolation.js'
import { projectNodeImage } from '../../packages/shared/project.js'
import { defaultBudget, type UsageReport } from '../../packages/shared/execution.js'

const strict: IsolationPolicy = {
  ...defaultIsolation(),
  ai: 'container',
  requireContainer: true,
  memoryMB: 512,
  workMB: 128,
  cpus: 1,
  timeoutSec: 45,
}
test('隔离策略按项目持久化、幂等，拒绝越界上限、静默降级、过期版本与忙时修改', async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const other = await c.create('不启用强制隔离的项目')
  const path = scope(w) + '/isolation'
  const get = (p: string) => c.json<IsolationPolicy>(c.get(p))
  assert.deepEqual(await get(path), defaultIsolation())
  const body = { commandId: id(), policy: strict }
  for (const patch of [
    { cpus: 0 },
    { memoryMB: 1 },
    { cpus: 1.5 },
    { timeoutSec: 3600 },
    { workMB: 500 },
    { ai: 'local' },
    { network: true },
    { mount: 'tmp' },
  ]) {
    await denied(c.write(path, { ...body, policy: { ...strict, ...patch } }), 400)
  }
  await c.json(c.write(path, body))
  await c.json(c.write(path, body))
  assert.deepEqual(await get(path), { ...strict, version: 1 })
  assert.deepEqual(await get(scope(other) + '/isolation'), defaultIsolation())
  await denied(c.write(path, { ...body, commandId: id() }), 409)
  await denied(c.write(scope(other) + '/isolation', body), 409)
  await c.app.api.close()
  const next = await boot()
  await next.login()
  assert.deepEqual(await next.json(next.get(path)), { ...strict, version: 1 })
  const s = next.app.offices.store
  const state = await next.snapshot(w)
  const task = state.tasks[0]
  const run = id()
  s.run(
    "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,read_root_id,attempt,status) VALUES(?,?,?,?,'review','read',?,1,'unknown')",
    run,
    w,
    task.id,
    task.employeeId,
    state.roots[0].id,
  )
  const disable = { commandId: id(), policy: { ...defaultIsolation(), version: 1 } }
  await denied(next.write(path, disable), 409)
  s.run("UPDATE runs SET status='interrupted' WHERE id=?", run)
  const pending = id()
  s.run(
    "INSERT INTO project_preview(id,workspace_id,root_id,base,config,status,created_at) VALUES(?,?,?,'base','{}','running',?)",
    pending,
    w,
    state.roots[0].id,
    Date.now(),
  )
  await denied(next.write(path, disable), 409)
  s.run("UPDATE project_preview SET status='completed' WHERE id=?", pending)
  await next.json(next.write(path, disable))
  assert.deepEqual(await next.json(next.get(path)), { ...defaultIsolation(), version: 2 })
})

test('准备阶段停止不占调用额度，已提交但用量无效会阻止继续消耗预算', async (t) => {
  const { client, config } = await setup(t)
  await client.app.api.close()
  let requests = 0
  const app = await createApp({
    ...config,
    codex: true,
    start(o) {
      const thread = id()
      o.onIdentity(thread)
      const preflight = requests++ === 0
      if (!preflight) {
        o.onDispatch?.()
        o.onIdentity(thread, id())
        o.onUsage?.({ input: 0, output: 0, cached: 0 })
      }
      return {
        result: Promise.resolve({
          status: preflight ? ('interrupted' as const) : ('completed' as const),
          text: '结束',
        }),
        async interrupt() {},
        async steer() {},
        dispose() {},
      }
    },
  })
  try {
    const c = new Client(app, await app.api.listen({ host: '127.0.0.1', port: 0 }))
    await c.login()
    const w = (await c.lobby()).workspaces[0].id
    const usage = () => c.json<UsageReport>(c.get(scope(w) + '/usage'))
    await c.json(
      c.write(scope(w) + '/budget', { commandId: id(), budget: { ...defaultBudget(), tokens: 10000 } }),
    )
    const send = async () => {
      const { path, body } = await c.sample(w)
      return c.write(path, { ...body, mode: 'read', confirmModel: true, confirmWrite: false })
    }
    await c.json(send(), 202)
    await c.until(w, (s) => s.tasks[0].status === 'cancelled')
    assert.equal((await usage()).totals.calls, 0)
    await c.json(send(), 202)
    await c.until(w, (s) => s.tasks[0].status === 'answered')
    const report = await usage()
    assert.equal(report.totals.calls, 1)
    assert.equal(report.totals.unknownUsage, 1)
    assert.equal(report.totals.unknownCosts, 1)
    await denied(send(), 409)
    assert.equal(requests, 2)
  } finally {
    await app.api.close()
  }
})

test(
  '模型容器任务从 HTTP 派发到验收，仓库在容器中试写并等待人工审批，原仓库不变',
  { timeout: 60000 },
  async (t) => {
    if (
      spawnSync('docker', ['image', 'inspect', projectNodeImage], { stdio: 'ignore', timeout: 5000 })
        .status !== 0
    )
      return t.skip('本机没有固定 Node 镜像')
    const { client, config } = await setup(t, [true])
    await client.app.api.close()
    const original = join(config.grants[0].path, 'style.css')
    const before = await readFile(original, 'utf8')
    let calls = 0
    const app = await createApp({
      ...config,
      codex: true,
      start(o) {
        calls++
        assert.deepEqual(o.tools, ['read'])
        assert.equal(o.write, false)
        assert.deepEqual(readdirSync(o.cwd), [])
        assert.match(o.prompt, /style\.css/)
        o.onIdentity(id(), id())
        o.onProposal!(
          JSON.stringify({
            summary: '试写界面',
            files: [{ path: 'style.css', content: 'h1 { color: olive; }\n'.repeat(600) }],
          }),
        )
        return {
          result: Promise.resolve({
            status: 'completed' as const,
            text: '已收到待核验的隔离方案。',
          }),
          async interrupt() {},
          async steer() {},
          dispose() {},
        }
      },
    })
    try {
      const c = new Client(app, await app.api.listen({ host: '127.0.0.1', port: 0 }))
      await c.login()
      const rootId = (await c.lobby()).available[0].id
      const w = await c.create('容器项目', [rootId])
      const path = scope(w)
      await c.json(c.write(path + '/isolation', { commandId: id(), policy: strict }))
      assert.deepEqual(await c.json(c.write(path + '/isolation/probe', {})), { ready: true })
      const employeeId = (await c.snapshot(w)).employees[0].id
      const task = await c.json<{ id: string }>(
        c.write(path + '/tasks', { title: '调整标题', commandId: id(), employeeId }),
        201,
      )
      const { base } = await c.json<{ base: string }>(c.get(path + '/roots/' + rootId))
      await c.json(
        c.write(path + '/tasks/' + task.id + '/runs', {
          commandId: id(),
          expectedVersion: 0,
          mode: 'write',
          rootId,
          employeeId,
          expectedBase: base,
          confirmModel: true,
          confirmWrite: true,
        }),
        202,
      )
      const waiting = await c.until(w, (state) => state.approvals.length === 1)
      const request = waiting.approvals[0]
      assert.equal(request.kind, 'file')
      assert.match(request.summary, /容器已试写/)
      assert.match(request.summary, /style\.css/)
      await c.json(
        c.write(path + '/approvals/' + request.id + '/decision', {
          commandId: id(),
          runId: request.runId,
          decision: 'approve',
        }),
      )
      const result = await c.until(w, (state) => state.tasks[0].status === 'in_review')
      assert.equal(calls, 1)
      const run = result.runs.find((r) => r.mode === 'write')!
      assert.equal(run.result, '试写界面')
      assert.equal(c.app.offices.store.job(w, run.id).providerThreadId, null)
      assert.equal(await readFile(original, 'utf8'), before)
      assert.ok(result.artifacts.some((a) => a.kind === 'patch'))
    } finally {
      await app.api.close()
    }
  },
)
