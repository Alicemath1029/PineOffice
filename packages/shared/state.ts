import type { Snapshot } from './index.js'

// A delta replaces whole task subtrees. Checks and artifacts are owned via
// revision IDs, including revisions which no longer exist in the new state.
export interface StatePage extends Snapshot {
  sync: {
    generation: string
    reset: boolean
    before?: number | null
    removed: string[]
    detail?: string
    managed?: string[]
    accepted: number
  }
}

export function mergeState(previous: StatePage | undefined, next: StatePage): StatePage {
  if (
    !previous ||
    next.sync.reset ||
    previous.workspace.id !== next.workspace.id ||
    previous.sync.generation !== next.sync.generation
  )
    return next
  const replace = new Set([...next.sync.removed, ...next.tasks.map((t) => t.id)])
  if (!replace.size && !next.events.length) {
    const { tasks, runs, revisions, checks, artifacts, events } = previous
    return {
      ...next,
      tasks,
      runs,
      revisions,
      checks,
      artifacts,
      events,
      sync: {
        ...next.sync,
        detail: previous.sync.detail,
        before: next.sync.before === undefined ? previous.sync.before : next.sync.before,
      },
    }
  }
  const old = new Set(previous.revisions.filter((v) => replace.has(v.taskId)).map((v) => v.id))
  const removed = new Set(next.sync.removed)
  const managed = next.sync.managed && new Set(next.sync.managed)
  const tasks = [...next.tasks, ...previous.tasks.filter((t) => !replace.has(t.id))].sort(
    (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt,
  )
  if (managed)
    for (const [index, task] of tasks.entries()) {
      if (task.goalId && task.goalManaged !== managed.has(task.id))
        tasks[index] = { ...task, goalManaged: managed.has(task.id) }
    }
  const events = [...next.events, ...previous.events]
    .slice(0, 120)
    .map((e) => (e.taskId && removed.has(e.taskId) ? { ...e, taskId: null } : e))
  const detail = previous.sync.detail
  return {
    ...next,
    tasks,
    events,
    sync: {
      ...next.sync,
      before: next.sync.before === undefined ? previous.sync.before : next.sync.before,
      detail: next.sync.detail ?? (detail && !replace.has(detail) ? detail : undefined),
    },
    runs: [...next.runs, ...previous.runs.filter((r) => !replace.has(r.taskId))].sort(
      (a, b) => b.createdAt - a.createdAt,
    ),
    revisions: [...next.revisions, ...previous.revisions.filter((v) => !replace.has(v.taskId))].sort(
      (a, b) => b.createdAt - a.createdAt,
    ),
    checks: [...next.checks, ...previous.checks.filter((c) => !old.has(c.revisionId))],
    artifacts: [...next.artifacts, ...previous.artifacts.filter((a) => !old.has(a.revisionId))],
  }
}
