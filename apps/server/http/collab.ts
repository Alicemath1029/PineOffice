import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import {
  comment,
  delegate,
  createPlan,
  askMember,
  approvePart,
  pickWinner,
  type Reason,
} from '../../../packages/shared/collab.js'
import type { Offices } from '../domain/offices.js'
import type { Scheduler } from '../domain/scheduler.js'
import { CollaborationService } from '../domain/collab.js'
export type { Reason }
const workspace = z.strictObject({ workspaceId: identifier })
const target = workspace.extend({ id: identifier })
const base = '/api/workspaces/:workspaceId/collab'
export function registerCollab(api: FastifyInstance, offices: Offices, queue: Scheduler, reason?: Reason) {
  const service = new CollaborationService(offices, queue, reason)
  api.get(base, (q) => service.data(workspace.parse(q.params).workspaceId))
  function post<T extends { commandId: string }>(
    op: string,
    schema: z.ZodType<T>,
    action: (w: string, id: string, body: T) => { id: string } | Promise<{ id: string }>,
  ) {
    api.post(base + '/:id/' + op, (q) => {
      if (op === 'ask') q.raw.socket.setTimeout(31 * 60_000)
      const { workspaceId: w, id } = target.parse(q.params)
      return action(w, id, schema.parse(q.body))
    })
  }
  function write<T extends { commandId: string }>(
    op: string,
    schema: z.ZodType<T>,
    action: (w: string, id: string, body: T) => { id: string },
  ) {
    post(
      op,
      schema,
      (w, id, body) =>
        offices.store.command(w, 'collab/' + op + '/' + id, body, () => action(w, id, body)).data,
    )
  }
  write('comment', comment, (w, id, b) => service.comment(w, id, b.content))
  write('delegate', delegate, (w, id, b) => service.delegate(w, id, b))
  write('choose', pickWinner, (w, id, b) => service.choose(w, id, b))
  post('plan', createPlan, (w, id, b) => service.plan(w, id, b))
  post('ask', askMember, (w, id, b) => service.ask(w, id, b))
  post('approve', approvePart, (w, id, b) => service.approve(w, id, b))
  const stop = service.watch()
  api.addHook('onClose', async () => stop())
}
