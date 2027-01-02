import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computerRecord,
  gestureTracker,
  handoffsFor,
  pinComputer,
  stationRecords,
} from '../../apps/web/src/scene/records.js'
import type { MonitorStep, Run, Snapshot, Task } from '../../packages/shared/index.js'

function task(id: string, status: Task['status'], employeeId = 'dev'): Task {
  return {
    id,
    employeeId,
    title: id,
    status,
    details: '',
    version: 1,
    currentRevisionId: null,
    createdAt: 1,
    updatedAt: 1,
    requirements: [],
    feedback: '',
    acceptedBy: null,
  }
}

function run(id: string, employeeId: string, taskId: string, status: Run['status'] = 'completed'): Run {
  return {
    id,
    taskId,
    employeeId,
    status,
    mode: 'write',
    kind: 'implementation',
    attempt: 1,
    rootId: null,
    revisionId: null,
    createdAt: 2,
    endedAt: status === 'completed' ? 3 : null,
    result: '内部答复',
    instruction: '内部指令',
  }
}
function office(): Snapshot {
  return {
    workspace: { id: 'home', name: 'home', version: 1, createdAt: 0, status: 'active' },
    cursor: 0,
    employees: ['dev', 'tester', 'extra'].map((id, i) => ({
      id,
      name: id,
      role: id,
      seatKey: String(i + 1),
    })),
    tasks: [{ ...task('fix', 'in_review'), currentRevisionId: 'patch' }],
    runs: [
      { ...run('test', 'tester', 'fix'), mode: 'verify', kind: 'verification', revisionId: 'patch' },
      run('build', 'dev', 'fix'),
    ],
    revisions: [
      {
        id: 'patch',
        taskId: 'fix',
        sourceRunId: 'build',
        baseCommit: 'base',
        treeHash: 'tree',
        files: [],
        createdAt: 3,
      },
    ],
    notes: [],
    roots: [],
    artifacts: [],
    checks: [],
    approvals: [],
    events: [],
  }
}

test('执行员工优先，排队不会覆盖正在执行，完成的复验不会让测试员工变成工单负责人', () => {
  const s = office()
  const [dev, tester] = stationRecords(s)
  assert.equal(dev.status, 'review')
  assert.equal(dev.run?.id, 'build')
  assert.equal(tester.status, 'idle')
  assert.equal(tester.run?.id, 'test')
  assert.equal(tester.historical, true)
  s.tasks.push(task('question', 'active', 'extra'), task('later', 'active'))
  s.runs.unshift(run('lost', 'tester', 'missing', 'running'), run('queue', 'tester', 'later', 'queued'), {
    ...run('now', 'tester', 'question', 'running'),
    mode: 'general',
  })
  const current = stationRecords(s)
  assert.equal(current[1].task?.id, 'question')
  assert.equal(current[1].run?.id, 'now')
  assert.equal(current[1].historical, false)
  assert.equal(current[2].run, undefined)
  assert.equal(current[2].status, 'idle')
  assert.deepEqual(handoffsFor(s, 'fix'), [])
  s.runs.splice(2, 1)
  assert.equal(stationRecords(s)[1].run?.id, 'queue')
})

test('排队、准备、审批、停止中和待核对分别显示，异常结束不冒充运行中', () => {
  const s = office()
  for (const [state, status, label, stopped = false] of [
    ['queued', 'queued', '排队中'],
    ['starting', 'queued', '准备中'],
    ['running', 'running', '工作中'],
    ['waiting_approval', 'waiting', '待审批'],
    ['cancelling', 'error', '停止中', true],
    ['unknown', 'error', '待核对', true],
    ['failed', 'error', '执行失败'],
    ['interrupted', 'error', '已中断', true],
  ] as const) {
    s.runs[1].status = state
    const [record] = stationRecords(s)
    assert.deepEqual([record.status, record.label, !!record.stopped], [status, label, stopped], state)
  }
  s.tasks[0].status = 'accepted'
  const [record] = stationRecords(s)
  assert.equal(record.status, 'idle')
  assert.equal(record.historical, true)
})

test('草稿保留空屏，固定的工单和历史记录不会跳到其他员工或工单', () => {
  const s = office()
  s.tasks[0].status = 'accepted'
  s.tasks.unshift(task('draft', 'draft'))
  const records = stationRecords(s)
  assert.equal(records[0].task?.id, 'draft')
  assert.equal(records[0].run, undefined)
  const draft = pinComputer(records, { employeeId: 'dev' })
  s.tasks.unshift(task('new', 'active'))
  s.runs.unshift(run('live', 'dev', 'new', 'running'))
  const show = (target: Parameters<typeof computerRecord>[2]) =>
    computerRecord(s, stationRecords(s), target)
  assert.equal(show(draft).idleTask?.id, 'draft')
  assert.equal(show(draft).run, undefined)
  assert.equal(show({ employeeId: 'dev', taskId: 'fix' }).run?.id, 'build')
  assert.equal(show({ employeeId: 'dev', taskId: 'fix', runId: 'live' }).run, undefined)
  assert.equal(show({ employeeId: 'dev', runId: 'test' }).run, undefined)
  const pinned = pinComputer(stationRecords(s), { employeeId: 'dev' })
  assert.equal(pinned.runId, 'live')
  s.runs[0].status = 'completed'
  s.tasks[0].status = 'answered'
  assert.equal(show(pinned).run?.id, 'live')
  assert.equal(show({ employeeId: 'dev' }).idleTask?.id, 'draft')
  s.runs.shift()
  assert.equal(show(pinned).run, undefined)
})

test('缺陷落到执行失败用例的工位，重试通过后不受旧结果影响', () => {
  const s = office()
  s.runs[0].employeeId = 'extra'
  s.checks.push({ revisionId: 'patch', runId: 'test', caseId: 'mobile', status: 'failed', summary: '失败' })
  const records = stationRecords(s)
  assert.deepEqual(
    records.map((row) => row.defects.length),
    [0, 0, 1],
  )
  assert.equal(records[2].run?.id, 'test')
  assert.equal(records[2].label, '有缺陷')
  s.runs.unshift({ ...s.runs[0], id: 'retry', attempt: 2 })
  s.checks.unshift({ ...s.checks[0], runId: 'retry', status: 'passed' })
  const result = stationRecords(s)[2]
  assert.deepEqual(result.defects, [])
  assert.equal(result.run?.id, 'retry')
})

test('交接要求选中相关工单、实际消费修订、来源和下游可见，不把计划关系、报告、基线或过期复验当成交接', () => {
  const expected = [{ from: 'dev', to: 'tester', runId: 'test', revisionId: 'patch' }]
  const s = office()
  assert.deepEqual(handoffsFor(s, 'fix'), expected)
  assert.deepEqual(handoffsFor(s), [])
  for (const change of [
    (s: Snapshot) => (s.runs[0].status = 'queued'),
    (s: Snapshot) => (s.runs[0].status = 'unknown'),
    (s: Snapshot) => (s.runs[1].status = 'failed'),
    (s: Snapshot) => s.employees.shift(),
    (s: Snapshot) => s.employees.splice(1, 1),
    (s: Snapshot) => (s.runs[0].employeeId = 'dev'),
    (s: Snapshot) => (s.runs[0].mode = 'report'),
    (s: Snapshot) => s.runs.pop(),
    (s: Snapshot) => (s.revisions[0].sourceRunId = null),
    (s: Snapshot) => (s.tasks[0].currentRevisionId = 'newer'),
    (s: Snapshot) => (s.tasks[0].status = 'cancelled'),
  ]) {
    const snapshot = office()
    change(snapshot)
    assert.deepEqual(handoffsFor(snapshot, 'fix'), [])
  }
  s.tasks.push(task('follow', 'active', 'tester'), task('other', 'draft', 'extra'))
  s.runs[0] = { ...run('test', 'tester', 'follow', 'running'), inputRevisionIds: ['patch', 'patch'] }
  assert.deepEqual(handoffsFor(s, 'fix'), expected)
  assert.deepEqual(handoffsFor(s, 'follow'), expected)
  assert.deepEqual(handoffsFor(s, 'other'), [])
  s.runs.unshift(run('another', 'dev', 'other', 'running'))
  assert.deepEqual(handoffsFor(s, 'follow'), [])
})

test('仅本轮新授权的最后一步触发动作，隐藏、切人、断线及恢复不补播', () => {
  const steps = (at: number, kind: MonitorStep['kind'] = 'change') => ({
    terminal: '终端正文',
    code: '代码',
    steps: [{ at, kind, text: '不传给动作' }],
  })
  const next = gestureTracker()
  assert.equal(next('a', 'running', steps(11), 12), undefined)
  const cue = next('a', 'running', steps(13), 14)
  assert.deepEqual(cue, { action: 'change', actionAt: 13 })
  assert.equal(next('a', 'running', steps(13), 15), cue)
  assert.equal(next('a', 'running', steps(8), 16), undefined)
  assert.equal(next('b', 'running', steps(17), 17), undefined)
  assert.deepEqual(next('b', 'running', steps(18, 'tool'), 18), { action: 'read', actionAt: 18 })
  assert.deepEqual(next('b', 'running', steps(18, 'tool'), 1218), { action: 'read', actionAt: 18 })
  assert.equal(next('b', 'running', steps(18, 'tool'), 2018), undefined)
  assert.deepEqual(next('a', 'running', steps(19, 'check'), 19), { action: 'check', actionAt: 19 })
  assert.equal(
    next('a', 'running', { ...steps(20), steps: [...steps(20).steps, ...steps(21, 'phase').steps] }, 22),
    undefined,
  )
  assert.equal(next('a', 'running', steps(23), 4024), undefined)
  assert.equal(next('a', 'running', steps(5000), 4025), undefined)
  assert.equal(next('a', 'running', undefined, 4026), undefined)
  assert.equal(next('a', 'running', steps(4027), 4028), undefined)
  assert.equal(next('a', 'waiting_approval', steps(4029), 4030), undefined)
  assert.equal(next('a', 'running', steps(4031), 4032), undefined)
  assert.equal(gestureTracker()('a', 'running', steps(4033), 4034), undefined)
})
