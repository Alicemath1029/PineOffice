import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import { reviewIntegration } from '../../../packages/shared/integrations.js'
import type { Integration } from '../domain/integration.js'

export function registerIntegrations(api: FastifyInstance, integration: Integration) {
  const path = '/api/workspaces/:workspaceId/integrations'
  const scope = z.object({ workspaceId: identifier })
  api.get(path, async (q) => integration.history(scope.parse(q.params).workspaceId))
  api.post(path + '/preview', async (q) => {
    const { rootId, inputRevisionIds, rebase } = reviewIntegration.parse(q.body)
    return integration.preview(scope.parse(q.params).workspaceId, rootId, inputRevisionIds, rebase)
  })
}
