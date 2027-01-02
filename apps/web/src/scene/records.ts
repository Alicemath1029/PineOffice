import {
  unfinished,
  runLabel,
  type Run,
  type Snapshot,
  type Task,
  type ScreenFrame,
} from '../../../../packages/shared/index.js'
import { unresolvedBugs } from './bugs.js'
import type { ScenePerson } from './types.js'

const live = (r: Run) => unfinished.includes(r.status)
// Both the server snapshot and merged detail pages order runs newest first.
export function preferredRun(runs: Run[]): Run | undefined {
  return runs.find((r) => live(r) && r.status !== 'queued') ?? runs.find(live) ?? runs[0]
}

type Signal = Pick<ScenePerson, 'status' | 'label' | 'stopped'>
function signal(run: Run | undefined, task: Task | undefined, defect: boolean): Signal {
  if (run && live(run)) {
    switch (run.status) {
      case 'unknown':
        return { status: 'error', label: '待核对', stopped: true }
      case 'cancelling':
        return { status: 'error', label: '停止中', stopped: true }
      case 'queued':
      case 'starting':
        return { status: 'queued', label: runLabel[run.status] }
      case 'waiting_approval':
        return { status: 'waiting', label: '待审批' }
      case 'running':
        return { status: 'running', label: '工作中' }
    }
  }
  if (defect) return { status: 'error', label: '有缺陷' }
  if (task && ['active', 'changes_requested', 'in_review'].includes(task.status)) {
    if (run?.status === 'failed') return { status: 'error', label: '执行失败' }
    if (run?.status === 'interrupted') return { status: 'error', label: '已中断', stopped: true }
  }
  if (task?.status === 'in_review' && (!run || run.employeeId === task.employeeId))
    return { status: 'review', label: '待验收' }
  return { status: 'idle' }
}

// The card, display and computer all use this selection. An owned task without a
// run is meaningful: don't fill its empty screen from an unrelated history row.
export function stationRecords(s: Snapshot) {
  const tasks = new Map(s.tasks.map((t) => [t.id, t]))
  const defects = unresolvedBugs(s)
  const byId = new Map(s.runs.map((r) => [r.id, r]))
  return s.employees.map((person) => {
    const runs = s.runs.filter((r) => r.employeeId === person.id && tasks.has(r.taskId))
    const current = preferredRun(runs.filter(live))
    const issues = defects.filter((d) => byId.get(d.runId)?.employeeId === person.id)
    const own = s.tasks.filter((t) => t.employeeId === person.id)
    const task = current
      ? tasks.get(current.taskId)
      : (tasks.get(issues[0]?.taskId) ??
        own.find((t) => t.status === 'in_review') ??
        own.find((t) => t.status === 'active' || t.status === 'changes_requested') ??
        own.find((t) => t.status === 'draft') ??
        tasks.get(runs[0]?.taskId))
    const related = issues.filter((d) => d.taskId === task?.id)
    const run =
      current ??
      byId.get(related[0]?.runId) ??
      (task?.status !== 'draft' ? runs.find((r) => r.taskId === task?.id) : undefined)
    return {
      person,
      task,
      run,
      ...signal(run, task, related.length > 0),
      historical: !!run && !current,
      defects: related.map((d) => d.id),
    }
  })
}

export type ComputerTarget = { employeeId: string; taskId?: string; runId?: string }
type Stations = ReturnType<typeof stationRecords>

// Freeze the choice when opening a computer. Only the explicit "跟随当前"
// option should allow a newly dispatched task to replace a chosen record.
export function pinComputer(records: Stations, target: ComputerTarget): ComputerTarget {
  if (target.runId || target.taskId) return target
  const station = records.find((row) => row.person.id === target.employeeId)
  return { employeeId: target.employeeId, taskId: station?.task?.id, runId: station?.run?.id }
}

export function computerRecord(s: Snapshot, records: Stations, target: ComputerTarget) {
  const person = [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === target.employeeId)
  const tasks = new Map(s.tasks.map((t) => [t.id, t]))
  const runs = person ? s.runs.filter((r) => r.employeeId === person.id && tasks.has(r.taskId)) : []
  const station = records.find((row) => row.person.id === person?.id)
  const latest = station ? station.run : preferredRun(runs)
  const task = target.taskId ? tasks.get(target.taskId) : station?.task
  const scoped = target.taskId ? runs.filter((r) => r.taskId === target.taskId) : runs
  const run = target.runId
    ? scoped.find((r) => r.id === target.runId)
    : target.taskId && target.taskId !== station?.task?.id
      ? preferredRun(scoped)
      : latest
  const idleTask = !run && !target.runId && person && task?.employeeId === person.id ? task : undefined
  return { person, runs, latest, run, idleTask }
}

export interface Handoff {
  from: string
  to: string
  runId: string
  revisionId: string
}

// Only a consumed revision ties two employees together. A shared goal, task,
// planned dependency, role or report alone isn't evidence of a handoff.
export function handoffsFor(s: Snapshot, selectedTaskId?: string): Handoff[] {
  if (!selectedTaskId || !s.tasks.some((t) => t.id === selectedTaskId)) return []
  const records = stationRecords(s)
  const revisions = new Map(s.revisions.map((v) => [v.id, v]))
  const edges: Handoff[] = []
  for (const { person, run, task } of records) {
    if (!run || !task || !['running', 'waiting_approval', 'completed'].includes(run.status)) continue
    if (task.status === 'cancelled') continue
    const inputs = new Set(run.inputRevisionIds)
    if (run.mode === 'verify' && run.revisionId) {
      const input = revisions.get(run.revisionId)
      if (input?.taskId !== run.taskId || (task.currentRevisionId && input.id !== task.currentRevisionId))
        continue
      inputs.add(input.id)
    }
    for (const revisionId of inputs) {
      const v = revisions.get(revisionId)
      if (!v?.sourceRunId || (run.taskId !== selectedTaskId && v.taskId !== selectedTaskId)) continue
      const source = records.find(
        (row) => row.run?.id === v.sourceRunId && row.task?.status !== 'cancelled',
      )?.run
      if (
        !source ||
        source.status !== 'completed' ||
        source.taskId !== v.taskId ||
        source.employeeId === person.id
      )
        continue
      edges.push({ from: source.employeeId, to: person.id, runId: run.id, revisionId })
    }
  }
  return edges
}

// Use the first poll (including every reconnect) as a baseline. Only a new,
// recent step can move a hand. Never recover gestures out of a replayed frame.
export function gestureTracker() {
  type Cue = Required<Pick<ScenePerson, 'action' | 'actionAt'>>
  const seen = new Map<string, { at: number; cue?: Cue; until?: number }>()
  return (id: string, status: Run['status'], frame: ScreenFrame | undefined, now: number) => {
    if (!frame || status !== 'running') {
      seen.delete(id)
      return
    }
    const previous = seen.get(id)
    const latest = frame.steps?.at(-1)
    if (!latest || !Number.isSafeInteger(latest.at) || latest.at > now) {
      seen.set(id, { at: Math.max(previous?.at ?? 0, now) })
      return
    }
    const action: ScenePerson['action'] =
      latest.kind === 'change' || latest.kind === 'check'
        ? latest.kind
        : latest.kind === 'tool'
          ? 'read'
          : undefined
    // A 1.2 s poll can arrive mid-motion. Keep the original identity for
    // that pose without restarting its clock or extending its lifetime.
    if (
      previous?.cue &&
      previous.at === latest.at &&
      previous.cue.action === action &&
      previous.until &&
      now < previous.until
    )
      return previous.cue
    if (!action || !previous || latest.at <= previous.at || now - latest.at > 4000) {
      seen.set(id, { at: Math.max(previous?.at ?? now, latest.at) })
      return
    }
    const cue = { action, actionAt: latest.at }
    seen.set(id, { at: latest.at, cue, until: Math.min(now + 2000, latest.at + 4000) })
    return cue
  }
}
