import { isDeepStrictEqual } from 'node:util'
import type { GeneralInput, GeneralPlan } from '../../../packages/shared/general.js'
import type {
  PlanningBrief,
  PlanningOrigin,
  PlanningPreview,
  PlanningQuery,
  PlanningResult,
  PlanningStart,
  Proposal,
  ProposedStep,
} from '../../../packages/shared/planning.js'
import { ensure, Problem, sha, type Store } from '../store/index.js'
import { requireRunning } from './emergency.js'
import { checkTask } from './general.js'
import { delivery, readRound, type Scope } from './general-record.js'
import { scopeFor, validateGraph } from './goal-plan.js'
import { checkBudget, usageReport } from './meter.js'
import { pendingAdjustment } from './planning-adjustment.js'
import { goalFromProposal, localProposal, parseProposal } from './planning-engine.js'
import type { Scheduler } from './scheduler.js'

type Material = { digest: string; text: string }
type Source = {
  proposal: Proposal
  source: PlanningPreview['source']
  handoff?: Material
  revision?: GeneralInput
  supplement?: string
}
type Prepared = { view: PlanningPreview; scope?: Scope }

const planner: ProposedStep = {
  role: '任务规划人',
  instruction: '只提出计划或澄清问题，等待所有者核对。',
  capability: 'planning',
  dependsOn: [],
}

function estimate(s: Store, w: string, plan: GeneralPlan): PlanningPreview['estimate'] {
  const history = usageReport(s, w).rows
  const samples = new Set<string>()
  let tokens = 0,
    dollars = 0,
    priced = true
  for (const step of plan.steps) {
    const rows = history
      .filter(
        (r) =>
          r.provider === step.provider &&
          r.model === step.model &&
          r.status === 'completed' &&
          (r.reported || r.reconciliation),
      )
      .slice(0, 10)
    if (!rows.length) return
    for (const row of rows) {
      samples.add(row.runId)
      const usage = row.reconciliation ?? row
      tokens += (usage.input + usage.output) / rows.length
      if (usage.costUsd == null) priced = false
      else dollars += usage.costUsd / rows.length
    }
  }
  return {
    samples: samples.size,
    tokens: Math.ceil(tokens),
    ...(priced ? { dollars: Number(dollars.toFixed(6)) } : {}),
  }
}

// Only trusted server records can supply an earlier plan or accepted material.
// The caller can select a project for the next stage, never replace the text.
function sourceFor(s: Store, w: string, q: PlanningQuery): Source {
  const { brief, sourceId: id, sourceVersion, sourceDigest, supplement } = q
  if (!id) {
    ensure(sourceVersion === undefined && !sourceDigest && !supplement, '规划来源不完整。')
    return { source: 'local', proposal: localProposal(brief) }
  }
  ensure(!q.useModel && sourceVersion !== undefined, '请重新打开来源工单。')
  const task = s.task(w, id)
  ensure(task.version === sourceVersion, '来源工单已更新，请重新打开。')
  const { round } = s.need<{ round: number }>(
    'SELECT max(round) AS round FROM general_rounds WHERE workspace_id=? AND task_id=? GROUP BY task_id',
    w,
    id,
  )
  const old = readRound(s, w, id, round)
  checkTask(s, w, id, old)
  const origin = old.plan.planning
  ensure(origin, '该工单没有规划记录。')
  const retry = origin.kind === 'work' && ['cancelled', 'changes_requested'].includes(task.status)
  const authorized = { ...origin.brief, rootId: brief.rootId, ...(retry ? { size: brief.size } : {}) }
  ensure(
    isDeepStrictEqual(authorized, { ...brief, rootId: brief.rootId }),
    '原始需求或标准已变化，请重新规划。',
  )
  if (retry) {
    ensure(!sourceDigest && origin.proposal, '不能将退回或中止的结果用作交付。')
    const change = pendingAdjustment(old)
    const notes = [origin.supplement, supplement].filter(Boolean).join('\n')
    ensure(notes.length <= 4000, '补充材料累计超过 4000 字，请新建计划。')
    let proposal = origin.proposal
    if (change?.steps && (!brief.size || brief.size === change.steps.length)) {
      proposal = { ...proposal, steps: change.steps }
    } else if (brief.size && brief.size !== proposal.steps.length) {
      const fresh = localProposal({ ...brief, route: proposal.route })
      proposal = { ...proposal, steps: fresh.steps }
    }
    if (change?.request === 'clarify' && !supplement) proposal = { ...proposal, questions: [change.reason] }
    return { source: 'revision', proposal, revision: old.plan.input, supplement: notes }
  }
  ensure(!supplement, '如需修改原始材料，请重新规划。')
  const d = delivery(s, old)
  ensure(d && sourceDigest === d.digest, '请核对来源交付版本。')
  if (origin.kind === 'planner') {
    ensure(task.status === 'answered' && d.decision === 'pending', '规划尚未完成。')
    return { source: 'model', proposal: parseProposal(d.text, brief) }
  }
  ensure(
    origin.proposal?.route === 'mixed' && task.status === 'accepted' && d.decision === 'accepted',
    '仅已验收的复合方案可继续研发。',
  )
  return {
    source: 'handoff',
    supplement: origin.supplement,
    proposal: origin.proposal,
    handoff: { text: d.text, digest: d.digest },
  }
}

const nameFor = (q: PlanningQuery) =>
  q.sourceDigest ? 'general.planning/' + q.sourceDigest : 'general.planning'

function inputFor(brief: PlanningBrief, proposal: Proposal, model: boolean): GeneralInput {
  const details = [brief.request, brief.context].filter(Boolean).join('\n\n')
  return model
    ? {
        title: '规划 · ' + proposal.title,
        details,
        format: 'plan',
        size: 1,
        requirements: ['返回可核对的分工或澄清问题，不启动后续任务。'],
      }
    : {
        title: proposal.title,
        details,
        format: proposal.format,
        size: brief.size,
        requirements: proposal.requirements,
      }
}

export class Planning {
  constructor(
    private queue: Scheduler,
    private remote: boolean,
  ) {}
  private prepare(w: string, q: PlanningQuery): Prepared {
    const { s, offices, general } = this.queue
    const generation = requireRunning(s)
    ensure(s.office(w).status === 'active', '请先恢复办公室。')
    const { brief, sourceId, sourceDigest, sourceVersion } = q
    const { proposal, source, revision, handoff, supplement } = sourceFor(s, w, q)
    const action = q.useModel
      ? 'model'
      : proposal.questions.length
        ? 'ask'
        : handoff || proposal.route === 'read' || proposal.route === 'write'
          ? 'goal'
          : 'text'
    const view: PlanningPreview = { action, source, proposal, calls: 0, digest: '' }
    let scope: Scope | undefined
    let goalScope
    const context = [brief.context, supplement].filter(Boolean).join('\n')
    if (
      action === 'text' &&
      proposal.route === 'mixed' &&
      [brief.request, context].filter(Boolean).join('\n').length > 2400
    )
      view.block = '复合任务的研发需求和材料合计不能超过 2400 字符，请精简材料后重新规划。'
    if (sourceDigest && !(this.remote && action === 'goal')) {
      const linked = s.one<{ resultJson: string }>(
        'SELECT result_json FROM commands WHERE workspace_id=? AND name=?',
        w,
        nameFor(q),
      )
      if (linked) {
        view.linked = JSON.parse(linked.resultJson)
        view.block = '已经根据这份成果创建过后续任务。'
      }
    }
    if (!view.block && action === 'goal') {
      if (this.remote || !offices.backend.versions)
        view.block = '创建研发草稿需要在本机 LayerFS 工作室由所有者操作。'
      else if (!brief.rootId) view.block = '请先选择已授权的普通项目。'
      else
        try {
          const team = general
            .candidates(w)
            .filter(({ profile: p }) => offices.providers.includes(p.provider))
          const goal = goalFromProposal({ ...brief, context }, proposal, team, handoff)
          validateGraph(goal)
          // Saving reads the real project head. Its distinct approval binds
          // that base and rechecks the scope before any model may run.
          goalScope = scopeFor(offices, w, goal, '')
          view.goal = goal
          view.calls = goal.nodes.length
        } catch (e) {
          if (!(e instanceof Problem)) throw e
          view.block = e.message
        }
    } else if (!view.block && (action === 'model' || action === 'text')) {
      const origin: PlanningOrigin =
        action === 'model'
          ? { kind: 'planner', brief }
          : {
              kind: 'work',
              brief,
              proposal,
              ...(sourceId ? { sourceId, sourceDigest } : {}),
              ...(supplement ? { supplement } : {}),
            }
      const input = revision
        ? { ...revision, size: brief.size, taskId: sourceId, expectedVersion: sourceVersion }
        : inputFor(brief, proposal, action === 'model')
      const prepared = general.prepare(w, input, {
        origin,
        steps: action === 'model' ? [planner] : proposal.steps,
      })
      scope = prepared.scope
      view.text = prepared.plan
      view.calls = view.text.steps.length
      view.estimate = estimate(s, w, view.text)
      if (!view.text.available) view.block = '当前可用的模型执行器不足，仍可预览计划。'
      else
        try {
          checkBudget(s, w, true, view.calls)
        } catch (e) {
          if (!(e instanceof Problem)) throw e
          view.block = e.message
        }
    }
    view.digest = sha(JSON.stringify(['planning/1', w, generation, q, view, goalScope]))
    return { view, scope }
  }
  preview(w: string, q: PlanningQuery) {
    return this.prepare(w, q).view
  }
  async start(w: string, body: PlanningStart): Promise<PlanningResult> {
    const { s, goals, general } = this.queue
    const { commandId, digest, confirm, ...q } = body
    ensure(commandId, '缺少请求编号。')
    const name = nameFor(q)
    const previous = s.replay<PlanningResult>(w, name, body)
    if (previous) {
      ensure(!this.remote || previous.kind !== 'goal', '只能在本机核对研发草稿。')
      return previous
    }
    const checked = () => {
      const result = this.prepare(w, q)
      const { view } = result
      ensure(confirm && view.digest === digest, '计划、来源或授权范围已变化，请重新预览。')
      ensure(!view.block, view.block ?? '当前计划不可执行。')
      ensure(view.action !== 'ask', '请先补充信息。')
      return result
    }
    const first = checked()
    const base = first.view.goal ? await goals.head(w, first.view.goal) : undefined
    const command = s.command<PlanningResult>(w, name, body, () => {
      const { view, scope } = base === undefined ? first : checked()
      if (view.action === 'goal') {
        ensure(!this.remote && view.goal && base, '只能在本机确认研发草稿。')
        const { id } = goals.newDraft(w, view.goal, base)
        s.event(w, 'planning.draft', '已建立待授权的研发目标草稿。', q.sourceId)
        return { id, kind: 'goal' }
      }
      ensure(view.text && scope && view.text.available, '当前分工无法执行。')
      const { id } = general.commit(w, view.text, scope)
      s.event(
        w,
        'planning.confirmed',
        view.action === 'model' ? '仅授权一次模型规划。' : '已确认当前计划和调用范围。',
        id,
      )
      return { id, kind: 'task' }
    })
    if (!command.replay) this.queue.kick()
    return command.data
  }
}
