import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setup } from './fixture.js'
import { Client, denied, scope } from '../http/client.js'
import { uid } from '../../apps/server/store/index.js'
import type { Collaboration } from '../../packages/shared/collab.js'

function latch() {
  let resolve!: () => void
  const promise = new Promise<void>((ready) => {
    resolve = ready
  })
  return { promise, resolve }
}

test('协作审查绑定完整候选，只读调用迟到后标注旧修订，重启仍可核对', { timeout: 20000 }, async (t) => {
  const f = await setup(t)
  const { w, rootId, app, behavior } = f
  const s = app.queue.s
  behavior.barrier = async (cwd) => {
    writeFileSync(join(cwd, 'a.txt'), 'x'.repeat(12000))
    writeFileSync(join(cwd, 'z.txt'), 'first revision')
  }
  const first = await f.run(undefined, 'return')
  const task = s.task(w, first.id)
  const c = await Client.connect(app)
  await c.login()
  const path = scope(w) + '/collab'
  const ask = path + '/' + task.id + '/ask'
  const input = {
    commandId: uid(),
    kind: 'review',
    expectedVersion: task.version,
    employeeId: s.transaction(() => app.offices.hire(w, '阿瑶', '审查员', s.office(w).version)).id,
    profileVersion: 0,
    rootId,
    confirmed: true,
    content: '检查变更',
  }
  await denied(c.write(ask, { ...input, rootId: uid() }), 404)
  assert.equal(behavior.launches, 1)
  const gate = latch(),
    entered = latch()
  behavior.barrier = async (cwd) => {
    if (behavior.launches === 2) {
      entered.resolve()
      assert.equal(readFileSync(join(cwd, 'z.txt'), 'utf8'), 'first revision')
      await gate.promise
      assert.equal(readFileSync(join(cwd, 'z.txt'), 'utf8'), 'first revision')
    } else writeFileSync(join(cwd, 'z.txt'), 'second revision')
  }
  const pending = c.write(ask, input)
  try {
    await Promise.race([
      entered.promise,
      pending.then((result) => {
        throw new Error('审查未进入只读副本，HTTP ' + result.status)
      }),
    ])
    assert.ok(behavior.prompts[1].includes(first.body.revisionId))
    assert.doesNotMatch(behavior.prompts[1], /first revision/)
    const second = await f.run(task.id)
    assert.notEqual(second.body.revisionId, first.body.revisionId)
  } finally {
    gate.resolve()
  }
  const received = await c.json(pending)
  assert.deepEqual(await c.json(c.write(ask, input)), received)
  assert.equal(behavior.launches, 3)
  const get = async (client: Client) =>
    (await client.json<Collaboration>(client.get(path))).messages.filter((m) => m.kind === 'review')
  const reviews = await get(c)
  assert.equal(reviews.length, 1)
  const [review] = reviews
  assert.equal(review.stale, true)
  assert.equal(review.revisionId, first.body.revisionId)
  assert.equal(s.job(w, review.runId!).mode, 'read')
  assert.equal(s.job(w, review.runId!).result, review.content)
  assert.deepEqual(s.all('SELECT revision_id FROM run_inputs WHERE run_id=?', review.runId!), [
    { revisionId: first.body.revisionId },
  ])
  // Existing reviews with no provenance cannot be promoted to a current review.
  s.run(
    "INSERT INTO collab_messages VALUES(?,?,?,?,'review','历史意见',?)",
    uid(),
    w,
    task.id,
    input.employeeId,
    Date.now(),
  )
  behavior.barrier = undefined
  const current = s.task(w, task.id)
  await c.json(c.write(ask, { ...input, commandId: uid(), expectedVersion: current.version }))
  await f.restart()
  const next = await Client.connect(f.app)
  await next.login()
  const latest = await get(next)
  assert.deepEqual(latest[0], review)
  assert.equal(latest[1].stale, true)
  assert.equal(latest[1].revisionId, undefined)
  assert.equal(latest[2].revisionId, current.currentRevisionId)
  assert.equal(latest[2].stale, false)
})
