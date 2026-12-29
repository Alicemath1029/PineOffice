import { checkGoalCall, goalUsageExceeded, managed, usageReceipts } from './goal-budget.js'
import { requireRunning } from './emergency.js'
import {
  budgetSchema,
  defaultBudget,
  type Usage,
  type Meter,
  type UsageReport,
  type UsageDecision,
  type UsageReceipt,
  type Budget,
} from '../../../packages/shared/execution.js'
import type { StaffProfile } from '../../../packages/shared/staff.js'
import type { Store, DbRun } from '../store/index.js'
import { ensure, redact } from '../store/index.js'

export function currentBudget(s: Store, w: string) {
  s.office(w)
  const row =
    s.version >= 5 &&
    s.one<{ settings: string }>('SELECT settings FROM project_budget WHERE workspace_id=?', w)
  return row ? budgetSchema.parse(JSON.parse(row.settings)) : defaultBudget()
}
export function setBudget(s: Store, w: string, value: Budget) {
  ensure(s.office(w).status !== 'archived', '项目已归档。')
  const before = currentBudget(s, w)
  ensure(value.version === before.version, '预算已被修改，请重新打开后核对。')
  ensure(
    !value.dollars || (value.inputRate > 0 && value.outputRate > 0),
    '设置费用上限前请填写输入、输出单价。',
  )
  s.run(
    'INSERT INTO project_budget VALUES (?,?) ON CONFLICT(workspace_id) DO UPDATE SET settings=excluded.settings',
    w,
    JSON.stringify({ ...value, version: value.version + 1 }),
  )
  s.event(w, 'budget.updated', '已更新用量预算与估算单价。')
  return { id: w }
}
export function reconcileCall(s: Store, w: string, body: UsageDecision) {
  return s.command<UsageReceipt>(w, 'usage.reconcile', body, () => {
    const { runId, input, output, cached, costUsd, reason } = body
    const run = s.job(w, runId)
    ensure(['completed', 'failed', 'interrupted'].includes(run.status), '请先结束运行或核对未知运行。')
    ensure(!managed(s, run.taskId), '请等待关联目标停止执行后再核对。')
    const row = s.need<
      Pick<Meter, 'input' | 'output' | 'cached' | 'reported'> & { costUsd: number | null }
    >(
      'SELECT reported,input,output,cached,cost_usd FROM model_runs WHERE workspace_id=? AND run_id=? AND began_at IS NOT NULL',
      w,
      runId,
    )
    ensure(!row.reported || row.costUsd == null, '该运行的用量和费用均已知。')
    ensure(
      (!row.reported || (row.input === input && row.output === output && row.cached === cached)) &&
        (row.costUsd == null || row.costUsd === costUsd),
      '不能改写已知的用量或费用。',
    )
    ensure(
      !s.one(`${usageReceipts} SELECT 1 FROM receipts WHERE workspace_id=? AND run_id=?`, w, runId),
      '本次调用已经核对。',
    )
    s.event(w, 'usage.reconciled', '所有者已按账单核对本次模型调用。', run.taskId, run.id)
    return {
      runId,
      input,
      output,
      cached,
      costUsd,
      reason: redact(reason).slice(0, 500),
      actor: 'local-owner',
      decidedAt: Date.now(),
    }
  }).data
}
export function usageReport(s: Store, w: string, remote = false): UsageReport {
  const budget = currentBudget(s, w)
  const rows =
    s.version < 5
      ? []
      : s
          .all<Meter & { receipt: string | null }>(
            `${usageReceipts}
             SELECT m.run_id,r.task_id,r.employee_id,m.provider,m.model,m.began_at,m.input,m.output,m.cached,
                    m.cost_usd,m.estimate,m.reported,r.status,c.receipt
             FROM model_runs m JOIN runs r ON r.id=m.run_id
             LEFT JOIN receipts c ON c.run_id=m.run_id AND c.workspace_id=m.workspace_id
             WHERE m.workspace_id=? AND m.began_at IS NOT NULL ORDER BY m.rowid DESC`,
            w,
          )
          .map(({ receipt, ...row }) => {
            const reconciliation: UsageReceipt | undefined = receipt ? JSON.parse(receipt) : undefined
            if (remote && reconciliation) reconciliation.reason = ''
            return { ...row, costUsd: row.costUsd ?? undefined, reconciliation }
          })
  const totals = { calls: rows.length, tokens: 0, dollars: 0, unknownUsage: 0, unknownCosts: 0, pending: 0 }
  for (const row of rows) {
    const charged = row.reconciliation ?? row
    totals.tokens += charged.input + charged.output
    totals.dollars += charged.costUsd ?? 0
    const pending = !['failed', 'completed', 'interrupted', 'unknown'].includes(row.status)
    if (pending) totals.pending++
    if (!row.reported && !row.reconciliation && !pending) totals.unknownUsage++
    if (charged.costUsd == null && !pending) totals.unknownCosts++
  }
  return { budget, rows, totals }
}

export function checkBudget(s: Store, w: string, includeQueued = false, calls = 1) {
  requireRunning(s)
  const { budget: b, totals: t } = usageReport(s, w)
  const queued = includeQueued
    ? s.need<{ n: number }>(
        "SELECT count(*) n FROM model_runs m JOIN runs r ON r.id=m.run_id WHERE m.workspace_id=? AND m.began_at IS NULL AND r.status IN ('queued','starting','running')",
        w,
      ).n
    : 0
  ensure(
    !b.calls || t.calls + queued + calls <= b.calls,
    calls === 1 ? '项目模型调用次数已达上限。' : '项目剩余调用次数不足，请调整分工。',
  )
  ensure(
    !b.tokens || (!t.unknownUsage && t.tokens < b.tokens),
    'Token 已达上限或有未回报用量的请求，请核对预算。',
  )
  ensure(
    !b.dollars || (!t.unknownCosts && t.dollars < b.dollars),
    '费用已达上限或有无法估算的调用，请核对预算。',
  )
  return b
}
export function bindModel(
  s: Store,
  w: string,
  id: string,
  p: StaffProfile,
  opts: { inherit?: boolean; resume?: boolean; recall?: boolean; profileVersion?: number },
) {
  ensure(!p.retiredAt && (opts.profileVersion ?? 0) === p.version, '员工配置已更改，请重新确认。')
  checkBudget(s, w, true)
  s.run(
    'INSERT INTO model_runs (run_id,workspace_id,profile_version,provider,model,inherit,recall,resume) VALUES (?,?,?,?,?,?,?,?)',
    id,
    w,
    p.version,
    p.provider,
    p.model,
    Number(!!opts.inherit),
    Number(!!opts.recall),
    Number(!!opts.resume),
  )
}
export function prepareCall(s: Store, r: DbRun, p: StaffProfile) {
  const pin = s.one<{
    provider: string
    profileVersion: number
    model: string
    inherit: number
    recall: number
    resume: number
  }>('SELECT * FROM model_runs WHERE run_id=?', r.id)
  ensure(
    pin &&
      p.retiredAt === null &&
      pin.profileVersion === p.version &&
      pin.provider === p.provider &&
      pin.model === p.model,
    '请按最新的员工资料重新确认执行。',
  )
  checkBudget(s, r.workspaceId)
  let pricing: Budget | undefined
  const start = () => {
    if (pricing) return pricing
    // Docker, CLI setup and credentials checks may fail without a model request.
    // Pin pricing and consume the reservation only when the provider is ready.
    ensure(s.job(r.workspaceId, r.id).status === 'running', '本轮已停止。')
    const b = checkBudget(s, r.workspaceId)
    checkGoalCall(s, r)
    const changed = s.run(
      'UPDATE model_runs SET began_at=?,pricing=? WHERE run_id=? AND began_at IS NULL',
      Date.now(),
      JSON.stringify(b),
      r.id,
    )
    ensure(changed.changes === 1, '已经开始过此调用，禁止重放。')
    pricing = b
    return b
  }
  return {
    start,
    record: (usage: Usage) => {
      const b = start()
      if (
        [usage.input, usage.output, usage.cached].some((n) => !Number.isSafeInteger(n) || n < 0) ||
        !Number.isSafeInteger(usage.input + usage.output) ||
        !(usage.input + usage.output) ||
        usage.cached > usage.input
      )
        return false
      const exact = usage.costUsd !== undefined && Number.isFinite(usage.costUsd) && usage.costUsd >= 0
      const cost = exact
        ? usage.costUsd!
        : b.inputRate && b.outputRate
          ? ((usage.input - usage.cached) * b.inputRate +
              usage.cached * (b.cachedRate || b.inputRate) +
              usage.output * b.outputRate) /
            1e6
          : null
      const n = usage.input + usage.output
      s.run(
        'UPDATE model_runs SET reported=1,input=?,output=?,cached=?,estimate=?,cost_usd=? WHERE run_id=? AND input+output<=?',
        usage.input,
        usage.output,
        usage.cached,
        Number(!exact && cost != null),
        cost,
        r.id,
        n,
      )
      const { budget: limits, totals } = usageReport(s, r.workspaceId)
      return !!(
        goalUsageExceeded(s, r) ||
        (limits.perRunTokens && n >= limits.perRunTokens) ||
        (limits.tokens && totals.tokens >= limits.tokens) ||
        (limits.dollars && (cost === null || totals.dollars >= limits.dollars))
      )
    },
  }
}
