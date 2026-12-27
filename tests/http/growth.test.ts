import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { createApp } from '../../apps/server/http/app.js'
import { growthSql } from '../../apps/server/store/growth-schema.js'
import { digest } from '../../apps/server/domain/growth.js'
import type { Growth } from '../../packages/shared/growth.js'
import { Client, setup, scope, id, denied } from './client.js'

const book = (c: Client, w: string, search = '') => c.json<Growth>(c.get(scope(w) + '/growth' + search))

async function acceptPractice(c: Client, w: string) {
  const { path, body } = await c.sample(w)
  await c.json(c.write(path, body), 202)
  const {
    tasks: [task],
  } = await c.until(w, (s) => s.tasks[0].status === 'in_review')
  const form = {
    commandId: id(),
    expectedVersion: task.version,
    revisionId: task.currentRevisionId,
    decision: 'accept',
  }
  const endpoint = scope(w) + '/tasks/' + task.id + '/decision'
  await c.json(c.write(endpoint, form))
  await c.json(c.write(endpoint, form))
  return task
}

test('年鉴 · 练习仅入展厅，历史回填与重复验收不重复计入，证据按办公室隔离', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const other = await c.create('新办公室')
  const first = await book(c, w)
  assert.equal(first.accepted, 0)
  assert.equal(first.plan[0].status, 'draft')
  const task = await acceptPractice(c, w)
  const state = await book(c, w)
  assert.equal(state.accepted, 0)
  assert.equal(state.samples, 1)
  assert.equal(state.total, 1)
  assert.ok(state.members.every((p) => p.count === 0))
  assert.equal(state.plan.length, 0)
  assert.equal(state.exhibits[0].id, task.id)
  assert.equal(state.exhibits[0].screenshots.length, 2)
  assert.ok(state.exhibits[0].patch && state.exhibits[0].report)
  assert.equal((await book(c, w, '?kind=project')).total, 0)
  assert.equal((await book(c, w, '?kind=sample&q=' + encodeURIComponent(task.title))).total, 1)
  assert.equal((await book(c, other)).total, 0)
  await denied(c.get(scope(w) + '/growth?kind=bad'), 400)
  await denied(c.get(scope(w) + '/growth?offset=-1'), 400)
  const store = c.app.offices.store
  const date = new Date(state.exhibits[0].acceptedAt)
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 8)
  assert.deepEqual(
    digest(store, w, next).yesterday.map((r) => r.id),
    [task.id],
  )
  // Rebuild only the new projection inside the temporary test database, as on a v7 upgrade.
  store.transaction(() => {
    store.db.exec(
      'DROP TRIGGER record_acceptance;DROP VIEW accepted_sources;DROP TABLE growth_awards;DROP INDEX accepted_events;' +
        growthSql,
    )
    store.event(w, 'task.accepted', '重复验收事件', task.id)
  })
  assert.deepEqual((await book(c, w)).exhibits, state.exhibits)
})

test('年鉴 · 由真实补丁与报告确定参与者，审批前不授予贡献', async (t) => {
  const { client, config } = await setup(t, [true])
  await client.app.api.close()
  const app = await createApp({
    ...config,
    codex: true,
    start(o) {
      o.onIdentity(id(), id())
      return {
        result: writeFile(join(o.cwd, 'README.md'), 'Reviewed project').then(() => ({
          status: 'completed' as const,
          text: '更新 README',
        })),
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
  const w = await c.create('图书项目', [rootId])
  const owner = (await c.snapshot(w)).employees[0]
  const prefix = scope(w)
  const task = await c.json<{ id: string }>(
    c.write(prefix + '/tasks', { commandId: id(), title: '更新使用文档', employeeId: owner.id }),
    201,
  )
  const { base } = await c.json<{ base: string }>(c.get(prefix + '/roots/' + rootId))
  const path = prefix + '/tasks/' + task.id
  await c.json(
    c.write(path + '/runs', {
      commandId: id(),
      mode: 'write',
      employeeId: owner.id,
      expectedVersion: 0,
      rootId,
      expectedBase: base,
      confirmWrite: true,
      confirmModel: true,
    }),
    202,
  )
  const {
    tasks: [ready],
  } = await c.until(w, (s) => s.tasks[0].status === 'in_review')
  const before = await book(c, w)
  assert.equal(before.todo[0].id, task.id)
  assert.equal(before.total, 0)
  await c.json(
    c.write(path + '/decision', {
      commandId: id(),
      expectedVersion: ready.version,
      decision: 'accept',
      revisionId: ready.currentRevisionId,
    }),
  )
  const accepted = await book(c, w)
  assert.equal(accepted.accepted, 1)
  assert.equal(accepted.samples, 0)
  assert.equal(accepted.exhibits[0].files, 1)
  assert.equal(accepted.exhibits[0].passed, 1)
  assert.equal(accepted.exhibits[0].owner, owner.name)
  assert.deepEqual(accepted.members.flatMap((p) => p.honors).sort(), ['delivery', 'maker', 'quality'])
  assert.ok(accepted.members.every((p) => p.count === 1 && p.rank === 1))
  assert.equal((await book(c, w, '?q=absent')).total, 0)
})
