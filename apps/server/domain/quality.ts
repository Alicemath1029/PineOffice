import { projectNodeImage } from '../../../packages/shared/project.js'
import { projectConfig } from '../checkout/project.js'
import { ensure, sha, type Store, type DbRun, type DbRevision } from '../store/index.js'
import { checkpoint } from '../workspace/backend.js'
import { getIsolation } from './isolation.js'

// Bump when the trusted checks or their interpretation change. The persisted
// policy still permits reading historical evidence after settings change.
export const evaluatorVersion = 'pine-checks/1'
function policy(s: Store, r: DbRun) {
  const project = projectConfig(s, r.workspaceId, r.rootId!)
  const pinned = s.one<{ configJson: string }>('SELECT config_json FROM run_project WHERE run_id=?', r.id)
  ensure(
    (project.enabled ? JSON.stringify(project) : undefined) === pinned?.configJson,
    '项目验证配置已变更，请重新确认。',
  )
  return JSON.stringify({
    evaluatorVersion: project.engineering?.web
      ? 'pine-engineering-web/1'
      : project.engineering
        ? 'pine-engineering/1'
        : evaluatorVersion,
    projectNodeImage,
    project,
    isolation: getIsolation(s, r.workspaceId),
    workspace: r.workspaceId,
    root: r.rootId,
    base: r.base,
    task: r.taskId,
    required: s.task(r.workspaceId, r.taskId).acceptanceJson,
    inputs: s.all(
      `SELECT i.revision_id,i.purpose,c.commit_id,c.project,c.branch,v.tree_hash
      FROM run_inputs i JOIN revision_checkpoints c USING(revision_id) JOIN revisions v ON v.id=c.revision_id
      WHERE i.run_id=? ORDER BY i.rowid`,
      r.id,
    ),
    integration: s.one('SELECT inputs_json,approval_json FROM integration_requests WHERE run_id=?', r.id),
  })
}
export function freezePolicy(s: Store, r: DbRun) {
  s.run('INSERT INTO quality_policies VALUES(?,?)', r.id, policy(s, r))
}
export function checkPolicy(s: Store, r: DbRun, fresh = true) {
  if (s.version < 12) return
  if (s.one('SELECT 1 FROM legacy_implementations WHERE run_id=?', r.id)) {
    // Historical evidence can be read or reconciled. Never reconstruct an
    // approval using today's settings for work that started before the upgrade.
    ensure(!fresh, '升级前的运行缺少当前验收凭证，请在新工单中选择原检查点重新验证。')
    return
  }
  const row = s.one<{ policyJson: string }>('SELECT policy_json FROM quality_policies WHERE run_id=?', r.id)
  ensure(row && (!fresh || row.policyJson === policy(s, r)), '验收策略或输入已改变，请按当前策略重新验证。')
  return row.policyJson
}
function evidence(s: Store, rev: DbRevision, suite: string, policyJson: string) {
  const integration = s.one(
    `SELECT i.*,p.preview_json FROM integration_versions i JOIN integration_reviews p USING(run_id) WHERE run_id=?`,
    rev.sourceRunId!,
  )
  ensure(!!JSON.parse(policyJson).integration === !!integration, '缺少独立集成版本。')
  const checks = s.all(
    'SELECT case_id,status,summary,metrics_json FROM checks WHERE revision_id=? AND run_id=? ORDER BY case_id',
    rev.id,
    suite,
  )
  const files = s.all(
    'SELECT * FROM artifacts WHERE revision_id=? AND (run_id=? OR id=?) ORDER BY id',
    rev.id,
    suite,
    rev.patchRef,
  )
  return sha(
    JSON.stringify({
      policyJson,
      rev,
      checkpoint: checkpoint(s, rev.id),
      integration,
      suite,
      checks,
      files,
    }),
  )
}
export function recordSuite(s: Store, r: DbRun, rev: DbRevision, source: DbRun) {
  const pinned = checkPolicy(s, source)
  if (pinned) s.run('INSERT INTO quality_suites VALUES(?,?)', r.id, evidence(s, rev, r.id, pinned))
}
export function verifySuite(s: Store, rev: DbRevision, source: DbRun, suite: string, fresh: boolean) {
  const pinned = checkPolicy(s, source, fresh)
  if (!pinned) return
  const digest = evidence(s, rev, suite, pinned)
  ensure(
    s.one('SELECT 1 FROM quality_suites WHERE suite_id=? AND digest=?', suite, digest),
    '验证记录与原始证据不一致，请重新验证。',
  )
  return { digest, policy: sha(pinned) }
}
export function receipt(s: Store, suite: string, digest: string) {
  const report = s.need(
    `SELECT a.* FROM reports p JOIN artifacts a ON a.id=p.artifact_id WHERE p.suite_id=?`,
    suite,
  )
  return sha(JSON.stringify({ digest, report }))
}
