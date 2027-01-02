import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { setup } from './fixture.js'
import { uid } from '../../apps/server/store/index.js'
import { Planning } from '../../apps/server/domain/planning.js'
import { detail } from '../../apps/server/domain/general-record.js'
import { planningStart, planningQuery } from '../../packages/shared/planning.js'
import { suggestTeam } from '../../packages/shared/space.js'

test('按需项目组队后复用规划预览与授权，交付后离场并保留真实归属（执行器替身）', async (t) => {
  const f = await setup(t)
  const { offices: o, queue } = f.app
  const s = o.store
  const w = s.transaction(() => o.create('动态项目', [], undefined, true)).id
  const request = '请润色欢迎邮件'
  const { members } = suggestTeam(request, [])
  s.transaction(() => o.saveRequest(w, 0, request))
  s.transaction(() =>
    o.assemble(w, { commandId: uid(), expectedVersion: 1, members, planning: true, request }),
  )
  const owner = o.snapshot(w).employees[0].id
  const planning = new Planning(queue, false)
  const q = planningQuery.parse({
    brief: { request, context: '欢迎加入读书会。', size: 1, route: 'text', requirements: ['保留活动名称'] },
  })
  const preview = planning.preview(w, q)
  assert.equal(preview.text?.steps[0].employeeId, owner)
  assert.equal(f.behavior.launches, 0)
  assert.equal(o.snapshot(w).initialRequest, request)
  const cmd = planningStart.parse({ ...q, digest: preview.digest, commandId: uid(), confirm: true })
  const result = await planning.start(w, cmd)
  assert.deepEqual(await planning.start(w, cmd), result)
  assert.equal(o.snapshot(w).initialRequest, undefined)
  for (let i = 0; i < 300 && s.task(w, result.id).status !== 'in_review'; i++) await sleep(15)
  const review = o.snapshot(w)
  assert.equal(review.tasks[0].status, 'in_review')
  assert.equal(review.space?.slots[0].present, true)
  assert.equal(f.behavior.launches, 1)
  const round = detail(s, w, result.id).rounds[0]
  queue.general.decide(w, result.id, {
    commandId: uid(),
    expectedVersion: review.tasks[0].version,
    digest: round.delivery!.digest,
    decision: 'accept',
    confirmed: [0],
    reason: '',
  })
  const done = o.snapshot(w)
  assert.equal(done.tasks.length, 1)
  assert.equal(done.tasks[0].status, 'accepted')
  assert.equal(done.tasks[0].employeeId, owner)
  assert.equal(done.space?.slots[0].present, false)
  assert.ok(done.space?.slots[0].heldUntil)
  assert.equal(done.employees.length, 1)
  assert.equal(done.alumni?.length, 0)
})
