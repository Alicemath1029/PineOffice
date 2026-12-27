import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import { maintenanceAction } from '../../../packages/shared/maintenance.js'
import type { Offices } from '../domain/offices.js'
import type { Scheduler } from '../domain/scheduler.js'
import { Problem, ensure } from '../store/index.js'
import { Maintenance } from '../store/maintenance.js'

export function registerMaintenance(api: FastifyInstance, offices: Offices, _queue: Scheduler) {
  const path = '/api/workspaces/:workspaceId/maintenance'
  const service = new Maintenance(offices)
  const operation = async <T>(request: FastifyRequest, fn: (w: string) => Promise<T>) => {
    ensure(request.raw.socket.remoteAddress === '127.0.0.1', '仅限本机拥有者操作数据。', 403)
    const { workspaceId } = z.strictObject({ workspaceId: identifier }).parse(request.params)
    request.raw.socket.setTimeout(240000)
    try {
      return await fn(workspaceId)
    } catch (error) {
      if (error instanceof Problem) throw error
      throw new Problem('无法完成数据维护，请核对本机快照、目录权限和可用磁盘空间。')
    }
  }
  api.get(path, (request) => operation(request, (w) => service.state(w)))
  api.post(path, (request) => {
    const input = maintenanceAction.parse(request.body)
    return operation(request, (w) => service.run(w, input))
  })
}
