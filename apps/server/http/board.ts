import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import { identifier } from '../../../packages/shared/index.js'
import { editItem, addChild, setPriority, confirmAction } from '../../../packages/shared/board.js'
import { TaskBoard } from '../domain/board.js'
import { searchTasks } from '../domain/task-search.js'
import type { Offices } from '../domain/offices.js'

const workspace = z.strictObject({ workspaceId: identifier })
const target = workspace.extend({ id: identifier })
const base = '/api/workspaces/:workspaceId/board'

export function registerBoard(api: FastifyInstance, offices: Offices) {
  const board = new TaskBoard(offices)
  api.get(base, (q) => {
    const w = workspace.parse(q.params).workspaceId
    const query = q.query
    const search =
      typeof query === 'object' &&
      query !== null &&
      !Array.isArray(query) &&
      (query as { view?: unknown }).view === 'search'
    return search ? searchTasks(offices.store, w, query) : board.data(w)
  })
  function route<T extends { commandId: string }>(
    op: string,
    schema: z.ZodType<T>,
    operation: (w: string, id: string, body: T) => { id: string },
  ) {
    api.post(base + '/:id/' + op, (q) => {
      const { workspaceId: w, id } = target.parse(q.params)
      const body = schema.parse(q.body)
      return offices.store.command(w, '/board/' + op + '/' + id, body, () =>
        operation.call(board, w, id, body),
      ).data
    })
  }
  route('edit', editItem, board.edit)
  route('priority', setPriority, board.priority)
  route('children', addChild, board.child)
  route('cancel', confirmAction, board.cancel)
  route('delete', confirmAction, board.remove)
}
