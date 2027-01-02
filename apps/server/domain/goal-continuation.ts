import type { z } from 'zod'
import {
  goalPlan,
  type GoalNode,
  type GoalReference,
  type previewContinuation,
} from '../../../packages/shared/goals.js'
import { ensure } from '../store/index.js'
import type { GoalEvidence } from './goal-evidence.js'
import type { ActiveGoal } from './goal-store.js'

// A new generation has its own authority. Only the server can select the
// immutable inputs. Never reuse a child if any parent will be recomputed.
export function continuationPlan(
  g: ActiveGoal,
  input: z.infer<typeof previewContinuation>,
  base: string,
  evidence: Pick<GoalEvidence, 'candidate' | 'output'>,
) {
  const { kind, note, key } = input
  ensure(g.engineering && g.approvedAt && !g.usage.unknown, '请先核对已授权的工程目标与模型用量。')
  const retained: GoalReference[] = [],
    seeds: GoalReference[] = []
  const source = { kind, note, key, retained, seeds, generation: g.generation, digest: g.digest }
  const passed = (n: GoalNode) => {
    const value = evidence.output(g, n)
    return {
      key: n.key,
      taskId: n.taskId!,
      runId: n.runId!,
      revisionId: value.revisionId,
      digest: value.digest,
    }
  }
  if (kind === 'extend') {
    ensure(
      !key && (g.status === 'completed' || g.status === 'review'),
      '请在已完成或待复核的工程交付上继续开发。',
    )
    const delivery = g.nodes.find((n) => n.delivery)
    ensure(
      delivery && g.nodes.some((n) => n.review && n.dependsOn[0] === delivery.key),
      '缺少工程交付或审查。',
    )
    for (const review of g.nodes.filter((n) => n.review)) passed(review)
    seeds.push(passed(delivery))
    const nodes = [
      {
        key: delivery.key,
        ...(delivery.writePaths
          ? { writePaths: delivery.writePaths, writeScope: delivery.writeScope }
          : {}),
        mode: 'write',
        employeeId: delivery.employeeId,
        title: '基于上一轮交付实现新增需求并补充回归测试',
        dependsOn: [],
      },
      ...g.plan.nodes.filter((n) => n.review),
    ]
    const requirement = g.plan.requirement + '\n后续需求 ' + note
    ensure(requirement.length <= 2400, '累计需求超过 2400 字，请精简本轮说明。')
    return goalPlan.parse({ ...g.plan, requirement, nodes, repository: undefined, continuation: source })
  }
  ensure(base === g.base, '正式版本已变更，请核对基线后重新规划。')
  ensure(
    (g.status === 'blocked' || g.status === 'review') &&
      key &&
      g.nodes.some((n) => n.key === key && n.mode === 'write'),
    '请从已阻断或待复核的工程目标选择写入步骤。',
  )
  const changed = new Set(g.nodes.filter((n) => n.status !== 'passed' || n.review).map((n) => n.key))
  changed.add(key)
  for (let size = -1; size !== changed.size;) {
    size = changed.size
    for (const n of g.nodes) if (n.dependsOn.some((k) => changed.has(k))) changed.add(n.key)
  }
  for (const n of g.nodes) {
    if (!changed.has(n.key)) retained.push(passed(n))
    else if (n.mode === 'write' && n.dependsOn.every((k) => !changed.has(k))) {
      // A stopped round may have no new checkpoint. In that case the last
      // sealed input is still the starting point, never the unmodified base.
      const ref = evidence.candidate(g, n) ?? g.plan.continuation?.seeds.find((r) => r.key === n.key)
      if (ref) seeds.push(ref)
    }
  }
  return goalPlan.parse({ ...g.plan, continuation: source })
}
