import type {
  Goal,
  GoalNode,
  GoalStatus,
  GoalPlan,
  GoalGeneration,
} from '../../../packages/shared/goals.js'
import { type Store, type DbRun, ensure, redact } from '../store/index.js'
import { goalUsage } from './goal-budget.js'
import { type GoalScope, isDelivery, planDigest } from './goal-plan.js'

export type GoalRow = Pick<
  Goal,
  'id' | 'generation' | 'version' | 'status' | 'reason' | 'createdAt' | 'updatedAt'
> & { workspaceId: string }
type PlanRow = {
  generation: number
  planJson: string
  scopeJson: string
  digest: string
  approvedAt: number | null
  expiresAt: number | null
}
export type ActiveGoal = GoalRow & GoalGeneration & { scope: GoalScope }

export class GoalStore {
  constructor(
    readonly s: Store,
    private readonly onHandoffCancelled: (job: DbRun) => void,
  ) {}
  row(w: string, id: string) {
    return this.s.need<GoalRow>('SELECT * FROM goals WHERE workspace_id=? AND id=?', w, id)
  }
  generation(id: string, generation: number) {
    const row = this.s.need<PlanRow>(
      'SELECT * FROM goal_plans WHERE goal_id=? AND generation=?',
      id,
      generation,
    )
    const { digest, approvedAt, expiresAt } = row
    const plan: GoalPlan = JSON.parse(row.planJson),
      scope: GoalScope = JSON.parse(row.scopeJson)
    ensure(digest === planDigest(id, generation, plan, scope), '计划或授权摘要不一致。')
    const steps = this.s.all<GoalNode>(
      `SELECT node_key AS key,status,attempts,reason,task_id,run_id,revision_id,output_digest
      FROM goal_nodes WHERE goal_id=? AND generation=?`,
      id,
      generation,
    )
    const nodes = plan.nodes.map((step) => {
      const current = steps.find((n) => n.key === step.key)
      ensure(current, '目标步骤不完整。')
      const ref = plan.continuation?.retained.find((r) => r.key === step.key)
      if (ref) {
        ensure(
          current.status === 'passed' &&
            !current.taskId &&
            current.attempts === 0 &&
            current.runId === ref.runId &&
            current.outputDigest === ref.digest &&
            current.revisionId === ref.revisionId,
          '复用记录不一致。',
        )
        current.taskId = ref.taskId
      }
      return { ...step, ...current, delivery: isDelivery(plan, step) }
    })
    return {
      generation,
      plan,
      scope,
      base: scope.base,
      checks: scope.checks,
      ...(scope.project.engineering ? { engineering: scope.project.engineering } : {}),
      digest,
      approvedAt,
      expiresAt,
      nodes,
      usage: goalUsage(this.s, id, generation),
    }
  }
  current(w: string, id: string): ActiveGoal {
    const row = this.row(w, id)
    return { ...row, ...this.generation(id, row.generation) }
  }
  private metrics(row: GoalRow, data: GoalGeneration) {
    const active = data.generation === row.generation && row.status === 'running'
    const { at } = this.s.need<{ at: number }>(
      'SELECT max(at) at FROM goal_events WHERE goal_id=? AND generation=?',
      row.id,
      data.generation,
    )
    const { approvals } = this.s.need<{ approvals: number }>(
      `SELECT count(*) approvals FROM approvals p JOIN goal_jobs j ON j.run_id=p.run_id JOIN goal_attempts a ON a.run_id=j.attempt_id WHERE a.goal_id=? AND a.generation=?`,
      row.id,
      data.generation,
    )
    const attempted = data.nodes.filter((n) => n.attempts > 0)
    const writes = attempted.filter((n) => n.mode !== 'read')
    const retried = (n: GoalNode) =>
      n.attempts -
      1 +
      Number(
        data.plan.continuation?.kind === 'repair' &&
          data.plan.continuation.seeds.some((seed) => seed.key === n.key),
      )
    const passed = writes.filter((n) => n.status === 'passed')
    return {
      // Every successful engineering plan has a separate reviewer. Group by
      // writers so even a completed solo implementation stays in that cohort.
      members: new Set(writes.map((n) => n.employeeId)).size,
      approvals,
      elapsedMs: data.approvedAt ? Math.max(0, (active ? Date.now() : at) - data.approvedAt) : 0,
      firstPass: passed.filter((n) => !retried(n)).length,
      writes: writes.length,
      reworks: writes.reduce((total, n) => total + retried(n), 0),
      recovered: passed.filter(retried).length,
    }
  }
  list(w: string): Goal[] {
    this.s.office(w)
    return this.s
      .all<GoalRow>('SELECT * FROM goals WHERE workspace_id=? ORDER BY updated_at DESC,rowid DESC', w)
      .map(({ workspaceId, ...row }) => {
        const view = (n: number) => {
          const { scope, ...data } = this.generation(row.id, n)
          return { ...data, metrics: this.metrics({ workspaceId, ...row }, data) }
        }
        return {
          ...row,
          ...view(row.generation),
          history: Array.from({ length: row.generation - 1 }, (_, i) => view(row.generation - i - 1)),
          events: this.s.all<Goal['events'][number]>(
            'SELECT at,generation,message FROM goal_events WHERE goal_id=? ORDER BY seq DESC LIMIT 100',
            row.id,
          ),
        }
      })
  }
  log(
    g: Pick<GoalRow, 'id' | 'generation' | 'workspaceId'>,
    message: string,
    status?: GoalStatus,
    task?: string,
    run?: string,
  ) {
    const text = redact(message).slice(0, 480)
    const now = Date.now()
    this.s.run(
      'INSERT INTO goal_events(goal_id,generation,at,message) VALUES(?,?,?,?)',
      g.id,
      g.generation,
      now,
      text,
    )
    const change = this.s.run(
      `UPDATE goals SET version=version+1,updated_at=?,status=coalesce(?,status),
      reason=CASE WHEN ? IS NULL THEN reason ELSE ? END WHERE id=? AND generation=?`,
      now,
      status ?? null,
      status ?? null,
      status === 'blocked' || status === 'cancelled' ? text : '',
      g.id,
      g.generation,
    )
    ensure(change.changes === 1, '目标计划已被替换。')
    this.s.event(g.workspaceId, 'goal.' + (status ?? 'step'), text, task, run)
  }
  // Revoke only jobs of this generation. Provider interrupts are delivered
  // after commit via goal.stopping. A crash before notification leaves an
  // unknown outcome, which recovery must never retry.
  halt(g: GoalRow, message: string, status: 'blocked' | 'cancelled', failedKey?: string) {
    const s = this.s,
      now = Date.now()
    const jobs = s.all<{ id: string; taskId: string; status: string }>(
      `SELECT r.id,r.task_id,r.status FROM runs r
      JOIN goal_jobs j ON j.run_id=r.id JOIN goal_attempts a ON j.attempt_id=a.run_id
      WHERE a.goal_id=? AND a.generation=? AND
      (r.status IN ('starting','running','waiting_approval','queued') OR r.followup IS NOT NULL)`,
      g.id,
      g.generation,
    )
    for (const job of jobs) {
      s.run('UPDATE runs SET followup=NULL WHERE id=?', job.id)
      if (job.status === 'queued' || job.status === 'completed') {
        // No scheduler completion will arrive for a cancelled queued report
        // or for a verifier whose deferred handoff was just dropped.
        this.onHandoffCancelled(s.job(g.workspaceId, job.id))
        if (job.status === 'queued')
          s.run(
            "UPDATE runs SET status='interrupted',ended_at=?,result=? WHERE id=?",
            now,
            '所属目标已停止。',
            job.id,
          )
        s.run(
          `UPDATE tasks SET version=version+1,updated_at=?,status=CASE WHEN current_revision_id IS NULL THEN 'cancelled' ELSE 'changes_requested' END
          WHERE id=? AND status='active' AND NOT EXISTS(SELECT 1 FROM runs WHERE task_id=? AND status IN
          ('starting','running','waiting_approval','cancelling','unknown'))`,
          now,
          job.taskId,
          job.taskId,
        )
        s.event(
          g.workspaceId,
          job.status === 'queued' ? 'run.interrupted' : 'run.handoff_cancelled',
          '所属目标已停止。',
          job.taskId,
          job.id,
        )
      } else {
        s.run(
          "UPDATE approvals SET status='expired',resolved_at=? WHERE run_id=? AND status='pending'",
          now,
          job.id,
        )
        s.run("UPDATE runs SET status='cancelling' WHERE id=?", job.id)
        s.event(g.workspaceId, 'goal.stopping', '原计划已停止，等待执行器确认。', job.taskId, job.id)
      }
    }
    s.run(
      `UPDATE goal_nodes SET status=CASE WHEN ? IS NULL OR node_key=? THEN ? ELSE 'cancelled' END,
      reason=? WHERE goal_id=? AND generation=? AND status IN ('waiting','ready','running')`,
      failedKey ?? null,
      failedKey ?? null,
      status,
      redact(message).slice(0, 480),
      g.id,
      g.generation,
    )
    this.log(g, message, status)
  }
  suspend(reason = '工作室已紧急停止。核对后须重新规划并授权。') {
    for (const row of this.s.all<GoalRow>("SELECT * FROM goals WHERE status='running'"))
      this.halt(row, reason, 'blocked')
  }
}
