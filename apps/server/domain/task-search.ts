import { z } from 'zod'
import { identifier } from '../../../packages/shared/index.js'
import type { TaskStatus } from '../../../packages/shared/index.js'
import type { Store } from '../store/index.js'

const pageSize = 20
const taskStatus = z.enum([
  'draft',
  'active',
  'changes_requested',
  'in_review',
  'accepted',
  'cancelled',
  'answered',
])
const milliseconds = z
  .string()
  .regex(/^-?\d+$/)
  .refine((value) => Number.isSafeInteger(Number(value)))
const positiveInteger = milliseconds.refine((value) => Number(value) > 0)
const searchQuery = z
  .strictObject({
    view: z.literal('search'),
    q: z.string().trim().max(200).optional(),
    employeeId: identifier.optional(),
    status: taskStatus.optional(),
    from: milliseconds.optional(),
    to: milliseconds.optional(),
    before: positiveInteger.optional(),
  })
  .refine(
    (value) => value.from === undefined || value.to === undefined || Number(value.from) <= Number(value.to),
    { path: ['from'], message: '开始时间不能晚于结束时间' },
  )

type SearchRow = {
  rowid: number
  id: string
  title: string
  details: string
  employeeId: string
  status: TaskStatus
  updatedAt: number
}

export function searchTasks(s: Store, w: string, query: unknown) {
  const input = searchQuery.parse(query)
  const office = s.office(w)
  const clauses = ['tasks.workspace_id=?']
  const args: Array<string | number> = [office.id]

  if (input.q) {
    clauses.push(
      '(instr(lower(trim(tasks.title)), lower(?)) > 0 OR ' +
        'instr(lower(trim(tasks.details)), lower(?)) > 0)',
    )
    args.push(input.q, input.q)
  }
  if (input.employeeId !== undefined) {
    clauses.push('tasks.employee_id=?')
    args.push(input.employeeId)
  }
  if (input.status !== undefined) {
    clauses.push('tasks.status=?')
    args.push(input.status)
  }
  if (input.from !== undefined) {
    clauses.push('tasks.updated_at>=?')
    args.push(Number(input.from))
  }
  if (input.to !== undefined) {
    clauses.push('tasks.updated_at<?')
    args.push(Number(input.to))
  }
  if (input.before !== undefined) {
    clauses.push('tasks.rowid<?')
    args.push(Number(input.before))
  }

  const sql =
    'SELECT tasks.rowid AS rowid, tasks.id, tasks.title, tasks.details, tasks.employee_id, ' +
    'tasks.status, tasks.updated_at FROM tasks WHERE ' +
    clauses.join(' AND ') +
    s.visibleTasks +
    ' ORDER BY tasks.rowid DESC LIMIT ?'
  args.push(pageSize + 1)
  const rows = s.all<SearchRow>(sql, ...args)
  const page = rows.slice(0, pageSize)

  return {
    items: page.map((row) => ({
      id: row.id,
      title: row.title,
      details: row.details,
      employeeId: row.employeeId,
      status: row.status,
      updatedAt: row.updatedAt,
    })),
    before: rows.length > pageSize ? Number(page[page.length - 1].rowid) : null,
  }
}
