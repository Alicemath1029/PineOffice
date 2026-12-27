import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import { configureIsolation } from '../../../packages/shared/isolation.js'
import { probeIsolation } from '../checkout/project-container.js'
import { getIsolation, setIsolation } from '../domain/isolation.js'
import type { Offices } from '../domain/offices.js'
import { ensure } from '../store/index.js'

const base = '/api/workspaces/:workspaceId/isolation'
const params = z.strictObject({ workspaceId: identifier })
export function registerIsolation(api: FastifyInstance, offices: Offices) {
  const s = offices.store
  api.get(base, (q) => getIsolation(s, params.parse(q.params).workspaceId))
  api.post(base, (q) => {
    const w = params.parse(q.params).workspaceId
    const body = configureIsolation.parse(q.body)
    return s.command(w, 'isolation', body, () => setIsolation(s, w, body.policy)).data
  })
  let checking = false
  api.post(base + '/probe', async (q) => {
    const w = params.parse(q.params).workspaceId
    z.strictObject({}).parse(q.body)
    const policy = getIsolation(s, w)
    ensure(!checking, '正在检测容器，请稍后再试。')
    ensure(!s.readOnly && s.office(w).status !== 'archived', '当前工作室无法启动容器。')
    checking = true
    try {
      return { ready: await probeIsolation(policy) }
    } finally {
      checking = false
    }
  })
}
