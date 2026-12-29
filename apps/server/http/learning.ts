import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import { proposeLearning, decideLearning, trialLearning } from '../../../packages/shared/learning.js'
import type { LearningEngine } from '../domain/learning.js'

export function registerLearning(api: FastifyInstance, engine: LearningEngine) {
  const base = '/api/workspaces/:workspaceId/learning'
  const scope = z.object({ workspaceId: identifier })
  const item = scope.extend({ id: z.uuid() })
  api.get(base, async (q) => engine.list(scope.parse(q.params).workspaceId))
  api.post(base + '/propose', async (q) =>
    engine.propose(scope.parse(q.params).workspaceId, proposeLearning.parse(q.body)),
  )
  for (const action of ['trial', 'adopt', 'reject', 'rollback'] as const)
    api.post(base + '/:id/' + action, async (q) => {
      const { workspaceId, id } = item.parse(q.params)
      const body = (action === 'trial' ? trialLearning : decideLearning).parse(q.body)
      return engine.decide(workspaceId, id, action, body)
    })
}
