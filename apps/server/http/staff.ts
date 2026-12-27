import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import { identifier } from '../../../packages/shared/index.js'
import { hireStaff, changeStaff, retireStaff, changeDuties } from '../../../packages/shared/staff.js'
import type { Offices } from '../domain/offices.js'
import { StaffDirectory } from '../domain/staff.js'

const base = '/api/workspaces/:workspaceId/staff'
const params = z.strictObject({ workspaceId: identifier, id: identifier.optional() })
export function registerStaff(api: FastifyInstance, offices: Offices) {
  const staff = new StaffDirectory(offices)
  api.get(base, (q) => staff.data(params.parse(q.params).workspaceId))
  function write<T extends { commandId: string }>(
    path: string,
    schema: z.ZodType<T>,
    op: (w: string, id: string, body: T) => { id: string },
  ) {
    api.post(base + path, (q, res) => {
      const { workspaceId: w, id = '' } = params.parse(q.params)
      const body = schema.parse(q.body)
      const result = offices.store.command(w, '/staff' + path + '/' + id, body, () => op(w, id, body))
      if (path === '/hire') res.code(201)
      return result.data
    })
  }
  write('/hire', hireStaff, (w, _, body) => staff.hire(w, body))
  write('/duties', changeDuties, (w, _, body) => staff.duties(w, body))
  write('/:id/update', changeStaff, (w, id, body) => staff.update(w, id, body))
  write('/:id/retire', retireStaff, (w, id, body) => staff.retire(w, id, body))
}
