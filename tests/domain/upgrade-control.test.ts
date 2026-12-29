import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
const url = new URL('../../scripts/upgrade-control.mjs', import.meta.url).href
const { newLab, journal } = await import(url)
const { verifiedSubmission } = await import(new URL('../../scripts/upgrade.mjs', import.meta.url).href)

test('升级控制 · 单写者、代次、命令重放与停机核对', () => {
  const home = newLab()
  const log = journal(home)
  const plan = { action: 'activate', release: 'pinned' }
  const confirmation = { ...log.inspect(plan), reason: '测试切换', id: randomUUID() }
  assert.throws(() => log.authorize({ ...plan, release: 'other' }, confirmation), /摘要/)
  assert.throws(() => log.authorize(plan, { ...confirmation, reason: ' ' }), /原因/)
  const another = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {journal} from '${url}'
    try {journal(process.argv[1]).close()}catch(e){process.exit(e.errcode===5?0:2)}
  `,
      home,
    ],
    { timeout: 7000 },
  )
  assert.equal(another.status, 0)
  log.authorize(plan, confirmation)
  assert.throws(() => log.authorize(plan, confirmation), /重复/)
  assert.throws(() => log.authorize(plan, { ...confirmation, id: randomUUID() }), /代次/)
  log.close()
  const recovered = journal(home)
  assert.equal(recovered.view().phase, 'pending')
  assert.equal(recovered.history().length, 1)
  assert.throws(() => recovered.authorize(plan, confirmation), /重复/)
  recovered.close()
})
test('升级控制 · 禁止接管普通目录、历史被替换和链接侧文件', () => {
  assert.throws(() => journal(mkdtempSync(join(tmpdir(), 'office-'))))
  const home = newLab()
  const log = journal(home)
  log.append('offline', { phase: 'stopped' })
  const db = new DatabaseSync(join(home, 'history.sqlite'))
  assert.throws(() => db.exec('DELETE FROM events'), /immutable/)
  db.exec("DROP TRIGGER fixed_events;UPDATE events SET state='{}'")
  db.close()
  assert.throws(() => log.history(), /历史/)
  log.close()
  assert.throws(() => journal(home), /历史/)
  const other = newLab()
  symlinkSync(join(home, 'history.sqlite'), join(other, 'history.sqlite-wal'))
  assert.throws(() => journal(other), /路径/)
})
test('升级控制 · 未受信报告不能作为交付或切换许可', () => {
  const home = newLab(),
    report = join(home, 'report.json')
  writeFileSync(report, JSON.stringify({ status: 'passed', results: [] }))
  assert.throws(() => verifiedSubmission({ report, receipt: 'a'.repeat(64) }), /回执/)
})

const { learningReport, trialPlan, activationPolicy } = await import(
  new URL('../../scripts/upgrade-learning.mjs', import.meta.url).href
)
const stable = 'a'.repeat(64)
const first = 'b'.repeat(64)
const second = 'c'.repeat(64)
const next = 'd'.repeat(64)
const identity = randomUUID()

function syntheticHistory(
  ...faults: Array<{
    artifact: string
    elapsedMs?: number
    windowMs?: number
    outcome?: 'manual' | 'unknown' | 'other' | 'changed'
  }>
) {
  const log = journal(newLab())
  for (const { artifact, elapsedMs, windowMs = 5000, outcome } of faults) {
    const start = log.append('activate', {}, { artifact, from: stable, windowMs, identity })
    log.append('health.failed', {}, { activation: start.version, artifact, elapsedMs })
    const before = '1'.repeat(64)
    log.append('drained', {}, { action: 'auto-rollback', artifact: stable, before })
    log.append('compatible', {}, { fingerprint: outcome === 'changed' ? '2'.repeat(64) : before })
    log.append(
      outcome === 'manual' ? 'rollback' : outcome === 'unknown' ? 'held' : 'auto-rollback',
      {},
      { from: artifact, artifact: stable, identity: outcome === 'other' ? randomUUID() : identity },
    )
  }
  log.append(
    'deployed',
    { phase: 'staged', active: stable, stable: { artifact: stable }, staged: { artifact: next }, identity },
    { artifact: next },
  )
  return log
}

test('升级控制 · 回滚学习按时间留出验证，拒绝重复版本和不完整历史', () => {
  const training = { artifact: first, elapsedMs: 5000 }
  const validation = { artifact: second, elapsedMs: 9999 }
  const log = syntheticHistory(
    training,
    training,
    { ...validation, outcome: 'unknown' },
    { ...validation, outcome: 'manual' },
    { ...validation, outcome: 'other' },
    { ...validation, outcome: 'changed' },
    { ...validation, windowMs: 10000 },
    { ...validation, artifact: next },
    { artifact: second }, // old journal with no monotonic timing
  )
  try {
    const report = learningReport(log.history(), log.view())
    assert.equal(report.status, 'insufficient')
    assert.equal(report.training.artifact, first)
    assert.equal(report.validation, null)
    assert.throws(() => trialPlan(log.history(), log.view()), /样本不足/)
  } finally {
    log.close()
  }
  for (const elapsedMs of [4999, 10000]) {
    const bad = syntheticHistory(training, { ...validation, elapsedMs })
    try {
      const report = learningReport(bad.history(), bad.view())
      assert.equal(report.status, 'failed')
      assert.equal(report.training.elapsedMs, 5000)
      assert.equal(report.validation.elapsedMs, elapsedMs)
      assert.throws(() => trialPlan(bad.history(), bad.view()), /离线评估/)
    } finally {
      bad.close()
    }
  }
})

test('升级控制 · 观察试用绑定候选、时限、代次并只生效一次', (t) => {
  const log = syntheticHistory({ artifact: first, elapsedMs: 5000 }, { artifact: second, elapsedMs: 9999 })
  const confirm = (plan: object) => ({ ...log.inspect(plan), id: randomUUID(), reason: '合成故障时长测试' })
  const now = Date.now()
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  try {
    const plan = trialPlan(log.history(), log.view())
    const approval = confirm(plan)
    assert.equal(plan.report.status, 'passed')
    assert.equal(plan.report.additionalMs, 5000)
    assert.equal(activationPolicy([], log.view()).windowMs, 5000)
    assert.throws(
      () => log.authorize({ ...plan, trial: { ...plan.trial, windowMs: 100 } }, approval),
      /摘要/,
    )
    clock = plan.trial.expiresAt
    assert.throws(() => log.authorize(plan, approval), /过期/)
    clock = now
    log.authorize(plan, approval)
    assert.throws(() => log.authorize(plan, approval), /重复/)
    const state = log.view()
    const activation = { action: 'activate', ...activationPolicy(log.history(), state) }
    assert.equal(activation.windowMs, 10000)
    const pending = confirm(activation)
    assert.throws(() => activationPolicy(log.history(), { ...state, staged: { artifact: first } }))
    assert.throws(() =>
      activationPolicy(log.history(), { ...state, approvedTrial: { ...plan.trial, windowMs: 2000 } }),
    )
    clock = plan.trial.expiresAt
    assert.throws(() => activationPolicy(log.history(), state), /过期/)
    assert.throws(() => log.authorize(activation, pending), /过期/)
    const withdraw = { action: 'withdraw', trial: state.approvedTrial }
    log.authorize(withdraw, confirm(withdraw))
    assert.equal(activationPolicy([], log.view()).windowMs, 5000)
    clock = now
    assert.throws(() => log.authorize(activation, pending), /代次/)
    log.authorize(plan, confirm(plan))
    log.authorize(activation, confirm(activation))
    assert.equal(log.view().phase, 'pending')
    assert.equal(log.view().approvedTrial, null)
    assert.equal(activationPolicy([], log.view()).windowMs, 5000)
  } finally {
    log.close()
  }
})
