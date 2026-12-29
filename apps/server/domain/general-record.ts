import type {
  GeneralPlan,
  GeneralDelivery,
  GeneralRound,
  GeneralGrowth,
} from '../../../packages/shared/general.js'
import type { DbRun, Store } from '../store/index.js'
import { ensure, sha } from '../store/index.js'

export interface Scope {
  workspaceId: string
  taskId: string | null
  expectedVersion: number | null
  round: number
  generation: number
  budget: number
  isolation: number
  people: string[]
  feedback: string
  prior: string | null
  priorFeedback?: string
}
export function planDigest(plan: Omit<GeneralPlan, 'digest'>, scope: Scope) {
  // Preserve historical v15 proofs byte-for-byte. Planning rounds additionally
  // sign the originating request, upstream decision and proposed assignments.
  const fields = [plan.input, plan.steps, plan.available, scope]
  return sha(
    JSON.stringify(plan.planning ? ['planned-v1', ...fields, plan.planning] : ['general-v1', ...fields]),
  )
}
export type StepRecord = DbRun & {
  slot: number
  round: number
  dependsJson: string
  capability: string
  inputsJson: string | null
  outputDigest: string | null
}
export function records(s: Store, w: string, id: string, round: number) {
  return s.all<StepRecord>(
    `SELECT r.*,p.slot,p.round,p.role,p.capability,p.depends_json,p.inputs_json,p.output_digest
  FROM general_steps p JOIN runs r ON p.run_id=r.id AND p.workspace_id=r.workspace_id AND p.task_id=r.task_id
  WHERE p.workspace_id=? AND p.task_id=? AND p.round=? ORDER BY p.slot`,
    w,
    id,
    round,
  )
}
export function readRound(s: Store, w: string, id: string, round: number) {
  const row = s.need<{ planJson: string; scopeJson: string; digest: string; feedback: string }>(
    'SELECT * FROM general_rounds WHERE workspace_id=? AND task_id=? AND round=?',
    w,
    id,
    round,
  )
  const plan: GeneralPlan = JSON.parse(row.planJson),
    scope: Scope = JSON.parse(row.scopeJson)
  ensure(
    scope.workspaceId === w &&
      (scope.taskId === id || (round === 1 && scope.taskId === null)) &&
      scope.feedback === row.feedback &&
      scope.round === round &&
      row.digest === plan.digest &&
      planDigest(plan, scope) === plan.digest,
    '通用任务授权记录不一致。',
  )
  const steps = records(s, w, id, round)
  ensure(
    steps.length === plan.steps.length &&
      steps.every((r, i) => {
        const p = plan.steps[i]
        return (
          r.slot === i &&
          r.employeeId === p.employeeId &&
          r.mode === 'general' &&
          r.role === p.role &&
          r.capability === p.capability &&
          r.instruction === p.instruction &&
          r.dependsJson === JSON.stringify(p.dependsOn)
        )
      }),
    '通用任务分工记录不一致。',
  )
  return { plan, scope, steps, round, feedback: row.feedback }
}
export type RoundRecord = ReturnType<typeof readRound>
export function inputProof(round: RoundRecord, slot: number): string {
  return JSON.stringify(
    round.plan.steps[slot].dependsOn.map((index) => {
      const r = round.steps[index]
      ensure(
        index < slot &&
          r?.status === 'completed' &&
          r.outputDigest &&
          r.outputDigest === outputDigest(round, index),
        '协作输入缺失或已改变。',
      )
      return { runId: r.id, digest: r.outputDigest }
    }),
  )
}
export function outputDigest(round: RoundRecord, slot: number): string {
  const r = round.steps[slot]
  ensure(r.inputsJson === inputProof(round, slot), '前置步骤与实际使用的材料不一致。')
  return sha(
    JSON.stringify([round.plan.digest, r.taskId, slot, r.id, r.employeeId, r.inputsJson, r.result]),
  )
}
export function proof(round: RoundRecord) {
  const last = round.steps.at(-1)!
  ensure(
    round.steps.every(
      (r, i) => r.status === 'completed' && r.result.trim() && r.outputDigest === outputDigest(round, i),
    ),
    '任务尚未完成或成果记录已改变。',
  )
  const digest = sha(JSON.stringify([round.plan.digest, round.steps.map((r) => [r.id, r.outputDigest])]))
  return { digest, text: last.result }
}
export function delivery(s: Store, r: RoundRecord) {
  const d = s.one<GeneralDelivery>(
    'SELECT digest,text,decision,reason FROM general_deliveries WHERE workspace_id=? AND task_id=? AND round=?',
    r.scope.workspaceId,
    r.steps[0].taskId,
    r.round,
  )
  if (d) {
    const expected = proof(r)
    ensure(d.digest === expected.digest && d.text === expected.text, '交付内容与已封存结果不符。')
  }
  return d
}
export function detail(s: Store, w: string, id: string): { rounds: GeneralRound[] } {
  s.task(w, id)
  const rows = s.all<{ round: number }>(
    'SELECT round FROM general_rounds WHERE workspace_id=? AND task_id=? ORDER BY round',
    w,
    id,
  )
  ensure(rows.length, '该工单没有通用分工记录。', 404)
  return {
    rounds: rows.map(({ round }) => {
      const r = readRound(s, w, id, round)
      return {
        round,
        plan: r.plan,
        feedback: r.feedback,
        steps: r.steps.map(({ id: runId, status, result }) => ({ runId, status, result })),
        delivery: delivery(s, r),
      }
    }),
  }
}
// Derive experience from approved evidence rather than incrementing mutable
// counters on completion. Replayed decisions and superseded drafts never count.
export function growth(s: Store, w: string): GeneralGrowth {
  s.office(w)
  return s.all(
    `SELECT r.employee_id,g.capability,count(*) AS count FROM general_steps g
   JOIN general_deliveries d USING(workspace_id,task_id,round)
   JOIN runs r ON r.id=g.run_id AND r.task_id=g.task_id AND r.workspace_id=g.workspace_id
   JOIN tasks t ON t.id=g.task_id AND t.workspace_id=g.workspace_id
   WHERE g.workspace_id=? AND d.decision='accepted' AND t.status='accepted' AND r.status='completed'
   GROUP BY r.employee_id,g.capability ORDER BY r.employee_id,g.capability`,
    w,
  )
}
