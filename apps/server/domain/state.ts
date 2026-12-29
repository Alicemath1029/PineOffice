import { z } from 'zod'
import { identifier, type OfficeEvent } from '../../../packages/shared/index.js'
import type { StatePage } from '../../../packages/shared/state.js'
import { activeSql, eventSql } from '../store/index.js'
import type { Offices } from './offices.js'

const query = z.strictObject({
  view: z.literal('recent'),
  generation: z.uuid().optional(),
  after: z.coerce.number().int().nonnegative().optional(),
  before: z.coerce.number().int().positive().optional(),
  detail: identifier.optional(),
  watch: identifier.optional(),
})
const pageSize = 40

export function statePage(o: Offices, w: string, input: unknown): StatePage {
  const q = query.parse(input)
  const s = o.store
  s.office(w)
  // seq is global, so adjacent workspace events need not be consecutive.
  // Never use a rowid or reuse cached rows across process/restore boundaries.
  const recent = s.all<OfficeEvent>(eventSql + ' WHERE workspace_id=? ORDER BY seq DESC LIMIT 121', w)
  const cursor = recent[0]?.seq ?? 0
  const reset =
    q.generation !== o.generation ||
    q.after === undefined ||
    (q.after !== cursor && !recent.some((e) => e.seq === q.after))
  const events = reset ? recent.slice(0, 120) : recent.filter((e) => e.seq > q.after!)
  const ids = new Set<string>()
  const removed: string[] = []
  for (const e of events) {
    if (e.taskId && !reset) ids.add(e.taskId)
    if (e.type === 'task.deleted' && e.taskId) removed.push(e.taskId)
  }
  let before: number | null | undefined
  if (reset || q.before !== undefined) {
    const page = s.all<{ id: string; position: number }>(
      `SELECT id,rowid position FROM tasks WHERE workspace_id=? AND rowid<?
        AND status IN ('accepted','cancelled','answered')` +
        s.visibleTasks +
        ' ORDER BY rowid DESC LIMIT ?',
      w,
      reset ? Number.MAX_SAFE_INTEGER : q.before!,
      pageSize + 1,
    )
    for (const t of page.slice(0, pageSize)) ids.add(t.id)
    before = page.length > pageSize ? page[pageSize - 1].position : null
  }
  if (reset) {
    for (const t of s.all<{ id: string }>(
      `SELECT id FROM tasks WHERE workspace_id=? AND status NOT IN ('accepted','cancelled','answered')` +
        s.visibleTasks +
        ` UNION SELECT task_id FROM runs WHERE workspace_id=? AND status IN ` +
        activeSql,
      w,
      w,
    ))
      ids.add(t.id)
  }
  const detail = q.detail ?? q.watch
  if (detail && (q.detail || reset)) ids.add(detail)
  // Event links to old records are still navigable without preloading them.
  const visible = new Set(
    s
      .all<{ id: string }>(
        'SELECT id FROM tasks WHERE workspace_id=? AND id IN (SELECT value FROM json_each(?))' +
          s.visibleTasks,
        w,
        JSON.stringify(events.map((e) => e.taskId)),
      )
      .map((t) => t.id),
  )
  for (const e of events) if (e.taskId && !visible.has(e.taskId)) e.taskId = null
  const page = o.snapshot(w, { ids: JSON.stringify([...ids]), detail, events, cursor })
  const managed =
    s.version >= 13 && events.some((e) => e.type.startsWith('goal.'))
      ? s
          .all<{ id: string }>(
            `SELECT n.task_id id FROM goal_nodes n JOIN goals g ON n.goal_id=g.id AND n.generation=g.generation
      WHERE g.workspace_id=? AND g.status='running' AND n.task_id IS NOT NULL`,
            w,
          )
          .map((t) => t.id)
      : undefined
  const { accepted } = s.need<{ accepted: number }>(
    "SELECT count(*) accepted FROM tasks WHERE workspace_id=? AND status='accepted'" + s.visibleTasks,
    w,
  )
  return {
    ...page,
    sync: {
      reset,
      generation: o.generation,
      removed,
      before,
      managed,
      accepted,
      detail: detail && page.tasks.some((t) => t.id === detail) ? detail : undefined,
    },
  }
}
