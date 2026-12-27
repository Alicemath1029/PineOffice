import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import { gitApproval, gitIntent } from '../../../packages/shared/integration.js'
import { GitIntegration } from '../checkout/integration.js'
import type { Offices } from '../domain/offices.js'
import { ensure } from '../store/index.js'

export function registerIntegration(api: FastifyInstance, offices: Offices) {
  const desk = new GitIntegration(offices)
  const path = '/api/workspaces/:workspaceId/git/:id'
  function scope(q: FastifyRequest) {
    ensure(q.raw.socket.remoteAddress === '127.0.0.1', '仅限本机拥有者操作 Git。', 403)
    q.raw.socket.setTimeout(240_000)
    return z.strictObject({ workspaceId: identifier, id: identifier }).parse(q.params)
  }
  api.get(path, async (q) => {
    const { workspaceId, id } = scope(q)
    return desk.state(workspaceId, id)
  })
  api.post(path + '/plan', async (q) => {
    const { workspaceId, id } = scope(q)
    return desk.plan(workspaceId, id, gitIntent.parse(q.body))
  })
  api.post(path + '/apply', { bodyLimit: 3 * 1024 * 1024 }, async (q) => {
    const { workspaceId, id } = scope(q)
    return desk.apply(workspaceId, id, gitApproval.parse(q.body))
  })
}
