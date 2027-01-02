import { useEffect, useState } from 'react'
import {
  ArrowClockwiseIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  PlusIcon,
  ShieldCheckIcon,
  TargetIcon,
} from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import type { Goal, GoalGeneration, GoalNode, GoalStatus } from '../../../packages/shared/goals.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import { client, useAction, useStudio } from './client.js'
import { Avatar, Modal, Warning } from './ui.js'
import { GoalEditor } from './goal-editor.js'
import {
  ContinuationActions,
  ContinuationEditor,
  RoundSummary,
  StepOrigin,
  type NextRound,
} from './goal-continuation.js'
import { GoalComparison, GoalMetrics } from './goal-metrics.js'
import { GoalReport } from './goal-report.js'
import { EngineeringSummary, RepositoryDetails, writeScopeLabel } from './engineering.js'
import './goals.css'

const status: Record<GoalStatus, string> = {
  draft: '待授权',
  running: '执行中',
  blocked: '需人工处理',
  review: '待复核',
  cancelled: '已取消',
  completed: '已完成',
}
const nodeStatus: Record<GoalNode['status'], string> = {
  waiting: '等待依赖',
  ready: '可开始',
  running: '执行中',
  passed: '已通过',
  blocked: '需处理',
  cancelled: '已取消',
}
const modes = { sample: '本地演练', read: '只读分析', write: '修改副本' }
const when = (at: number) =>
  new Date(at).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
type ViewProps = { s: Snapshot; open: (id: string) => void }
type Details = ViewProps & { g: GoalGeneration }
const mayEdit = (goal: Goal) =>
  !goal.plan.continuation || (goal.status === 'draft' && goal.approvedAt === null)

function Steps({ s, g, open, current }: Details & { current?: GoalStatus }) {
  return (
    <section>
      <div className="goal-heading">
        <h3 className="grow">执行步骤</h3>
        <span className="sub">
          已通过 {g.nodes.filter((n) => n.status === 'passed').length} / {g.nodes.length}
        </span>
      </div>
      <ol className="goal-path">
        {g.nodes.map((n, i) => {
          const member = [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === n.employeeId)
          const staff = s.staff?.find((p) => p.id === n.employeeId)
          const run = s.runs.find((r) => r.id === n.runId)
          const provider = run?.provider
          const waiting = run?.status === 'waiting_approval'
          const task = s.tasks.find((t) => t.id === n.taskId)
          const revision = s.revisions.find((r) => r.id === n.revisionId)
          const round = g.plan.continuation
          const retained = round?.retained.some((item) => item.key === n.key)
          const repair = round?.kind === 'repair' && round.seeds.some((item) => item.key === n.key)
          const reworks = n.attempts - 1 + Number(repair)
          const accepted = task?.status === 'accepted' && task.currentRevisionId === n.revisionId
          return (
            <li key={n.key}>
              <span className={'goal-index ' + n.status}>
                {n.status === 'passed' ? <CheckCircleIcon weight="fill" /> : i + 1}
              </span>
              <div className="stack tight">
                <div className="goal-heading">
                  <strong className="grow">{n.title}</strong>
                  <span className={'goal-status ' + n.status}>
                    {accepted
                      ? '已验收'
                      : current === 'draft'
                        ? retained
                          ? '已保留'
                          : '待授权'
                        : waiting
                          ? '待审批'
                          : nodeStatus[n.status]}
                  </span>
                </div>
                <div className="goal-heading sub">
                  {member && <Avatar p={member} size={23} />}
                  <span>
                    {member?.name ?? '成员不可用'} · {n.review ? '独立审查' : modes[n.mode]}
                    {n.mode !== 'sample' &&
                      (provider
                        ? ' · ' + providerLabel[provider]
                        : current === 'draft' && staff
                          ? ' · 当前配置 ' + providerLabel[staff.provider]
                          : '')}
                  </span>
                  {n.attempts > 0 && (
                    <span>
                      尝试 {n.attempts} 次{reworks > 0 ? ' · 返工 ' + reworks + ' 次' : ''}
                    </span>
                  )}
                </div>
                {!!n.dependsOn.length && (
                  <div className="sub">
                    依赖第{' '}
                    {n.dependsOn.map((key) => g.nodes.findIndex((prev) => prev.key === key) + 1).join('、')}{' '}
                    步
                  </div>
                )}
                {n.mode === 'sample' && n.sampleFix === false && <small>首轮使用不完整修复</small>}
                {round && <StepOrigin round={round} step={n.key} />}
                {n.mode === 'write' && (
                  <small>
                    {g.engineering && '写入范围 · ' + writeScopeLabel(n.writeScope) + ' · '}
                    {n.writePaths && '限定路径 · ' + n.writePaths.join('、') + ' · '}
                    {n.delivery ? '交付版本 · 需人工验收' : '中间版本 · 供后续步骤使用'}
                  </small>
                )}
                {n.review && <small>只读核对最终交付。审查通过后仍需人工验收。</small>}
                {n.reason && current !== 'draft' && (
                  <p className={n.status === 'blocked' ? 'goal-reason' : 'sub'}>{n.reason}</p>
                )}
                {n.outputDigest && (
                  <details>
                    <summary className="sub">
                      {revision?.checkpointId
                        ? '检查点 ' + revision.checkpointId.slice(0, 12)
                        : '输出摘要 ' + n.outputDigest.slice(0, 12)}
                    </summary>
                    {revision?.checkpointId && (
                      <p>
                        检查点 <code>{revision.checkpointId}</code>
                      </p>
                    )}
                    <p>
                      输出摘要 <code>{n.outputDigest}</code>
                    </p>
                  </details>
                )}
                {task && (
                  <button className="link" onClick={() => open(task.id)}>
                    {current === 'review' &&
                    n.delivery &&
                    !accepted &&
                    task.status === 'in_review' &&
                    task.currentRevisionId === n.revisionId
                      ? '复核交付'
                      : waiting
                        ? '查看审批'
                        : n.review && task.status === 'answered'
                          ? '查看审查结论'
                          : '查看工单'}
                    <ArrowRightIcon />
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function Plan({ g, s }: Pick<Details, 's' | 'g'>) {
  const { plan, checks, usage } = g
  const { limits } = plan
  const sample = plan.nodes.every((n) => n.mode === 'sample')
  return (
    <section className="stack">
      <RoundSummary plan={plan} />
      <div className="goal-info">
        <h3>原始需求</h3>
        <p>{plan.requirement}</p>
        <h3>完成标准</h3>
        <p>{plan.criteria}</p>
        {plan.constraints && (
          <>
            <h3>约束条件</h3>
            <p>{plan.constraints}</p>
          </>
        )}
      </div>
      <GoalMetrics g={g} />
      <div className="goal-budget">
        <h3>执行预算</h3>
        <div className="goal-usage">
          <div>
            <small>已用尝试</small>
            <strong>
              {usage.attempts} / {limits.attempts} 次
            </strong>
          </div>
          <div>
            <small>单步返工上限</small>
            <strong>{limits.reworks} 次</strong>
          </div>
          <div>
            <small>最多并行</small>
            <strong>{limits.parallel} 步</strong>
          </div>
          <div>
            <small>总时长</small>
            <strong>{limits.minutes} 分钟</strong>
          </div>
          {!sample && (
            <>
              <div>
                <small>已用 Token</small>
                <strong>
                  {usage.tokens.toLocaleString()} / {limits.tokens.toLocaleString()}
                </strong>
              </div>
              <div>
                <small>已记录费用（美元）</small>
                <strong>
                  {usage.dollars.toFixed(4)} / {limits.dollars || '未另设上限'}
                </strong>
              </div>
            </>
          )}
        </div>
        {!sample && (
          <small>
            模型调用 {usage.calls} 次 · 用量待核对 {usage.unknown} 次
            {usage.calls > 0 && !limits.dollars && '。合计不含未回报的费用。'}
          </small>
        )}
        {g.expiresAt && <small>授权截止 {when(g.expiresAt)}</small>}
      </div>
      <div className="stack tight">
        <h3>执行范围</h3>
        <div className="sub">
          {s.roots.find((r) => r.id === plan.rootId)?.name ?? '仓库已断开'} · 基线 {g.base.slice(0, 12)}
        </div>
        {plan.repository && <RepositoryDetails repository={plan.repository} />}
        {g.engineering && plan.nodes.some((step) => step.mode === 'write') && (
          <EngineeringSummary config={g.engineering} showChecks={false} />
        )}
        <p className="sub">
          {checks.length
            ? '自动检查 · ' +
              checks
                .map((check) => (check === 'answer' ? '只读分析结果' : projectCaseLabel(check)))
                .join('、')
            : '只读分析，结果需人工复核。'}
        </p>
        <details className="sub">
          <summary>计划摘要 · {g.digest.slice(0, 12)}</summary>
          <p>完整基线</p>
          <code>{g.base}</code>
          <p>完整计划摘要</p>
          <code>{g.digest}</code>
          {g.approvedAt && <p>授权于 {when(g.approvedAt)}</p>}
        </details>
      </div>
    </section>
  )
}

function GoalActions({
  s,
  goal,
  halted,
  edit,
  refresh,
}: {
  s: Snapshot
  goal: Goal
  halted?: boolean
  edit: () => void
  refresh: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [cancelling, cancel] = useState(false)
  const { act, error, busy } = useAction()
  const { plan, id, version, digest } = goal
  const draft = goal.status === 'draft'
  const review = goal.status === 'review'
  const changed =
    review &&
    goal.nodes.some((n) => {
      const task = s.tasks.find((t) => t.id === n.taskId)
      if (!task) return true
      if (n.mode === 'read') return task.status !== 'answered'
      return task.currentRevisionId !== n.revisionId || !['in_review', 'accepted'].includes(task.status)
    })
  const pending = goal.nodes.filter(
    (n) =>
      n.delivery &&
      !s.tasks.some(
        (t) => t.id === n.taskId && t.currentRevisionId === n.revisionId && t.status === 'accepted',
      ),
  )
  const sample = plan.nodes.every((n) => n.mode === 'sample')
  const locked = halted || s.workspace.status !== 'active'
  const submit = (action: 'approve' | 'cancel' | 'complete') =>
    void act(async () => {
      await client.command('/goals/' + id + '/' + action, {
        expectedVersion: version,
        ...(action === 'approve'
          ? { digest, confirmed: true }
          : action === 'complete'
            ? { confirmed: true }
            : {}),
      })
      refresh()
    })
  if (goal.status === 'completed' || goal.status === 'cancelled') return null
  return (
    <div className="stack tight goal-actions">
      <Warning text={error} />
      {cancelling ? (
        <>
          <p>确认取消目标并停止后续步骤？已生成的工单和版本会保留，取消后不能继续此目标。</p>
          <div className="repo-tools">
            <button className="danger" disabled={busy} onClick={() => submit('cancel')}>
              确认取消目标
            </button>
            <button className="secondary" disabled={busy} onClick={() => cancel(false)}>
              返回
            </button>
          </div>
        </>
      ) : (
        <>
          {locked && (
            <Warning text={halted ? '全局锁定或状态未确认，暂不能授权。' : '办公室未启用，暂不能授权。'} />
          )}
          {draft && (
            <>
              {goal.engineering && goal.plan.nodes.some((step) => step.mode === 'write') && (
                <p className="hint">
                  请在工单中审批容器试写的文件。每次修改都在固定镜像内断网验收，最终版本另由未参与写入的成员审查。
                </p>
              )}
              <p className="sub">
                {sample
                  ? '使用内置商品页独立副本，不调用模型。'
                  : '自动派发将调用模型并使用账号额度，发送需求和项目内容。仅授权可信、低风险项目。模型返工须有费用上限和项目重试额度。用量按回报计，实际费用可能超出阈值。'}
                失败后仅在上限内返工。交付需人工复核，不会自动发布。
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  disabled={locked || busy}
                  checked={confirm}
                  onChange={(e) => setConfirm(e.target.checked)}
                />
                我已核对第 {goal.generation} 版计划、执行范围和预算，同意自动派发与返工
              </label>
            </>
          )}
          {review &&
            (changed ? (
              <Warning
                text={
                  plan.continuation
                    ? '有工单已退回或结果发生变化。请核对工单后选择精准返工。'
                    : goal.engineering
                      ? '有工单已退回或结果发生变化。请核对工单后选择精准返工或重新规划。'
                      : '有工单已退回或结果发生变化。请核对工单后重新规划，再按新版计划复核。'
                }
              />
            ) : pending.length ? (
              <p className="hint">请打开步骤中的「复核交付」，逐项验收剩余 {pending.length} 份交付。</p>
            ) : (
              <label className="check">
                <input
                  type="checkbox"
                  checked={confirm}
                  disabled={locked || busy}
                  onChange={(e) => setConfirm(e.target.checked)}
                />
                我已复核结果，确认满足目标的完成标准
              </label>
            ))}
          <div className="goal-footer">
            <div className="repo-tools">
              {mayEdit(goal) && (
                <button className="secondary" disabled={busy || locked} onClick={edit}>
                  {plan.continuation ? '调整预算' : '重新规划'}
                </button>
              )}
              <button className="link goal-cancel" disabled={busy} onClick={() => cancel(true)}>
                取消目标
              </button>
            </div>
            {(draft || review) && (
              <button
                className="primary"
                disabled={!confirm || locked || busy || changed || (review && pending.length > 0)}
                onClick={() => submit(draft ? 'approve' : 'complete')}
              >
                <ShieldCheckIcon weight="duotone" />
                {draft ? '授权并启动' : '确认完成目标'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function GoalDetail({
  s,
  goal,
  open,
  back,
  edit,
  next,
  halted,
  refresh,
}: ViewProps & {
  goal: Goal
  back: () => void
  edit: () => void
  next: (round: NextRound) => void
  halted?: boolean
  refresh: () => void
}) {
  const [version, choose] = useState(goal.generation)
  const g = goal.history.find((item) => item.generation === version) ?? goal
  const current = g.generation === goal.generation
  const events = goal.events.filter((e) => e.generation === g.generation)
  return (
    <>
      <div className="goal-heading">
        <button className="link" onClick={back}>
          <ArrowLeftIcon />
          全部目标
        </button>
        <span className="grow" />
        <select
          className="goal-version"
          aria-label="计划版本"
          value={g.generation}
          onChange={(e) => choose(Number(e.target.value))}
        >
          {[goal, ...goal.history].map((h) => (
            <option key={h.generation} value={h.generation}>
              第 {h.generation} 版{h === goal ? ' · 当前' : ' · 历史'}
            </option>
          ))}
        </select>
      </div>
      <div>
        <div className="goal-heading">
          <h2 className="grow">{g.plan.title}</h2>
          {current && <span className={'goal-status ' + goal.status}>{status[goal.status]}</span>}
        </div>
        {current && goal.reason && <p className="goal-reason">{goal.reason}</p>}
        {!current && <p className="hint">这是历史计划，仅供追溯。请切换到当前版本继续。</p>}
        {current && (
          <ContinuationActions
            goal={goal}
            disabled={!!halted || s.workspace.status !== 'active'}
            choose={next}
          />
        )}
      </div>
      <GoalReport key={g.generation} s={s} g={g} />
      <div className="goal-grid">
        <Plan s={s} g={g} />
        <Steps g={g} s={s} open={open} current={current ? goal.status : undefined} />
      </div>
      {events.length > 0 && (
        <details className="goal-events">
          <summary>执行记录 · {events.length} 条</summary>
          {events.map((event, i) => (
            <div key={i}>
              <time>{when(event.at)}</time>
              <p>{event.message}</p>
            </div>
          ))}
        </details>
      )}
      {current && (
        <GoalActions key={goal.version} s={s} goal={goal} halted={halted} edit={edit} refresh={refresh} />
      )}
    </>
  )
}

export function Goals({
  s,
  close,
  open,
  initialTaskId,
  initialGoalId,
  halted,
}: ViewProps & { close: () => void; initialTaskId?: string; initialGoalId?: string; halted?: boolean }) {
  const [goals, list] = useState<Goal[]>()
  const [problem, warn] = useState('')
  const [selected, select] = useState(initialGoalId ?? s.tasks.find((t) => t.id === initialTaskId)?.goalId)
  const [editor, edit] = useState<{ original?: Goal; example: boolean } | NextRound>()
  const [tick, reload] = useState(0)
  const refresh = () => reload((n) => n + 1)
  const { network } = useStudio()
  const enabled =
    s.employees.length > 0 && s.workspace.status === 'active' && !halted && network === 'online'
  const example = s.roots.some((r) => r.sample && r.available)
  useEffect(() => {
    let active = true
    void client.get<Goal[]>('/goals').then(
      (data) => {
        if (active) {
          list(data)
          warn('')
        }
      },
      (e) => {
        if (active) warn(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [tick, s.cursor])
  const goal = goals?.find((item) => item.id === selected)
  function saved(id: string) {
    edit(undefined)
    select(id)
    refresh()
  }
  return (
    <Modal key={editor ? 'editor' : (selected ?? 'list')} title="研发目标" close={close} wide>
      {editor && 'source' in editor ? (
        <ContinuationEditor
          s={s}
          {...editor}
          locked={!enabled || !!problem}
          stale={goal?.version !== editor.source.version}
          back={() => edit(undefined)}
          saved={saved}
        />
      ) : editor?.original &&
        (editor.original.plan.continuation || goal?.plan.continuation) &&
        (!goal || !mayEdit(goal) || goal.version !== editor.original.version) ? (
        <div className="pad stack">
          <Warning text="续作计划已更新。仅未授权的续作草稿可调整预算，请返回目标核对。" />
          <button className="secondary" onClick={() => edit(undefined)}>
            返回目标
          </button>
        </div>
      ) : editor ? (
        <GoalEditor s={s} {...editor} back={() => edit(undefined)} saved={saved} />
      ) : (
        <div className="pad stack goal-view">
          {problem && (
            <>
              <Warning text={problem} />
              <button className="link" onClick={refresh}>
                重新加载
              </button>
            </>
          )}
          {goal ? (
            <GoalDetail
              s={s}
              key={goal.id + goal.generation}
              goal={goal}
              open={open}
              halted={halted || !!problem || network !== 'online'}
              back={() => select(undefined)}
              edit={() => edit({ example: false, original: goal })}
              next={edit}
              refresh={refresh}
            />
          ) : (
            <>
              <div className="goal-heading">
                <div className="grow">
                  <h2>{s.workspace.name}</h2>
                  <p className="sub">先规划步骤与预算，确认后再自动推进。</p>
                </div>
                <button className="primary" disabled={!enabled} onClick={() => edit({ example: false })}>
                  <PlusIcon />
                  新建目标
                </button>
              </div>
              {!enabled && (
                <Warning
                  text={
                    halted
                      ? '全局锁定或状态未确认，暂不能新建目标。'
                      : !s.employees.length
                        ? '请先邀请成员，再创建研发目标。'
                        : '请先恢复办公室派单。'
                  }
                />
              )}
              {!goals && !problem && <p className="sub">正在加载目标…</p>}
              {goals && <GoalComparison goals={goals} />}
              {goals?.length === 0 && (
                <div className="goal-empty">
                  <TargetIcon weight="duotone" />
                  <h3>还没有研发目标</h3>
                  <p>
                    把需求拆成多个步骤，指定负责人和前置条件。系统会在预算内推进，遇到冲突或未知结果时转交人工处理。
                  </p>
                </div>
              )}
              {goals?.map((item) => (
                <button className="choice goal-row" key={item.id} onClick={() => select(item.id)}>
                  <span className="grow">
                    <strong>{item.plan.title}</strong>
                    <small>
                      第 {item.generation} 版 · 已通过{' '}
                      {item.nodes.filter((n) => n.status === 'passed').length} / {item.nodes.length} 步 ·{' '}
                      {when(item.updatedAt)}
                    </small>
                    {item.reason && <small className="goal-reason">{item.reason}</small>}
                  </span>
                  <span className={'goal-status ' + item.status}>{status[item.status]}</span>
                  <ArrowRightIcon />
                </button>
              ))}
              {example && (
                <button className="secondary" disabled={!enabled} onClick={() => edit({ example: true })}>
                  <ArrowClockwiseIcon />
                  使用商品页返工演练
                </button>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  )
}
