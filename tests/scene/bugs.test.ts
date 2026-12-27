import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unresolvedBugs } from '../../apps/web/src/scene/bugs.js'
import type { Snapshot, Check, Run } from '../../packages/shared/index.js'

function data(): Snapshot {
  return {
    notes: [],
    workspace: { id: 'shop', name: '商城', status: 'active', version: 1, createdAt: 0 },
    tasks: [
      {
        id: 'task',
        title: '标题',
        details: '',
        employeeId: 'dev',
        version: 2,
        status: 'in_review',
        currentRevisionId: 'B',
        createdAt: 1,
        updatedAt: 2,
        requirements: ['mobile', 'desktop'],
        feedback: '',
        acceptedBy: null,
      },
    ],
    revisions: ['B', 'A', 'original'].map((id, i) => ({
      id,
      taskId: 'task',
      sourceRunId: i === 2 ? null : 'source' + id,
      createdAt: 10 - i,
      baseCommit: 'base',
      treeHash: 'hash',
      files: [],
    })),
    cursor: 0,
    employees: [],
    roots: [],
    runs: [],
    artifacts: [],
    checks: [],
    approvals: [],
    events: [],
  }
}

function check(
  s: Snapshot,
  revisionId: string,
  attempt: number,
  status: Check['status'],
  runStatus: Run['status'] = 'completed',
  caseId = 'mobile',
) {
  const runId = revisionId + attempt
  s.runs.push({
    id: runId,
    revisionId,
    kind: revisionId === 'original' ? 'review' : 'verification',
    mode: 'verify',
    taskId: 'task',
    employeeId: 'qa',
    rootId: null,
    attempt,
    status: runStatus,
    createdAt: attempt,
    endedAt: attempt + 1,
    result: '',
    instruction: '',
  })
  s.checks.push({ runId, revisionId, caseId, status, summary: caseId + ' ' + status })
}

test('基线失败生成虫子，重复推送与同用例的新失败更新同一条记录', () => {
  const s = data()
  check(s, 'original', 1, 'failed')
  const first = unresolvedBugs(s)
  assert.equal(first.length, 1)
  assert.equal(first[0].revisionId, 'original')
  check(s, 'A', 1, 'failed')
  check(s, 'B', 1, 'failed')
  s.checks.push({ ...s.checks[2] })
  s.checks.reverse()
  assert.deepEqual(unresolvedBugs(s), [{ ...first[0], revisionId: 'B', runId: 'B1' }])
  s.workspace.id = 'accounting'
  assert.notEqual(unresolvedBugs(s)[0].id, first[0].id)
})

test('旧版迟到的成功、缺测、环境异常与未完成验证均不消除失败', () => {
  const s = data()
  check(s, 'A', 1, 'failed')
  check(s, 'B', 1, 'error')
  check(s, 'B', 2, 'passed', 'unknown')
  check(s, 'B', 3, 'passed', 'completed', 'desktop')
  check(s, 'original', 18, 'passed')
  assert.deepEqual(
    unresolvedBugs(s).map((b) => b.runId),
    ['A1'],
  )
  check(s, 'B', 4, 'passed')
  assert.deepEqual(unresolvedBugs(s), [])
  check(s, 'A', 2, 'failed')
  assert.deepEqual(unresolvedBugs(s), [])
})

test('同版本仅用最高有效轮次，手机与桌面分别追踪，忽略其他任务拼接的证据', () => {
  const s = data()
  check(s, 'B', 3, 'failed')
  check(s, 'B', 2, 'passed')
  check(s, 'A', 1, 'failed', 'completed', 'desktop')
  const bugs = unresolvedBugs(s)
  assert.equal(bugs.length, 2)
  assert.equal(new Set(bugs.map((x) => x.id)).size, 2)
  check(s, 'B', 4, 'passed')
  assert.deepEqual(
    unresolvedBugs(s).map((x) => x.caseId),
    ['desktop'],
  )
  s.runs[2].taskId = 'other'
  assert.deepEqual(unresolvedBugs(s), [])
})

test('运行环境故障不生成产品缺陷，已取消工单不保留待办', () => {
  const s = data()
  check(s, 'B', 1, 'error')
  assert.deepEqual(unresolvedBugs(s), [])
  check(s, 'B', 2, 'failed')
  s.tasks[0].status = 'cancelled'
  assert.deepEqual(unresolvedBugs(s), [])
})
