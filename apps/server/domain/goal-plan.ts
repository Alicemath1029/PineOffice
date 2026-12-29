import type { GoalPlan, GoalStep } from '../../../packages/shared/goals.js'
import { projectRequirements } from '../../../packages/shared/project.js'
import { projectConfig } from '../checkout/project.js'
import { ensure, sha } from '../store/index.js'
import type { Offices } from './offices.js'
import { getIsolation } from './isolation.js'
import { currentBudget } from './meter.js'
import { dutyFor, staffFor } from './staff.js'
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
    open.delete(step.key)
    seen.add(step.key)
  }
  for (const step of plan.nodes) visit(step)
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
  if (!sample && writes(plan))
    ensure(
      cfg.enabled && cfg.pages.length && !cfg.build && !cfg.test && !cfg.renderScripts,
      '自动写入仅支持已开启页面验收的静态项目，请关闭构建、测试和页面脚本。',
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
