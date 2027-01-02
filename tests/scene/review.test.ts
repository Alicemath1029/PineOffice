import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  comparison,
  revisionForRun,
  selectedCheck,
  verificationFor,
} from '../../apps/web/src/scene/review.js'
import type { Check, Evidence, Revision, Run, Snapshot } from '../../packages/shared/index.js'

function revision(id: string, sourceRunId: string | null, createdAt: number): Revision {
  return { id, taskId: 'fix', sourceRunId, baseCommit: 'base', treeHash: id, files: [], createdAt }
}

function run(id: string, mode: Run['mode'], revisionId: string | null, createdAt: number): Run {
  return {
    id,
    taskId: 'fix',
    employeeId: mode,
    rootId: null,
    kind: mode === 'verify' ? 'verification' : mode === 'report' ? 'review' : 'implementation',
    attempt: 1,
    status: 'completed',
    mode,
    revisionId,
    createdAt,
    endedAt: createdAt + 1,
    result: '',
    instruction: '',
  }
}

function check(runId: string, revisionId = 'patch', caseId = 'mobile'): Check {
  return { runId, revisionId, caseId, status: 'passed', summary: '' }
}

function shot(c: Check): Evidence {
  return {
    id: c.runId + '-' + c.caseId,
    revisionId: c.revisionId,
    runId: c.runId,
    kind: 'screenshot.' + c.caseId,
  }
}

function office(): Snapshot {
  const checks = [check('retry'), check('first'), check('original', 'baseline')]
  return {
    workspace: { id: 'home', name: 'home', version: 1, createdAt: 0, status: 'active' },
    cursor: 0,
    employees: [],
    tasks: [],
    // The server returns runs and revisions in descending insertion order.
    runs: [
      { ...run('retry', 'verify', 'patch', 8), attempt: 2 },
      run('report', 'report', 'patch', 7),
      run('first', 'verify', 'patch', 5),
      run('build', 'write', null, 3),
      run('original', 'verify', 'baseline', 1),
    ],
    revisions: [revision('patch', 'build', 4), revision('baseline', null, 2)],
    checks,
    artifacts: checks.map(shot),
    notes: [],
    roots: [],
    approvals: [],
    events: [],
  }
}

test('实现按产出查修订，复验和汇总按输入查修订，其他工单和文字运行没有入口', () => {
  const s = office()
  const [patch] = s.revisions
  const [, report, first, build] = s.runs
  s.revisions.unshift(revision('next', 'rework', 10), { ...patch, id: 'other', taskId: 'other' })
  assert.equal(revisionForRun(s, { ...build, revisionId: 'baseline' }), patch)
  assert.equal(revisionForRun(s, { ...build, mode: 'sample' }), patch)
  assert.equal(revisionForRun(s, first), patch)
  assert.equal(revisionForRun(s, report), patch)
  assert.equal(revisionForRun(s, { ...first, taskId: 'other' }), undefined)
  for (const mode of ['read', 'general'] as const) {
    assert.equal(revisionForRun(s, { ...build, mode }), undefined)
  }
})

test('同一修订重试后，实现入口看最新复验，历史复验和汇总仍指向当轮', () => {
  const s = office()
  const [patch] = s.revisions
  const [retry, report, first, build] = s.runs
  assert.equal(verificationFor(s, patch, build), retry)
  assert.equal(verificationFor(s, patch, first), first)
  assert.equal(verificationFor(s, patch, report), first)
  assert.equal(comparison(s, patch, s.checks[1]).after?.id, 'first-mobile')
  assert.equal(comparison(s, patch, s.checks[0]).after?.id, 'retry-mobile')
  s.runs = s.runs.filter((r) => r !== first)
  assert.equal(verificationFor(s, patch, first), undefined)
  assert.equal(verificationFor(s, patch, report), undefined)
  assert.deepEqual(comparison(s, patch, s.checks[1]), { baseline: s.revisions[1] })
})

test('缺少对应复验或检查时，不能从别的工单、修订或未登记的截图补图', () => {
  const s = office()
  const [patch, baseline] = s.revisions
  const [, , , build, original] = s.runs
  assert.equal(verificationFor(s, patch, { ...build, taskId: 'other' }), undefined)
  assert.equal(verificationFor(s, patch, { ...build, id: 'another-build' }), undefined)
  assert.equal(verificationFor(s, patch, original), undefined)
  assert.deepEqual(comparison(s, patch), { baseline })
  assert.deepEqual(comparison(s, patch, s.checks[2]), { baseline })
  const [stale] = s.checks.splice(0, 1)
  assert.deepEqual(comparison(s, patch, stale), { baseline })
  s.runs = [{ ...s.runs[2], taskId: 'other' }, build, original]
  assert.equal(verificationFor(s, patch, build), undefined)
  assert.deepEqual(comparison(s, patch, s.checks[0]), { baseline })
})

test('历史修订只对比同工单、同基准且当时已存在的基线，直接看基线不重复展示', () => {
  const s = office()
  const [patch, baseline] = s.revisions
  s.revisions.unshift(revision('future', null, 9), revision('same-clock-later', null, patch.createdAt))
  s.revisions.splice(
    s.revisions.indexOf(patch) + 1,
    0,
    { ...revision('other-task', null, 3), taskId: 'other' },
    { ...revision('other-base', null, 3), baseCommit: 'different' },
  )
  assert.deepEqual(comparison(s, patch, s.checks[0]), {
    baseline,
    before: s.artifacts[2],
    after: s.artifacts[0],
  })
  const self = comparison(s, { ...baseline }, s.checks[2])
  assert.equal(self.before, undefined)
  assert.equal(self.after, s.artifacts[2])
  s.revisions.pop()
  assert.equal(comparison(s, patch, s.checks[0]).before, undefined)
  assert.equal(comparison(s, baseline, s.checks[2]).after, undefined)
})

test('基线的后续检查不改变历史对比，原始复验消失后不再给修改前配图', () => {
  const s = office()
  const [patch] = s.revisions
  const [retry] = s.checks
  const later = check('later', 'baseline')
  s.runs.unshift(run('later', 'verify', 'baseline', 10))
  s.checks.unshift(later)
  s.artifacts.unshift(shot(later))
  assert.equal(comparison(s, patch, retry).before?.id, 'original-mobile')
  s.runs.pop()
  const result = comparison(s, patch, retry)
  assert.equal(result.before, undefined)
  assert.equal(result.after?.id, 'retry-mobile')
})

test('缺图、缺基线检查和环境异常保留空位，不借用其他用例或轮次的截图', () => {
  const s = office()
  const [patch] = s.revisions
  const [retry] = s.checks
  retry.status = 'error'
  s.artifacts.shift()
  s.artifacts.unshift(shot(check('retry', 'patch', 'desktop')), shot(check('retry', 'other')))
  assert.equal(comparison(s, patch, retry).after, undefined)
  assert.equal(comparison(s, patch, retry).before?.id, 'original-mobile')
  s.checks.pop()
  assert.equal(comparison(s, patch, retry).before, undefined)
  s.artifacts = []
  assert.equal(comparison(s, patch, s.checks[1]).after, undefined)
})

test('显式选择优先，否则定位未通过的网页检查、手机结果或首项，空记录没有默认项', () => {
  const desktop = check('first', 'patch', 'desktop')
  const mobile = check('first', 'patch', 'engineering.web.mobile')
  const failed: Check = { ...check('first', 'patch', 'engineering.web.desktop'), status: 'failed' }
  const checks = [desktop, mobile, failed]
  assert.equal(selectedCheck(checks, 'desktop'), desktop)
  assert.equal(selectedCheck(checks, 'missing'), failed)
  assert.equal(selectedCheck([desktop, mobile]), mobile)
  assert.equal(selectedCheck([desktop, check('first')])?.caseId, 'mobile')
  assert.equal(selectedCheck([desktop]), desktop)
  assert.equal(selectedCheck([]), undefined)
})
