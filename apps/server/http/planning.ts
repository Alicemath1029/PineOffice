import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import { planningQuery, planningStart } from '../../../packages/shared/planning.js'
import { Planning } from '../domain/planning.js'
import type { Scheduler } from '../domain/scheduler.js'

export function registerPlanning(api: FastifyInstance, queue: Scheduler, remote: boolean) {
  const planning = new Planning(queue, remote)
  const scope = z.object({ workspaceId: identifier })
  const base = '/api/workspaces/:workspaceId/planning'
  api.post(base + '/preview', async (q) =>
    planning.previewWithRepository(scope.parse(q.params).workspaceId, planningQuery.parse(q.body)),
  )
  api.post(base + '/start', async (q, res) => {
    const result = await planning.start(scope.parse(q.params).workspaceId, planningStart.parse(q.body))
    res.code(202)
    return result
  })
}
