import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile, readFile, rm } from 'node:fs/promises'
import { createApp } from '../../apps/server/http/app.js'
import { blankPage, defaultProject } from '../../packages/shared/project.js'
import { Client, setup, id, scope, denied } from './client.js'

test('普通仓库独立基线、补丁重建、多页手机和桌面检查、截图完整性与验收', async (t) => {
  const { client, config } = await setup(t, [true])
  await client.app.api.close()
  let count = 0
  const file = join(config.grants[0].path, 'index.html')
  const before = await readFile(file, 'utf8')
  const app = await createApp({
    ...config,
    codex: true,
    start(o) {
      count++
      o.onIdentity(id(), id())
      return {
        result: writeFile(
          join(o.cwd, 'index.html'),
          '<!doctype html><meta charset=utf-8><h1>校验通过</h1>',
        ).then(() => ({ status: 'completed' as const, text: '更新页面标题' })),
        async steer() {},
        async interrupt() {},
        dispose() {},
      }
    },
  })
  t.after(() => app.api.close())
  const c = new Client(app, await app.api.listen({ host: '127.0.0.1', port: 0 }))
  await c.login()
  const rootId = (await c.lobby()).available[0].id
  const w = await c.create('预览集成', [rootId]),
    prefix = scope(w)
  const worker = (await c.snapshot(w)).employees[0]
  const task = await c.json<{ id: string }>(
    c.write(prefix + '/tasks', { commandId: id(), title: '更新标题', employeeId: worker.id }),
    201,
  )
  const path = prefix + '/roots/' + rootId
  const page = { ...blankPage(), selector: 'h1', text: '校验通过' }
  const spec = { ...defaultProject(), enabled: true, pages: [page, { ...page, route: '/index.html' }] }
  await c.json(c.write(path + '/preview', { commandId: id(), config: spec, confirmContainer: false }))
  const inspect = await c.json<{ base: string; project: typeof spec }>(c.get(path))
  assert.equal(inspect.project.version, 1)
  const run = prefix + '/tasks/' + task.id + '/runs'
  const body = {
    commandId: id(),
    rootId,
    mode: 'write',
    expectedBase: inspect.base,
    employeeId: worker.id,
    expectedVersion: 0,
    confirmWrite: true,
    confirmModel: true,
  }
  await denied(c.write(run, body), 409)
  assert.equal(count, 0)
  await c.json(c.write(run, { ...body, projectVersion: 1 }), 202)
  const result = await c.until(w, (s) => s.tasks[0]?.status === 'in_review')
  assert.equal(count, 1)
  assert.equal(await readFile(file, 'utf8'), before)
  const { currentRevisionId: revisionId, requirements, version } = result.tasks[0]
  assert.deepEqual(requirements, ['rebuild', 'desktop', 'mobile', 'page2.desktop', 'page2.mobile'])
  assert.equal(result.checks.filter((x) => x.revisionId !== revisionId && x.status === 'failed').length, 4)
  assert.equal(
    result.checks.filter((x) => x.revisionId === revisionId && x.status === 'passed').length,
    5,
    JSON.stringify(result.checks),
  )
  const shot = result.artifacts.find(
    (a) => a.revisionId === revisionId && a.kind === 'screenshot.page2.mobile',
  )!
  const proof = app.queue.vault.get(w, shot.id)
  const decision = prefix + '/tasks/' + task.id + '/decision'
  const accept = { commandId: id(), decision: 'accept', expectedVersion: version, revisionId }
  await rm(proof.file)
  await denied(c.write(decision, accept), 409)
  await writeFile(proof.file, proof.bytes)
  await c.json(c.write(decision, accept))
  assert.equal((await c.snapshot(w)).tasks[0].status, 'accepted')
})
