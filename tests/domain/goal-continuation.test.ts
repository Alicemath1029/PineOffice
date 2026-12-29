import assert from 'node:assert/strict'
import { test } from 'node:test'
import { continuationPlan } from '../../apps/server/domain/goal-continuation.js'
import type { GoalEvidence } from '../../apps/server/domain/goal-evidence.js'
import type { ActiveGoal } from '../../apps/server/domain/goal-store.js'
import { defaultLimits, goalPlan, type GoalNode, type GoalReference } from '../../packages/shared/goals.js'

const digest = 'f'.repeat(64)
const step = (key: string, dependsOn: string[] = []) => ({
  key,
  dependsOn,
  title: key,
  mode: 'write',
  employeeId: 'writer',
})
function graph() {
  // Deliberately list dependants first, with a transitive fan-out and join.
  const plan = goalPlan.parse({
    rootId: 'project',
    title: '工程',
    requirement: '实现并验证',
    criteria: '功能可用',
    constraints: '',
    limits: defaultLimits(),
    nodes: [
      { ...step('review', ['join']), review: true, employeeId: 'reviewer', mode: 'read' },
      step('join', ['ui', 'test', 'docs']),
      step('test', ['api']),
      step('ui', ['api']),
      step('docs'),
      step('api'),
    ],
  })
  const nodes = plan.nodes.map((n) => ({
    ...n,
    status: 'passed' as const,
    taskId: n.key,
    runId: n.key,
    revisionId: n.key,
    outputDigest: digest,
    attempts: 1,
    reason: '',
    delivery: n.key === 'join',
  }))
  return {
    generation: 2,
    version: 7,
    approvedAt: 1,
    digest,
    base: 'base',
    status: 'review',
    plan,
    nodes,
    usage: { unknown: 0 },
    engineering: {},
  } as ActiveGoal
}
const ref = (n: GoalNode): GoalReference => ({
  key: n.key,
  digest,
  revisionId: n.revisionId,
  runId: n.runId!,
  taskId: n.taskId!,
})
const evidence = {
  output: (_: ActiveGoal, n: GoalNode) => ref(n),
  candidate: (_: ActiveGoal, n: GoalNode) => (n.revisionId ? ref(n) : undefined),
} satisfies Pick<GoalEvidence, 'candidate' | 'output'>
const repair = { kind: 'repair' as const, key: 'api', note: '核对翻页', expectedVersion: 7 }
test('工程续作 · 逆序分叉图重算全部下游，保留通过的旁支并重新审查', () => {
  const g = graph()
  const previous = structuredClone(g)
  const next = continuationPlan(g, repair, g.base, evidence)
  assert.deepEqual(
    next.continuation?.retained.map((r) => r.key),
    ['docs'],
  )
  assert.deepEqual(
    next.continuation?.seeds.map((r) => r.key),
    ['api'],
  )
  assert.deepEqual(next.nodes, g.plan.nodes)
  assert.deepEqual(g, previous)
  const after = continuationPlan(g, { ...repair, key: 'join' }, g.base, evidence)
  assert.deepEqual(
    after.continuation?.retained.map((r) => r.key),
    ['test', 'ui', 'docs', 'api'],
  )
  assert.deepEqual(
    after.continuation?.seeds.map((r) => r.key),
    ['join'],
  )
})
test('工程续作 · 不复用未通过的并行输入，不允许跳过授权、切换基线或修改审查', () => {
  const g = graph()
  const sibling = g.nodes.find((n) => n.key === 'docs')!
  sibling.status = 'cancelled'
  sibling.revisionId = null
  g.status = 'blocked'
  const next = continuationPlan(g, repair, g.base, evidence)
  assert.deepEqual(next.continuation?.retained, [])
  assert.deepEqual(
    next.continuation?.seeds.map((r) => r.key),
    ['api'],
  )
  assert.throws(() => continuationPlan(g, repair, 'changed', evidence))
  assert.throws(() => continuationPlan(g, { ...repair, key: 'review' }, g.base, evidence))
  assert.throws(() =>
    continuationPlan(g, { kind: 'extend', note: '继续', expectedVersion: 7 }, g.base, evidence),
  )
  g.usage.unknown = 1
  assert.throws(() => continuationPlan(g, repair, g.base, evidence))
  g.usage.unknown = 0
  g.approvedAt = null
  assert.throws(() => continuationPlan(g, repair, g.base, evidence))
})
