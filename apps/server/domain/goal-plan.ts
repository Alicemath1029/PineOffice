import type { GoalPlan, GoalStep } from '../../../packages/shared/goals.js'
import { projectRequirements } from '../../../packages/shared/project.js'
import { permittedEngineeringPath } from '../checkout/engineering-snapshot.js'
import { projectConfig } from '../checkout/project.js'
import { ensure, sha } from '../store/index.js'
import type { Offices } from './offices.js'
import { getIsolation } from './isolation.js'
import { currentBudget } from './meter.js'
import { dutyFor, requireIndependentChecks, staffFor } from './staff.js'
import { requireRunning } from './emergency.js'

// The owner edits and approves the graph. No text returned by an executor
// can introduce nodes, tools or alternate completion criteria.
export function validateGraph(plan: GoalPlan) {
  const map = new Map(plan.nodes.map((step) => [step.key, step]))
  ensure(map.size === plan.nodes.length, '步骤编号不能重复。')
  const open = new Set<string>(),
    seen = new Set<string>()
  const visit = (step: GoalStep) => {
    ensure(!open.has(step.key), '步骤依赖形成环，不能执行。')
    if (seen.has(step.key)) return
    open.add(step.key)
    ensure(new Set(step.dependsOn).size === step.dependsOn.length, '前置步骤重复。')
    let writes = 0
    for (const key of step.dependsOn) {
      const parent = map.get(key)
      ensure(parent, '找不到前置步骤。')
      if (parent.mode === 'write') writes++
      visit(parent)
    }
    ensure(step.mode !== 'read' || writes <= 1, '只读步骤最多接收一个写入版本。')
    ensure(step.mode === 'sample' || step.sampleFix === undefined, '只有演练步骤可以指定修复方式。')
    if (step.writePaths)
      ensure(
        step.mode === 'write' && step.writePaths.every((p) => permittedEngineeringPath(p, step.writeScope)),
        '写入清单包含不受支持的路径或不符合步骤范围。',
      )
    ensure(!step.writeScope || step.mode === 'write', '只有写入步骤可以限定文件范围。')
    open.delete(step.key)
    seen.add(step.key)
  }
  for (const step of plan.nodes) visit(step)
  const writers = new Set(plan.nodes.filter((n) => n.mode === 'write').map((n) => n.employeeId))
  for (const node of plan.nodes.filter((n) => n.review)) {
    const source = map.get(node.dependsOn[0])
    ensure(
      node.mode === 'read' &&
        node.dependsOn.length === 1 &&
        source?.mode === 'write' &&
        isDelivery(plan, source),
      '独立审查必须只读并直接核对一份最终写入版本。',
    )
    ensure(!writers.has(node.employeeId), '独立审查人不能参与本轮写入。')
    ensure(!plan.nodes.some((n) => n.dependsOn.includes(node.key)), '独立审查后不可继续派生步骤。')
  }
}
export function isDelivery(plan: GoalPlan, step: GoalStep) {
  return (
    step.mode === 'sample' ||
    (step.mode === 'write' &&
      !plan.nodes.some((child) => child.mode === 'write' && child.dependsOn.includes(step.key)))
  )
}
export const writes = (plan: GoalPlan) => plan.nodes.some((step) => step.mode !== 'read')
export function scopeFor(o: Offices, w: string, plan: GoalPlan, base: string) {
  const s = o.store
  ensure(o.backend.kind === 'layerfs' && o.backend.versions, '研发目标需要 LayerFS 独立版本。')
  const root = o.root(w, plan.rootId, writes(plan))
  const cfg = projectConfig(s, w, root.id)
  const isolation = getIsolation(s, w)
  const budget = currentBudget(s, w)
  const sample = !!root.sample
  requireIndependentChecks(
    o,
    w,
    plan.nodes.filter((n) => n.mode === 'write').map((n) => n.employeeId),
  )
  ensure(
    !plan.nodes.some((n) => n.writeScope || n.writePaths) || (!sample && cfg.engineering),
    '分区写入仅适用于工程验收。',
  )
  if (plan.repository)
    ensure(
      plan.repository.rootId === plan.rootId && plan.repository.base === base && !sample,
      '仓库索引对应的项目或基线已改变，请重新规划。',
    )
  if (!sample && writes(plan) && cfg.engineering) {
    ensure(
      s.version >= 15 && cfg.enabled && isolation.ai === 'container',
      '工程写入须在隔离设置中启用容器处理模型任务。',
    )
    const final = plan.nodes.filter((n) => isDelivery(plan, n))
    ensure(
      final.length === 1 && plan.nodes.some((n) => n.review && n.dependsOn[0] === final[0].key),
      '工程写入必须合成一个最终版本并安排独立审查。',
    )
    ensure(
      plan.limits.attempts >= plan.nodes.length - (plan.continuation?.retained.length ?? 0),
      '目标尝试次数不足以完成全部工程步骤。',
    )
  } else if (!sample && writes(plan))
    ensure(
      cfg.enabled && cfg.pages.length && !cfg.build && !cfg.test && !cfg.renderScripts,
      '请配置工程容器验收，或对静态项目开启页面验收并关闭构建、测试和页面脚本。',
    )
  const staff = plan.nodes.map((step) => {
    const person = staffFor(o, w, step.employeeId)
    ensure(!person.retiredAt, '员工已离职。')
    ensure((step.mode === 'sample') === sample, '演练和项目任务不能混用。')
    if (!sample) {
      ensure(o.providers.includes(person.provider), '所选执行器当前不可用。')
      ensure(
        person.tools.includes('read') && (step.mode === 'read' || person.tools.includes('write')),
        '员工未获得所需的读写权限。',
      )
    }
    return { id: person.id, version: person.version, provider: person.provider, model: person.model }
  })
  return {
    policy: 'pine-goals/1',
    workspace: w,
    rootId: root.id,
    identity: root.identity,
    base,
    emergencyVersion: requireRunning(s),
    budgetVersion: budget.version,
    budget,
    sample,
    staff,
    project: cfg,
    isolation,
    duties: [dutyFor(o, w, 'test').id, dutyFor(o, w, 'delivery').id],
    checks: sample
      ? ['desktop', 'mobile']
      : writes(plan)
        ? ['snapshot', ...projectRequirements(cfg)]
        : ['answer'],
  }
}
export type GoalScope = ReturnType<typeof scopeFor>
export const planDigest = (id: string, generation: number, plan: GoalPlan, scope: GoalScope) =>
  sha(JSON.stringify([id, generation, plan, scope]))
