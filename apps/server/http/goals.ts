import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import {
  createGoal,
  previewContinuation,
  continueGoal,
  approveGoal,
  changeGoal,
  replanGoal,
  completeGoal,
} from '../../../packages/shared/goals.js'
import type { Goals } from '../domain/goals.js'

export function registerGoals(api: FastifyInstance, goals: Goals) {
  const base = '/api/workspaces/:workspaceId/goals'
  const scope = z.object({ workspaceId: identifier }),
    item = scope.extend({ id: z.uuid() })
  api.get(base, async (q) => goals.list(scope.parse(q.params).workspaceId))
  api.post(base, async (q) => goals.save(scope.parse(q.params).workspaceId, createGoal.parse(q.body)))
  api.post(base + '/:id/replan', async (q) => {
    const { workspaceId, id } = item.parse(q.params)
    return goals.save(workspaceId, replanGoal.parse(q.body), id)
  })
  api.post(base + '/:id/continue/preview', async (q) => {
    const { workspaceId, id } = item.parse(q.params)
    return goals.preview(workspaceId, id, previewContinuation.parse(q.body))
  })
  api.post(base + '/:id/continue', async (q) => {
    const { workspaceId, id } = item.parse(q.params)
    return goals.continue(workspaceId, id, continueGoal.parse(q.body))
  })
  api.post(base + '/:id/approve', async (q) => {
    const { workspaceId, id } = item.parse(q.params)
    return goals.approve(workspaceId, id, approveGoal.parse(q.body))
  })
  api.post(base + '/:id/cancel', async (q) => {
    const { workspaceId, id } = item.parse(q.params)
    return goals.cancel(workspaceId, id, changeGoal.parse(q.body))
  })
  api.post(base + '/:id/complete', async (q) => {
    const { workspaceId, id } = item.parse(q.params)
    return goals.complete(workspaceId, id, completeGoal.parse(q.body))
  })
}
