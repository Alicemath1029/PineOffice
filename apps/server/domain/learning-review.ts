import { projectRequirements } from '../../../packages/shared/project.js'
import type { LearningEvaluation } from '../../../packages/shared/learning.js'
import { projectConfig } from '../checkout/project.js'
import { ensure, sha } from '../store/index.js'
import { requireRunning } from './emergency.js'
import type { Vault } from './evidence.js'
import { getIsolation } from './isolation.js'
import type { Offices } from './offices.js'
import { evaluatorVersion } from './quality.js'

export function eligible(o: Offices, w: string, id: string) {
  const root = o.root(w, id, true)
  const project = projectConfig(o.store, w, id)
  ensure(
    root.sample ||
      (project.enabled &&
        project.pages.length &&
        !project.build &&
        !project.test &&
        !project.renderScripts),
    '仅支持商品页演练和已开启双端检查的无脚本静态项目。',
  )
  return { root, project }
}

export function learningScope(o: Offices, w: string, id: string) {
  const s = o.store
  ensure(
    o.backend.versions && s.version >= 14 && s.office(w).status === 'active',
    '需要活跃的 LayerFS 办公室。',
  )
  const { root, project } = eligible(o, w, id)
  return {
    policy: 'mobile-first/1',
    evaluatorVersion,
    workspace: w,
    rootId: id,
    identity: root.identity,
    sample: !!root.sample,
    project,
    isolation: getIsolation(s, w),
    emergency: requireRunning(s),
    checks: root.sample ? ['desktop', 'mobile'] : ['snapshot', ...projectRequirements(project)],
  }
}
type Scope = ReturnType<typeof learningScope>
export type Comparison = 'improved' | 'neutral' | 'regressed'
type Receipt = { suiteId: string; taskId: string; digest: string; rework: number }
type Observation = { outcome: Comparison; rework: number }

// Reverse only each viewport pair. Project page order and the preliminary
// integrity check are fixed. A pass or a failure on both devices is a tie.
export function compareFailures(checks: string[], failures: string[]): Comparison {
  const first = checks.find((name) => failures.includes(name))
  if (!first || first === 'snapshot') return 'neutral'
  if (first.endsWith('mobile')) return 'improved'
  return failures.includes(first.replace(/desktop$/, 'mobile')) ? 'neutral' : 'regressed'
}

export function offlineReview(rows: Observation[]): LearningEvaluation {
  const split = Math.floor(rows.length / 2)
  const training = rows.slice(0, split),
    holdout = rows.slice(split)
  const wins = (items: Observation[]) => items.filter((r) => r.outcome === 'improved').length
  const losses = (items: Observation[]) => items.filter((r) => r.outcome === 'regressed').length
  const improved = wins(holdout),
    regressed = losses(holdout)
  const reason =
    rows.length < 2
      ? '至少需要两个独立工单的完整验证报告。'
      : wins(training) <= losses(training)
        ? '较早工单未显示手机端优先有优势。'
        : regressed
          ? '留出工单中有失败发现得更晚，保留默认顺序。'
          : !improved
            ? '留出工单未观察到更早发现失败。'
            : ''
  return {
    training: training.length,
    holdout: holdout.length,
    reworks: rows.filter((r) => r.rework).length,
    improved,
    regressed,
    passed: !reason,
    reason: reason || '留出工单中首次发现失败的检查位置提前，未观察到推迟。',
  }
}

export function observe(vault: Vault, scope: Scope, task: string, suite: string, used: boolean) {
  const s = vault.s
  const { rootId, workspace: w, checks } = scope
  const record = s.need<{ digest: string }>(
    `SELECT q.digest FROM quality_receipts q
    JOIN revisions v ON v.id=q.revision_id JOIN runs r ON r.id=v.source_run_id
    WHERE q.suite_id=? AND r.task_id=? AND r.workspace_id=? AND r.root_id=?`,
    suite,
    task,
    w,
    rootId,
  )
  const failures = vault.historicalFailures(w, task, suite).map((item) => item.caseId)
  const order = s
    .all<{ caseId: string }>('SELECT case_id FROM checks WHERE run_id=? ORDER BY rowid', suite)
    .map((c) => c.caseId)
  const expected = used
    ? checks.map((name) =>
        name.replace(/(desktop|mobile)$/, (d) => (d === 'desktop' ? 'mobile' : 'desktop')),
      )
    : checks
  ensure(JSON.stringify(order) === JSON.stringify(expected), '实际检查顺序或范围不符。')
  return { receipt: record.digest, outcome: compareFailures(checks, failures) }
}

export function review(vault: Vault, scope: Scope) {
  // Chronological by receipt insertion, one first-pass observation per task.
  // Exclude policy interventions and rechecks, even if this discards a more
  // favorable result. After regression require fresh baseline observations.
  // No task text, model output or paths enter the proposal.
  const rows = vault.s
    .all<Receipt>(
      `
    SELECT q.suite_id,r.task_id,q.digest, EXISTS(
      SELECT 1 FROM run_inputs u JOIN runs rw ON rw.id=u.run_id
      WHERE u.revision_id=v.id AND u.purpose='rework' AND rw.task_id=r.task_id
    ) rework
    FROM quality_receipts q JOIN revisions v ON v.id=q.revision_id
    JOIN runs r ON r.id=v.source_run_id JOIN quality_policies p ON p.run_id=r.id
    WHERE r.workspace_id=? AND r.root_id=?
      AND q.rowid>coalesce((SELECT max(history.rowid) FROM learning_uses h
        JOIN learning_proposals past ON past.id=h.proposal_id
        JOIN quality_receipts history ON history.suite_id=h.run_id
        WHERE past.root_id=? AND h.outcome='regressed'),0)
      AND json_extract(p.policy_json,'$.evaluatorVersion')=?
      AND json_extract(p.policy_json,'$.project')=? AND json_extract(p.policy_json,'$.isolation')=?
      AND json_extract(p.policy_json,'$.required')=?
      AND NOT EXISTS (SELECT 1 FROM task_board b WHERE b.task_id=r.task_id AND b.deleted_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM learning_uses u WHERE u.task_id=r.task_id)
      AND NOT EXISTS (SELECT 1 FROM runs prior WHERE prior.task_id=r.task_id
        AND prior.kind='implementation' AND prior.attempt<r.attempt)
      AND NOT EXISTS (SELECT 1 FROM quality_receipts older WHERE older.revision_id=v.id AND older.rowid<q.rowid)
    ORDER BY q.rowid DESC LIMIT 12`,
      scope.workspace,
      scope.rootId,
      scope.rootId,
      evaluatorVersion,
      JSON.stringify(scope.project),
      JSON.stringify(scope.isolation),
      JSON.stringify(scope.checks),
    )
    .reverse()
  const evidence = rows.map((row) => ({
    ...row,
    outcome: observe(vault, scope, row.taskId, row.suiteId, false).outcome,
  }))
  return { scope, evidence, evaluation: offlineReview(evidence) }
}
export type LearningPlan = ReturnType<typeof review>
export const planDigest = (id: string, json: string) => sha(JSON.stringify([id, json]))
