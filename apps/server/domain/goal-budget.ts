import type { GoalPlan, GoalGeneration } from '../../../packages/shared/goals.js'
import { ensure, type Store, type DbRun } from '../store/index.js'

// Both budget gates count the same owner receipts. Keep the provider row
// untouched, including the pricing in force when that call began.
export const usageReceipts = `WITH receipts AS MATERIALIZED (
  SELECT workspace_id, json_extract(result_json,'$.runId') run_id, result_json receipt
  FROM commands WHERE name='usage.reconcile'
)`

export function goalUsage(s: Store, id: string, generation: number) {
  return s.need<GoalGeneration['usage']>(
    `${usageReceipts}
    SELECT count(*) attempts,count(m.began_at) calls,
      coalesce(sum(coalesce(json_extract(c.receipt,'$.input')+json_extract(c.receipt,'$.output'),m.input+m.output)),0) tokens,
      coalesce(sum(coalesce(json_extract(c.receipt,'$.costUsd'),m.cost_usd)),0) dollars,
      count(*) FILTER(WHERE r.mode IN ('read','write') AND
        ((r.status='completed' AND m.began_at IS NULL) OR
        (m.began_at IS NOT NULL AND c.receipt IS NULL AND r.status IN ('completed','unknown','failed','interrupted') AND
        (m.reported=0 OR m.input+m.output=0 OR (m.cost_usd IS NULL AND
          (json_extract(p.plan_json,'$.limits.dollars')>0 OR json_extract(p.scope_json,'$.budget.dollars')>0)))))) unknown
    FROM goal_attempts a JOIN runs r ON r.id=a.run_id
    JOIN goal_plans p ON p.goal_id=a.goal_id AND p.generation=a.generation
    LEFT JOIN model_runs m ON m.run_id=a.run_id
    LEFT JOIN receipts c ON c.run_id=m.run_id AND c.workspace_id=m.workspace_id
    WHERE a.goal_id=? AND a.generation=?`,
    id,
    generation,
  )
}
export function budgetIssue(plan: GoalPlan, usage: GoalGeneration['usage']) {
  if (usage.unknown) return '模型用量或费用未确认，已停止自动派单。'
  if (usage.tokens >= plan.limits.tokens) return '目标 Token 预算已耗尽。'
  if (plan.limits.dollars && usage.dollars >= plan.limits.dollars) return '目标费用预算已耗尽。'
  return ''
}
export function goalBinding(s: Store, id: string) {
  if (s.version < 13) return
  return s.one<{
    goalId: string
    generation: number
    nodeKey: string
    planJson: string
    scopeJson: string
    binding: string
    inputsJson: string
    expiresAt: number
    active: number
  }>(
    `SELECT a.goal_id,a.generation,a.node_key,a.run_id binding,a.inputs_json,p.plan_json,p.scope_json,p.expires_at,
      (g.generation=a.generation AND g.status='running' AND n.run_id=a.run_id AND n.status='running') active
     FROM goal_jobs j JOIN goal_attempts a ON a.run_id=j.attempt_id
     JOIN goals g ON g.id=a.goal_id JOIN goal_plans p ON p.goal_id=g.id AND p.generation=a.generation
     JOIN goal_nodes n ON n.goal_id=g.id AND n.generation=a.generation AND n.node_key=a.node_key
     WHERE j.run_id=?`,
    id,
  )
}
// Snapshots, deltas and write guards must agree, even for a checkpoint
// whose task_id belongs to a completed or blocked generation.
export const managedTasksSql = `
  SELECT g.workspace_id,n.task_id id FROM goals g JOIN goal_nodes n ON n.goal_id=g.id AND n.generation=g.generation
    WHERE g.status='running' AND n.task_id IS NOT NULL
  UNION ALL
  SELECT g.workspace_id,json_extract(r.value,'$.taskId') id FROM goals g
    JOIN goal_plans p ON p.goal_id=g.id AND p.generation=g.generation
    JOIN json_each(p.plan_json,'$.continuation') c JOIN json_each(CASE WHEN c.type='array' THEN c.value ELSE '[]' END) r
    WHERE g.status='running' AND c.key IN ('retained','seeds')`
export function managed(s: Store, id: string) {
  return s.version >= 13 && !!s.one(`SELECT 1 FROM (${managedTasksSql}) WHERE id=?`, id)
}
export function checkGoalCall(s: Store, r: DbRun) {
  const row = goalBinding(s, r.id)
  if (!row) return
  ensure(row.active && row.expiresAt > Date.now(), '目标授权已终止或超时。')
  const problem = budgetIssue(JSON.parse(row.planJson), goalUsage(s, row.goalId, row.generation))
  ensure(!problem, problem)
  const budget = s.one<{ settings: string }>(
    'SELECT settings FROM project_budget WHERE workspace_id=?',
    r.workspaceId,
  )
  ensure(
    JSON.parse(row.scopeJson).budgetVersion === (budget ? JSON.parse(budget.settings).version : 0),
    '项目预算已变更，请重新授权。',
  )
}
export function goalUsageExceeded(s: Store, r: DbRun) {
  const row = goalBinding(s, r.id)
  if (!row) return false
  return (
    !row.active ||
    row.expiresAt <= Date.now() ||
    !!budgetIssue(JSON.parse(row.planJson), goalUsage(s, row.goalId, row.generation))
  )
}
