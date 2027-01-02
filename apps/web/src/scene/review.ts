import type { Snapshot, Revision, Run, Check } from '../../../../packages/shared/index.js'

// An implementation produces a revision. A verifier or reporter consumes one.
function matchesRevision(v: Revision, run: Run) {
  if (v.taskId !== run.taskId || run.mode === 'read' || run.mode === 'general') return false
  return run.mode === 'verify' || run.mode === 'report' ? v.id === run.revisionId : v.sourceRunId === run.id
}

export function revisionForRun(s: Snapshot, run: Run) {
  return s.revisions.find((v) => matchesRevision(v, run))
}

function verifies(run: Run, v: Revision) {
  return run.mode === 'verify' && matchesRevision(v, run)
}

export function verificationFor(s: Snapshot, revision: Revision, run: Run) {
  if (!matchesRevision(revision, run)) return
  // Snapshots are newest first. A report follows its verification, so a later
  // retry of the same revision cannot supply the evidence for an older report.
  const report = run.mode === 'report' ? s.runs.findIndex((r) => r.id === run.id) : -1
  if (run.mode === 'report' && report < 0) return
  return s.runs.find(
    (r, i) => i > report && verifies(r, revision) && (run.mode !== 'verify' || r.id === run.id),
  )
}

// Both sides must have a visible verification and a recorded check for the same case.
export function comparison(s: Snapshot, v: Revision, check?: Check) {
  const index = s.revisions.findIndex((r) => r.id === v.id && r.taskId === v.taskId)
  if (index < 0) return { baseline: undefined }
  const baseline = !v.sourceRunId
    ? v
    : s.revisions.find(
        (b, i) =>
          i > index &&
          b.taskId === v.taskId &&
          !b.sourceRunId &&
          b.baseCommit === v.baseCommit &&
          b.createdAt <= v.createdAt,
      )
  if (!check || check.revisionId !== v.id) return { baseline }
  const { runId, caseId } = check
  const recorded = (revision: Revision, id: string) =>
    s.checks.some((c) => c.revisionId === revision.id && c.runId === id && c.caseId === caseId)
  if (!s.runs.some((r) => r.id === runId && verifies(r, v)) || !recorded(v, runId)) return { baseline }
  const shot = (revision: Revision, id: string) =>
    s.artifacts.find(
      (a) => a.runId === id && a.revisionId === revision.id && a.kind === 'screenshot.' + caseId,
    )
  const original =
    baseline && baseline.id !== v.id
      ? s.runs.find((r) => verifies(r, baseline) && r.createdAt <= v.createdAt)
      : undefined
  const before =
    baseline && original && recorded(baseline, original.id) ? shot(baseline, original.id) : undefined
  return { baseline, before, after: shot(v, runId) }
}

export function selectedCheck(checks: Check[], selected?: string) {
  return (
    checks.find((c) => c.caseId === selected) ??
    checks.find((c) => c.caseId.startsWith('engineering.web.') && c.status !== 'passed') ??
    checks.find((c) => c.caseId === 'engineering.web.mobile' || c.caseId === 'mobile') ??
    checks[0]
  )
}
