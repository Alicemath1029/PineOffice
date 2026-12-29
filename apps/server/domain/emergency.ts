import type { EmergencyState, EmergencyCommand } from '../../../packages/shared/emergency.js'
import { ensure, redact, type DbRun, type Store } from '../store/index.js'
import type { Scheduler } from './scheduler.js'

const stopText = '工作室已紧急停止，请先核对运行并由本机所有者解除。'
const cancelled = '全局紧急停止，原任务不再自动派发。'
function current(s: Store) {
  if (s.version < 13) return { stopped: false, version: 0, at: null, reason: '' }
  const row = s.need<{ stopped: number; version: number; at: number | null; reason: string }>(
    'SELECT stopped,version,nullif(changed_at,0) at,reason FROM emergency_state WHERE singleton=1',
  )
  return { ...row, stopped: !!row.stopped }
}
export function isStopped(s: Store) {
  return current(s).stopped
}

// Long preflight steps must recheck the same generation before authorizing
// a side effect. A stop immediately followed by reset still invalidates them.
export function requireRunning(s: Store, generation?: number) {
  const state = current(s)
  ensure(!state.stopped, stopText)
  ensure(generation === undefined || generation === state.version, '紧急停止状态已变更，请重新确认。')
  return state.version
}

// A failed run is not proof that its external write failed. Check the
// persistent lease both at admission and immediately before each new write.
export function requireSettledWorkspace(s: Store, rootId: string) {
  if (s.version < 11) return
  ensure(
    !s.one(
      `SELECT 1 FROM workspace_leases l JOIN version_projects p ON p.project=l.project
       JOIN workspace_roots r ON r.identity=p.identity WHERE r.id=? AND l.state='retained'`,
      rootId,
    ),
    '有保留的工作区，请先在版本中心人工核对。',
  )
}

const controllers = new WeakMap<Store, AbortController>()
export function emergencySignal(s: Store) {
  requireRunning(s)
  let c = controllers.get(s)
  if (!c) {
    c = new AbortController()
    controllers.set(s, c)
  }
  return c.signal
}

export function emergencyState(queue: Scheduler): EmergencyState {
  const s = queue.s
  const state = current(s)
  if (s.version < 13) return { ...state, pending: 0, unknown: 0, gitUnconfirmed: 0 }
  const { pending, unknown, gitUnconfirmed } = s.need<
    Pick<EmergencyState, 'pending' | 'unknown' | 'gitUnconfirmed'>
  >(`
    SELECT
      (SELECT count(*) FROM runs WHERE status IN ('queued','starting','running','waiting_approval','cancelling') OR followup IS NOT NULL)
      + (SELECT count(*) FROM approvals WHERE status='pending')
      + (SELECT count(*) FROM project_preview WHERE status='running')
      + (SELECT count(*) FROM version_releases WHERE state='pending') pending,
      (SELECT count(*) FROM runs WHERE status='unknown')
      + (SELECT count(*) FROM workspace_leases l JOIN runs r ON r.id=l.run_id
        WHERE l.state='retained' AND r.status<>'unknown')
      + (SELECT count(*) FROM version_releases l WHERE state='unknown' AND NOT EXISTS
        (SELECT 1 FROM release_decisions d WHERE d.revision_id=l.revision_id))
      + (SELECT count(*) FROM branch_cleanups WHERE state='unknown') unknown,
      (SELECT count(*) FROM git_operations WHERE state='unconfirmed') git_unconfirmed`)
  return {
    ...state,
    pending: Math.max(pending, Number(queue.offices.busy), queue.inFlightCount),
    unknown,
    gitUnconfirmed,
  }
}

function revoke(s: Store, now: number) {
  const waiting = s.all<DbRun>(`SELECT * FROM runs WHERE status='queued' OR followup IS NOT NULL`)
  s.run(
    `UPDATE tasks SET version=version+1,updated_at=?,
     status=CASE WHEN current_revision_id IS NULL THEN 'cancelled' ELSE 'changes_requested' END
     WHERE status='active' AND id IN
       (SELECT task_id FROM runs WHERE status='queued' OR followup IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.task_id=tasks.id AND
       r.status IN ('starting','running','waiting_approval','cancelling','unknown'))`,
    now,
  )
  s.run('UPDATE runs SET followup=NULL WHERE followup IS NOT NULL')
  s.run("UPDATE runs SET status='interrupted',ended_at=?,result=? WHERE status='queued'", now, cancelled)
  s.run("UPDATE schedules SET state='cancelled',version=version+1,reason=? WHERE state='active'", cancelled)
  s.run("UPDATE approvals SET status='expired',resolved_at=? WHERE status='pending'", now)
  s.run("UPDATE runs SET status='cancelling' WHERE status IN ('starting','running','waiting_approval')")
  for (const r of waiting)
    s.event(
      r.workspaceId,
      r.followup ? 'run.handoff_cancelled' : 'run.interrupted',
      cancelled,
      r.taskId,
      r.id,
    )
  for (const r of s.all<DbRun>("SELECT * FROM runs WHERE status='cancelling'"))
    s.event(r.workspaceId, 'run.stopping', '全局紧急停止，等待执行器确认。', r.taskId, r.id)
}

export function changeEmergency(
  queue: Scheduler,
  w: string,
  stop: boolean,
  command: EmergencyCommand,
  suspend: () => void = () => queue.goals.suspend(),
) {
  const s = queue.s
  const result = s.command(w, stop ? 'emergency.stop' : 'emergency.reset', command, () => {
    s.office(w)
    const state = emergencyState(queue)
    ensure(
      state.version === command.expectedVersion && state.stopped !== stop,
      '紧急停止状态已变更，请刷新。',
    )
    if (!stop) {
      ensure(!state.pending, '正在等待运行、预览或版本操作结束。')
      ensure(!state.unknown, '请先核对未知运行、保留工作区、发布和分支清理。')
      // Legacy Git operations have no automatic reconciliation. Require
      // explicit owner acknowledgement without altering their original status.
      ensure((command.gitUnconfirmed ?? 0) === state.gitUnconfirmed, '请先人工核对未确认的 Git 操作。')
    }
    const now = Date.now()
    const version = state.version + 1
    s.run(
      `INSERT INTO emergency_actions(version,command_id,workspace_id,stopped,reason,changed_at,actor,git_unconfirmed)
      VALUES(?,?,?,?,?,?,'local-owner',?)`,
      version,
      command.commandId,
      w,
      Number(stop),
      redact(command.reason).slice(0, 300),
      now,
      state.gitUnconfirmed,
    )
    if (stop) {
      revoke(s, now)
      queue.learning.suspend('全局紧急停止，已撤销策略授权。', true)
      suspend()
    }
    for (const office of s.all<{ id: string }>('SELECT id FROM workspaces'))
      s.event(
        office.id,
        stop ? 'emergency.stopped' : 'emergency.reset',
        stop
          ? '所有者紧急停止整个工作室，已撤销排队任务、后续计划和待审批操作。'
          : '所有者已解除紧急停止。已停止的工作需重新授权。',
      )
    return { version }
  })
  // Do not notify providers until the barrier and all revocations commit.
  // Unknown outcomes are reconciled by the owner. Reset never resends work.
  if (stop && !result.replay) {
    const controller = controllers.get(s)
    controllers.delete(s)
    controller?.abort()
    queue.control.emergencyStop()
  }
  return emergencyState(queue)
}
