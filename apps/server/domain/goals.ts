import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import type {
  createGoal,
  previewContinuation,
  continueGoal,
  changeGoal,
  replanGoal,
  approveGoal,
  completeGoal,
  GoalPlan,
} from '../../../packages/shared/goals.js'
import { ensure, uid, activeSql } from '../store/index.js'
import { requireRunning } from './emergency.js'
import { writes, scopeFor, planDigest, validateGraph } from './goal-plan.js'
import { continuationPlan } from './goal-continuation.js'
import { GoalStore } from './goal-store.js'
import { Orchestrator } from './orchestrator.js'
import type { Scheduler } from './scheduler.js'

export class Goals extends GoalStore {
  readonly orchestrator: Orchestrator
  constructor(private queue: Scheduler) {
    super(queue.s, (job) => queue.learning.finish(job, false))
    this.orchestrator = new Orchestrator(queue, this)
    this.s.listeners.add((event) => {
      if (event.type === 'goal.stopping' && event.runId)
        void queue.control
          .interrupt(this.s.job(event.workspaceId, event.runId))
          .catch(queue.control.onFault)
    })
  }
  private checked(w: string, id: string, version: number) {
    const row = this.row(w, id)
    ensure(
      row.version === version && !['completed', 'cancelled'].includes(row.status),
      '目标已变化或已经结束。',
    )
    return row
  }
  async head(w: string, plan: GoalPlan) {
    const { info } = await this.queue.offices.inspect(w, plan.rootId, writes(plan))
    return info.base
  }
  async save(w: string, input: z.infer<typeof createGoal> | z.infer<typeof replanGoal>, target?: string) {
    const s = this.s,
      plan = input.plan,
      name = target ? 'goal.replan/' + target : 'goal.create'
    const previous = s.replay<{ id: string }>(w, name, input)
    if (previous) return previous
    const epoch = requireRunning(s)
    validateGraph(plan)
    if (target) this.checked(w, target, (input as z.infer<typeof replanGoal>).expectedVersion)
    const original = target ? this.current(w, target) : undefined
    const prev = original?.plan
    if (plan.continuation || prev?.continuation) {
      ensure(original?.status === 'draft', '已执行的续作须先生成返工或继续开发草案。')
      ensure(
        prev && isDeepStrictEqual({ ...prev, limits: plan.limits }, plan),
        '续作只能调整预算，引用须由控制面生成。',
      )
    }
    if (plan.repository) {
      ensure(
        prev &&
          prev.rootId === plan.rootId &&
          prev.requirement === plan.requirement &&
          isDeepStrictEqual(prev.repository, plan.repository),
        '手工计划不能指定或替换仓库索引，需求变更请重新规划。',
      )
    }
    const base = await this.head(w, plan)
    const result = s.command(w, name, input, () => {
      requireRunning(s, epoch)
      ensure(s.office(w).status === 'active', '请先恢复办公室。')
      return this.saveDraft(
        w,
        plan,
        base,
        target,
        'expectedVersion' in input ? input.expectedVersion : undefined,
      )
    })
    this.queue.kick()
    return result.data
  }
  // Reuse the same graph and scope checks for an owner-confirmed planner draft.
  // Never grant execution authority from a planner request.
  newDraft(w: string, plan: GoalPlan, base: string) {
    validateGraph(plan)
    ensure(!plan.continuation, '新目标不能指定续作引用。')
    return this.saveDraft(w, plan, base)
  }
  private assertSettled(id: string) {
    ensure(
      !this.s.one(
        `SELECT 1 FROM goal_attempts a JOIN goal_jobs j ON j.attempt_id=a.run_id JOIN runs r ON r.id=j.run_id
        WHERE a.goal_id=? AND (r.status IN ${activeSql} OR r.followup IS NOT NULL)`,
        id,
      ),
      '请先等待旧计划停止并核对未知运行。',
    )
  }
  private prepare(w: string, id: string, input: z.infer<typeof previewContinuation>, base: string) {
    const g = this.current(w, id)
    ensure(
      g.version === input.expectedVersion && this.s.office(w).status === 'active',
      '目标已变更或办公室已暂停。',
    )
    this.orchestrator.assertProject(g)
    this.assertSettled(id)
    const evidence = this.orchestrator.evidence
    const plan = continuationPlan(g, input, base, evidence)
    validateGraph(plan)
    const scope = scopeFor(this.queue.offices, w, plan, base)
    evidence.validateContinuation({ ...g, generation: g.generation + 1, scope, plan, base })
    return { plan, digest: planDigest(id, g.generation + 1, plan, scope) }
  }
  async preview(w: string, id: string, input: z.infer<typeof previewContinuation>) {
    const base = await this.head(w, this.current(w, id).plan)
    return this.prepare(w, id, input, base)
  }
  async continue(w: string, id: string, input: z.infer<typeof continueGoal>) {
    const name = 'goal.continue/' + id,
      s = this.s
    const prior = s.replay<{ id: string }>(w, name, input)
    if (prior) return prior
    const epoch = requireRunning(s)
    const base = await this.head(w, this.current(w, id).plan)
    return s.command(w, name, input, () => {
      requireRunning(s, epoch)
      const { plan, digest } = this.prepare(w, id, input, base)
      ensure(input.confirmed && input.digest === digest, '续作计划或授权范围已变化，请重新预览。')
      return this.saveDraft(w, plan, base, id, input.expectedVersion, true)
    }).data
  }
  private saveDraft(
    w: string,
    plan: GoalPlan,
    base: string,
    target?: string,
    expectedVersion?: number,
    continuing = false,
  ) {
    const s = this.s
    const scope = scopeFor(this.queue.offices, w, plan, base)
    const now = Date.now(),
      id = target ?? uid()
    let generation = 1
    if (target) {
      ensure(expectedVersion !== undefined, '缺少原目标版本。')
      const old = continuing ? this.row(w, id) : this.checked(w, id, expectedVersion)
      ensure(old.version === expectedVersion, '目标版本已变更。')
      if (!continuing) this.halt(old, '计划已被下一代取代。', 'cancelled')
      generation = old.generation + 1
      s.run("UPDATE goals SET generation=?,status='draft',reason='' WHERE id=?", generation, id)
    } else {
      s.run(
        "INSERT INTO goals(id,workspace_id,generation,status,created_at,updated_at) VALUES(?,?,1,'draft',?,?)",
        id,
        w,
        now,
        now,
      )
    }
    s.run(
      'INSERT INTO goal_plans(goal_id,generation,plan_json,scope_json,digest) VALUES(?,?,?,?,?)',
      id,
      generation,
      JSON.stringify(plan),
      JSON.stringify(scope),
      planDigest(id, generation, plan, scope),
    )
    for (const step of plan.nodes) {
      const ref = plan.continuation?.retained.find((r) => r.key === step.key)
      s.run(
        `INSERT INTO goal_nodes(goal_id,generation,node_key,status,reason,run_id,revision_id,output_digest)
        VALUES(?,?,?,?,?,?,?,?)`,
        id,
        generation,
        step.key,
        ref ? 'passed' : 'waiting',
        ref ? '复用已核验的上游成果。' : '等待所有者授权。',
        ref?.runId ?? null,
        ref?.revisionId ?? null,
        ref?.digest ?? null,
      )
    }
    this.log(
      { id, generation, workspaceId: w },
      '已保存第 ' + generation + ' 版计划 · ' + plan.title,
      'draft',
    )
    return { id }
  }
  async approve(w: string, id: string, input: z.infer<typeof approveGoal>) {
    const s = this.s,
      name = 'goal.approve/' + id
    const prior = s.replay<{ id: string }>(w, name, input)
    if (prior) return prior
    this.checked(w, id, input.expectedVersion)
    const base = await this.head(w, this.current(w, id).plan)
    const result = s.command(w, name, input, () => {
      this.checked(w, id, input.expectedVersion)
      const g = this.current(w, id)
      ensure(
        input.confirmed && g.status === 'draft' && s.office(w).status === 'active',
        '只能确认待授权的计划。',
      )
      const scope = scopeFor(this.queue.offices, w, g.plan, base)
      ensure(
        g.digest === input.digest && g.digest === planDigest(id, g.generation, g.plan, scope),
        '计划、基线或权限已变化，请重新规划。',
      )
      this.assertSettled(id)
      this.orchestrator.assertProject(g)
      this.orchestrator.evidence.validateContinuation(g)
      const now = Date.now()
      ensure(
        s.run(
          `UPDATE goal_plans SET approved_at=?,expires_at=?,command_id=?
        WHERE goal_id=? AND generation=? AND approved_at IS NULL`,
          now,
          now + g.plan.limits.minutes * 60000,
          input.commandId,
          id,
          g.generation,
        ).changes === 1,
        '本计划已授权。',
      )
      for (const node of g.nodes.filter((n) => n.status !== 'passed'))
        s.run(
          'UPDATE goal_nodes SET status=?,reason=? WHERE goal_id=? AND generation=? AND node_key=?',
          node.dependsOn.length ? 'waiting' : 'ready',
          node.dependsOn.length ? '等待前置步骤通过。' : '等待调度。',
          id,
          g.generation,
          node.key,
        )
      this.log(g, '所有者确认第 ' + g.generation + ' 版计划 · ' + g.digest.slice(0, 12), 'running')
      return { id }
    })
    this.queue.kick()
    return result.data
  }
  cancel(w: string, id: string, input: z.infer<typeof changeGoal>) {
    const result = this.s.command(w, 'goal.cancel/' + id, input, () => {
      const g = this.checked(w, id, input.expectedVersion)
      this.halt(g, '所有者已停止该目标。', 'cancelled')
      return { id }
    })
    this.queue.kick()
    return result.data
  }
  async complete(w: string, id: string, input: z.infer<typeof completeGoal>) {
    const s = this.s,
      name = 'goal.complete/' + id
    const prior = s.replay<{ id: string }>(w, name, input)
    if (prior) return prior
    const base = await this.head(w, this.current(w, id).plan)
    return s.command(w, name, input, () => {
      this.checked(w, id, input.expectedVersion)
      const g = this.current(w, id)
      ensure(
        g.status === 'review' && input.confirmed && s.office(w).status === 'active',
        '目标尚未进入复核。',
      )
      ensure(g.base === base, '正式版本已变化，请重新确认目标基线。')
      this.orchestrator.assertScope(g)
      for (const node of g.nodes) {
        this.orchestrator.evidence.output(g, node)
        if (node.delivery) ensure(s.task(w, node.taskId!).status === 'accepted', '请先验收所有交付工单。')
      }
      this.log(g, '所有者已核对完成条件，目标结束。未自动发布。', 'completed')
      return { id }
    }).data
  }
}
