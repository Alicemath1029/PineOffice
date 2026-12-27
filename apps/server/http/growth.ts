import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import type { Offices } from '../domain/offices.js'
import { growth } from '../domain/growth.js'

const params = z.object({ workspaceId: identifier })
const query = z.strictObject({
  offset: z.coerce.number().int().min(0).max(10000000).default(0),
  kind: z.enum(['all', 'project', 'sample']).default('all'),
  q: z.string().trim().max(100).default(''),
})

export function registerGrowth(api: FastifyInstance, offices: Offices) {
  api.get('/api/workspaces/:workspaceId/growth', async (req) => {
    const { workspaceId } = params.parse(req.params)
    return growth(offices.store, workspaceId, query.parse(req.query))
  })
}
