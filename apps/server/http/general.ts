import { z } from 'zod'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { identifier } from '../../../packages/shared/index.js'
import { decideGeneral, previewGeneral, startGeneral } from '../../../packages/shared/general.js'
import type { Scheduler } from '../domain/scheduler.js'
import { detail, growth, readRound, delivery } from '../domain/general-record.js'
import { ensure } from '../store/index.js'

const scope = z.object({ workspaceId: identifier })
const task = scope.extend({ id: identifier })
const download = task.extend({ digest: z.string().regex(/^[a-f0-9]{64}$/) })
const base = '/api/workspaces/:workspaceId/general'
export function registerGeneral(api: FastifyInstance, queue: Scheduler) {
  const { s, general } = queue
  const office = (q: FastifyRequest) => scope.parse(q.params).workspaceId
  api.post(base + '/preview', async (q) => general.preview(office(q), previewGeneral.parse(q.body)))
  api.post(base + '/start', async (q, res) => {
    const reply = general.start(office(q), startGeneral.parse(q.body))
    queue.kick()
    res.code(202)
    return reply
  })
  api.get(base + '/growth', async (q) => growth(s, office(q)))
  api.get(base + '/:id', async (q) => {
    const { workspaceId, id } = task.parse(q.params)
    return detail(s, workspaceId, id)
  })
  api.get(base + '/:id/:digest/download', async (q, res) => {
    const { workspaceId: w, id, digest } = download.parse(q.params)
    s.task(w, id)
    const { round } = s.need<{ round: number }>(
      'SELECT round FROM general_deliveries WHERE workspace_id=? AND task_id=? AND digest=?',
      w,
      id,
      digest,
    )
    const d = delivery(s, readRound(s, w, id, round))
    ensure(d && d.digest === digest, '交付物不匹配。')
    res.header('Content-Disposition', 'attachment; filename="pine-' + digest.slice(0, 12) + '.txt"')
    res.header('Content-Security-Policy', "default-src 'none'; sandbox")
    return res.type('text/plain; charset=utf-8').send(d.text)
  })
  api.post(base + '/:id/decide', async (q) => {
    const { workspaceId, id } = task.parse(q.params)
    return general.decide(workspaceId, id, decideGeneral.parse(q.body))
  })
}
