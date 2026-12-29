// Executed by the operator's controller only. The candidate cannot supply
// examples, a time measurement, the policy, or an observation threshold.
import assert from 'node:assert/strict'
import { hash } from './self-policy.mjs'

export const defaultWindowMs = 5000
const extendedMs = 10000
const approvalPeriod = 30 * 60_000

// Completed data-plane writes can interleave with health samples and a
// successful drain. Preserve any unmatched intent as a break in the handoff.
function handoffs(history) {
  const pending = new Map()
  const settled = new Set()
  for (const event of history) {
    if (event.action === 'write.intent') pending.set(event.detail.commandId, event)
    if (event.action !== 'write.confirmed') continue
    const intent = pending.get(event.detail.commandId)
    if (
      !intent ||
      !['generation', 'artifact', 'identity', 'requestDigest'].every(
        (key) => intent.detail[key] !== undefined && intent.detail[key] === event.detail[key],
      )
    )
      continue
    pending.delete(event.detail.commandId)
    settled.add(intent)
    settled.add(event)
  }
  return history.filter((event) => !settled.has(event))
}

// Take only complete, timed health failures with a confirmed return to the
// same stable artifact and office. Ignore historical wall-clock-only records,
// preflight failures, manual reversals and observations under a different rule.
function rollbacks(history, state) {
  const stable = state.stable.artifact
  const samples = []
  // Walk backwards through the exact handoff sequence produced by transfer.
  // No interrupted operation can bridge a restart or another authorization.
  for (let i = history.length - 1; i >= 4 && samples.length < 2; i--) {
    const rollback = history[i]
    if (rollback.action !== 'auto-rollback') continue
    const active = history[i - 4],
      failed = history[i - 3],
      drained = history[i - 2],
      compatible = history[i - 1]
    const { artifact } = active.detail
    const { elapsedMs } = failed.detail
    if (
      active.action !== 'activate' ||
      active.detail.from !== stable ||
      active.detail.identity !== state.identity ||
      active.detail.windowMs !== defaultWindowMs ||
      active.detail.trial ||
      !/^[a-f0-9]{64}$/.test(artifact) ||
      artifact === state.staged.artifact ||
      artifact === stable ||
      samples.some((sample) => sample.artifact === artifact) ||
      failed.action !== 'health.failed' ||
      failed.detail.activation !== active.seq ||
      failed.detail.artifact !== artifact ||
      !Number.isSafeInteger(elapsedMs) ||
      elapsedMs < 0 ||
      drained.action !== 'drained' ||
      drained.detail.action !== 'auto-rollback' ||
      drained.detail.artifact !== stable ||
      !/^[a-f0-9]{64}$/.test(drained.detail.before) ||
      compatible.action !== 'compatible' ||
      compatible.detail.fingerprint !== drained.detail.before ||
      rollback.detail.from !== artifact ||
      rollback.detail.artifact !== stable ||
      rollback.detail.identity !== state.identity
    )
      continue
    samples.unshift({
      artifact,
      activation: active.seq,
      failed: failed.seq,
      rollback: rollback.seq,
      receipt: rollback.digest,
      elapsedMs,
    })
  }
  return samples
}

// The latest distinct artifact is held out. A later observation boundary
// must cover a failure missed by the baseline on BOTH samples. This measures
// timing only: the earlier incidents were already rolled back successfully.
export function learningReport(history, state) {
  const deployment = history.findLast((event) => event.action === 'deployed')
  assert.ok(
    state.phase === 'staged' &&
      state.stable &&
      state.active === state.stable.artifact &&
      state.identity &&
      state.staged &&
      deployment?.detail.artifact === state.staged.artifact,
    '须先部署有稳定回退目标的候选。',
  )
  const samples = rollbacks(handoffs(history), state)
  const covers = (sample) => sample && sample.elapsedMs >= defaultWindowMs && sample.elapsedMs < extendedMs
  const [training, validation] = samples
  const status =
    samples.length < 2 ? 'insufficient' : covers(training) && covers(validation) ? 'passed' : 'failed'
  const report = {
    policy: 'late-rollback-v1',
    stable: state.stable.artifact,
    artifact: state.staged.artifact,
    deployment: deployment.seq,
    deployedAt: deployment.at,
    expiresAt: deployment.at + approvalPeriod,
    baselineMs: defaultWindowMs,
    windowMs: extendedMs,
    additionalMs: extendedMs - defaultWindowMs,
    training: training ?? null,
    validation: validation ?? null,
    status,
  }
  return { ...report, digest: hash(report) }
}

export function trialPlan(history, state) {
  const report = learningReport(history, state)
  assert.equal(report.status, 'passed', '回滚样本不足或离线评估未通过。')
  const trial = {
    digest: report.digest,
    artifact: report.artifact,
    windowMs: extendedMs,
    deployedAt: report.deployedAt,
    expiresAt: report.expiresAt,
  }
  checkDeadline(trial)
  return { action: 'trial', report, trial }
}

export function checkDeadline(trial) {
  const at = Date.now()
  assert.ok(at >= trial.deployedAt && at < trial.expiresAt, '观察试用已过期，须核对撤回。')
}

export function activationPolicy(history, state) {
  if (!state.approvedTrial) return { windowMs: defaultWindowMs, trial: null }
  const { trial } = trialPlan(history, state)
  assert.deepEqual(state.approvedTrial, trial, '观察策略与批准时不一致。')
  return { windowMs: extendedMs, trial }
}
