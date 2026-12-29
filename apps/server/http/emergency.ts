import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import { stopEmergency, resetEmergency } from '../../../packages/shared/emergency.js'
import { emergencyState, changeEmergency } from '../domain/emergency.js'
import type { Scheduler } from '../domain/scheduler.js'

export function registerEmergency(api: FastifyInstance, queue: Scheduler, suspend?: () => void) {
  const path = '/api/workspaces/:workspaceId/emergency'
  const scope = z.object({ workspaceId: identifier })
  api.get(path, async (request) => {
    queue.s.office(scope.parse(request.params).workspaceId)
    return emergencyState(queue)
  })
  if (queue.s.version < 13) return
  api.post(path + '/stop', async (request) =>
    changeEmergency(
      queue,
      scope.parse(request.params).workspaceId,
      true,
      stopEmergency.parse(request.body),
      suspend,
    ),
  )
  api.post(path + '/reset', async (request) =>
    changeEmergency(
      queue,
      scope.parse(request.params).workspaceId,
      false,
      resetEmergency.parse(request.body),
    ),
  )
}
