import type { Snapshot } from '../../../../packages/shared/index.js'

export interface SceneDefect {
  id: string
  taskId: string
  caseId: string
  runId: string
  revisionId: string
  summary: string
}

// The storefront has one fixed viewport per case. The identity deliberately
// excludes attempt, employee and revision so retries update the same insect.
function defectKey(workspace: string, task: string, test: string) {
  const viewport = test === 'mobile' ? '390x844' : test === 'desktop' ? '1440x900' : 'local'
  const suite = test === 'snapshot' ? 'snapshot' : test === 'rebuild' ? 'patch' : 'storefront'
  return JSON.stringify([workspace, task, suite, test, viewport])
}

/** Rebuild from authoritative evidence, never from event arrival order. */
export function unresolvedBugs(s: Snapshot): SceneDefect[] {
  const openTasks = new Set(
    s.tasks.filter((t) => t.status !== 'cancelled' && t.status !== 'accepted').map((t) => t.id),
  )
  const revisions = new Map(s.revisions.map((v, i) => [v.id, { ...v, index: i }]))
  const runs = new Map(s.runs.map((r) => [r.id, r]))
  const outcomes = new Map<string, { order: number[]; defect: SceneDefect | null }>()
  for (const c of s.checks) {
    if (c.status !== 'failed' && c.status !== 'passed') continue
    const run = runs.get(c.runId),
      rev = revisions.get(c.revisionId)
    if (
      !run ||
      !rev ||
      !openTasks.has(rev.taskId) ||
      run.taskId !== rev.taskId ||
      run.revisionId !== rev.id ||
      run.mode !== 'verify' ||
      run.status !== 'completed'
    )
      continue
    if (run.kind !== 'verification' && !(run.kind === 'review' && rev.sourceRunId === null)) continue
    const id = defectKey(s.workspace.id, rev.taskId, c.caseId)
    const prior = outcomes.get(id)
    // Baseline evidence never supersedes a candidate. The snapshot is newest-first
    // when revisions share a timestamp. Attempts are monotonic within a revision.
    const order = [Number(rev.sourceRunId !== null), rev.createdAt, -rev.index, run.attempt]
    if (prior) {
      const delta = order.findIndex((v, i) => v !== prior.order[i])
      if (delta === -1 || order[delta] < prior.order[delta]) continue
    }
    const { caseId, runId, revisionId, summary } = c
    outcomes.set(id, {
      order,
      defect: c.status === 'failed' ? { id, caseId, runId, revisionId, summary, taskId: rev.taskId } : null,
    })
  }
  return Array.from(outcomes.values(), (item) => item.defect).filter((d): d is SceneDefect => d !== null)
}
