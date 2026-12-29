import type { PlanningOrigin, ProposedStep } from '../../../packages/shared/planning.js'
import { matchSteps } from './planning-engine.js'
import type { z } from 'zod'
import {
  generalInput,
  type previewGeneral,
  type startGeneral,
  type decideGeneral,
  type GeneralPlan,
  type GeneralStep,
} from '../../../packages/shared/general.js'
import type { StaffProfile } from '../../../packages/shared/staff.js'
import { activeSql, ensure, sha, type Store } from '../store/index.js'
import { requireRunning } from './emergency.js'
import { bindModel, currentBudget } from './meter.js'
import { getIsolation } from './isolation.js'
import type { Offices } from './offices.js'
import { profiles, staffFor } from './staff.js'
import { planGeneral, type GeneralCandidate } from './general-plan.js'
import { delivery, growth, planDigest, readRound, type Scope, type RoundRecord } from './general-record.js'

type Preview = z.infer<typeof previewGeneral>
export const personKey = (p: StaffProfile) =>
  sha(
    JSON.stringify([
      p.id,
      p.version,
      p.provider,
      p.model,
      p.personality,
      p.tone,
      p.prompt,
      p.abilities,
      p.skills,
    ]),
  )
export function generalTask(s: Store, id: string) {
  return s.version >= 15 && !!s.one('SELECT 1 FROM general_rounds WHERE task_id=?', id)
}
export function checkTask(s: Store, w: string, id: string, r: RoundRecord) {
  const t = s.task(w, id),
    input = r.plan.input
  ensure(
    t.employeeId === r.plan.steps.at(-1)?.employeeId &&
      t.title === input.title &&
      t.details === input.details &&
      !t.currentRevisionId &&
      t.acceptanceJson === JSON.stringify(input.requirements),
    '工单与确认的要求不一致。',
  )
  return t
}
export class GeneralWorkflow {
  private readonly s: Store
  constructor(
    private readonly offices: Offices,
    private readonly enqueue: (w: string, id: string, step: GeneralStep) => string,
  ) {
    this.s = offices.store
  }
  candidates(w: string): GeneralCandidate[] {
    const experience = growth(this.s, w)
    return profiles(this.offices, w)
      .filter((p) => p.retiredAt === null)
      .map((profile) => ({
        profile,
        experience: Object.fromEntries(
          experience
            .filter((item) => item.employeeId === profile.id)
            .map((item) => [item.capability, item.count]),
        ),
        load: this.s.need<{ n: number }>(
          'SELECT count(*) n FROM runs WHERE employee_id=? AND status IN ' + activeSql,
          profile.id,
        ).n,
      }))
  }
  prepare(w: string, body: Preview, custom?: { origin: PlanningOrigin; steps: ProposedStep[] }) {
    const s = this.s,
      { taskId, expectedVersion, ...fields } = body,
      input = generalInput.parse(fields)
    ensure(s.office(w).status === 'active', '请先恢复办公室。')
    const generation = requireRunning(s)
    let round = 1,
      feedback = '',
      prior: string | null = null,
      priorFeedback: string | undefined
    if (taskId) {
      const t = s.task(w, taskId)
      ensure(
        t.version === expectedVersion &&
          ['cancelled', 'changes_requested'].includes(t.status) &&
          !s.one('SELECT 1 FROM runs WHERE task_id=? AND status IN ' + activeSql, taskId),
        '工单已变化，或还有未核对的运行。',
      )
      const previous = s.need<{ round: number }>(
        'SELECT round FROM general_rounds WHERE workspace_id=? AND task_id=? ORDER BY round DESC LIMIT 1',
        w,
        taskId,
      )
      const old = readRound(s, w, taskId, previous.round)
      checkTask(s, w, taskId, old)
      ensure(
        !!old.plan.planning === !!custom && old.plan.planning?.kind !== 'planner',
        '请从原工单的规划入口调整分工。',
      )
      ensure(
        input.title === t.title &&
          input.details === t.details &&
          input.format === old.plan.input.format &&
          JSON.stringify(input.requirements) === t.acceptanceJson,
        '返工须保留原需求、成果形式和验收条件。',
      )
      round = previous.round + 1
      const returned = s.one<{ round: number }>(
        "SELECT round FROM general_deliveries WHERE task_id=? AND decision='returned' ORDER BY round DESC LIMIT 1",
        taskId,
      )
      if (returned) {
        const d = delivery(s, readRound(s, w, taskId, returned.round))!
        prior = d.digest
        feedback = d.reason
        if (custom) priorFeedback = d.reason
      }
      if (custom) feedback = t.feedback
    }
    const all = this.candidates(w)
    const online = all.filter(({ profile: p }) => this.offices.providers.includes(p.provider))
    const available = online.length >= Math.max(1, input.size)
    const team = available ? online : all
    const steps = custom ? matchSteps(custom.steps, team) : planGeneral(input, team)
    const scope: Scope = {
      workspaceId: w,
      taskId: taskId ?? null,
      expectedVersion: expectedVersion ?? null,
      round,
      generation,
      budget: currentBudget(s, w).version,
      isolation: getIsolation(s, w).version,
      people: steps.map((p) => personKey(all.find((a) => a.profile.id === p.employeeId)!.profile)),
      feedback,
      prior,
      ...(priorFeedback !== undefined ? { priorFeedback } : {}),
    }
    const proposal = { input, steps, available, ...(custom ? { planning: custom.origin } : {}) }
    return { plan: { ...proposal, digest: planDigest(proposal, scope) }, scope }
  }
  preview(w: string, body: Preview): GeneralPlan {
    return this.prepare(w, body).plan
  }
  start(w: string, body: z.infer<typeof startGeneral>) {
    const s = this.s
    return s.command(w, 'general.start', body, () => {
      const { input, taskId, expectedVersion } = body
      const { plan, scope } = this.prepare(w, { ...input, taskId, expectedVersion })
      ensure(body.confirm && plan.digest === body.digest, '分工、任务或权限已变化，请重新预览。')
      return this.commit(w, plan, scope)
    }).data
  }
  // Called only inside the command transaction, immediately after recomputing the preview.
  commit(w: string, plan: GeneralPlan, scope: Scope) {
    const s = this.s,
      input = plan.input,
      taskId = scope.taskId
    ensure(plan.available, '当前可用的模型执行器不足，请调整人数或启用执行器。')
    const employeeId = plan.steps.at(-1)!.employeeId
    const id =
      taskId ?? this.offices.newTask(w, { employeeId, title: input.title, details: input.details }).id
    s.run(
      `UPDATE tasks SET employee_id=?,status='active',version=version+1,acceptance_json=?,updated_at=? WHERE workspace_id=? AND id=?`,
      employeeId,
      JSON.stringify(input.requirements),
      Date.now(),
      w,
      id,
    )
    s.run(
      'INSERT INTO general_rounds(workspace_id,task_id,round,plan_json,scope_json,digest,feedback,created_at) VALUES(?,?,?,?,?,?,?,?)',
      w,
      id,
      scope.round,
      JSON.stringify(plan),
      JSON.stringify(scope),
      plan.digest,
      scope.feedback,
      Date.now(),
    )
    plan.steps.forEach((step, slot) => {
      const p = staffFor(this.offices, w, step.employeeId)
      const run = this.enqueue(w, id, step)
      bindModel(s, w, run, p, { profileVersion: p.version })
      s.run(
        'INSERT INTO general_steps(workspace_id,task_id,round,slot,run_id,role,capability,depends_json) VALUES(?,?,?,?,?,?,?,?)',
        w,
        id,
        scope.round,
        slot,
        run,
        step.role,
        step.capability,
        JSON.stringify(step.dependsOn),
      )
    })
    s.event(
      w,
      'general.authorized',
      '已确认第 ' + scope.round + ' 轮分工，共 ' + plan.steps.length + ' 次模型调用。',
      id,
    )
    return { id }
  }
  decide(w: string, id: string, body: z.infer<typeof decideGeneral>) {
    const s = this.s
    const request = { ...body, taskId: id }
    return s.command(w, 'general.decide', request, () => {
      requireRunning(s)
      ensure(s.office(w).status !== 'archived', '请先恢复办公室。')
      const { round } = s.need<{ round: number }>(
        'SELECT round FROM general_rounds WHERE workspace_id=? AND task_id=? ORDER BY round DESC LIMIT 1',
        w,
        id,
      )
      const r = readRound(s, w, id, round),
        t = checkTask(s, w, id, r)
      const d = delivery(s, r)
      ensure(
        r.plan.planning?.kind !== 'planner' &&
          t.status === 'in_review' &&
          t.version === body.expectedVersion &&
          d?.decision === 'pending' &&
          d.digest === body.digest,
        '交付已变化，请核对当前版本。',
      )
      const accept = body.decision === 'accept'
      if (accept) {
        const required = r.plan.input.requirements
        ensure(
          body.confirmed.length === required.length && required.every((_, i) => body.confirmed.includes(i)),
          '请逐项确认验收条件。',
        )
      } else ensure(body.reason.trim() && !body.confirmed.length, '请填写退回意见。')
      const now = Date.now()
      s.run(
        'UPDATE general_deliveries SET decision=?,reason=?,confirmed_json=?,decided_at=? WHERE task_id=? AND round=?',
        accept ? 'accepted' : 'returned',
        body.reason,
        JSON.stringify(body.confirmed),
        now,
        id,
        round,
      )
      s.run(
        'UPDATE tasks SET status=?,version=version+1,feedback=?,accepted_by=?,updated_at=? WHERE id=?',
        accept ? 'accepted' : 'changes_requested',
        accept ? '' : body.reason,
        accept ? 'owner' : null,
        now,
        id,
      )
      s.event(
        w,
        accept ? 'task.accepted' : 'task.returned',
        accept ? '所有者已逐项验收本轮成果。' : '已退回，重新执行前请确认分工。',
        id,
      )
      return { id }
    }).data
  }
}
