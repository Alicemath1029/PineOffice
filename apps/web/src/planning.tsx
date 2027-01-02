import { useEffect, useRef, useState } from 'react'
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, SparkleIcon } from '@phosphor-icons/react'
import type { Lobby, Snapshot, Task } from '../../../packages/shared/index.js'
import { formatLabel, type GeneralRound } from '../../../packages/shared/general.js'
import type {
  PlanningBrief,
  PlanningPreview,
  PlanningQuery,
  Proposal,
} from '../../../packages/shared/planning.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import { Assignments } from './assignments.js'
import { EngineeringSummary, RepositoryOverview, writeScopeLabel } from './engineering.js'
import { client, useAction, useStudio } from './client.js'
import { Warning } from './ui.js'
import './planning.css'

const routes = {
  auto: '自动判断',
  text: '文字任务',
  read: '只读分析',
  write: '项目开发',
  mixed: '先出方案，再研发',
} as const
const sourceNames = {
  local: '本地建议',
  model: '模型建议',
  revision: '调整后的分工',
  handoff: '方案已验收',
}
const empty: PlanningBrief = { request: '', context: '', size: 0, requirements: [], route: 'auto' }
export type PlanningLinks = { open: (id: string) => void; openGoal: (id: string) => void }
type Context = PlanningLinks & { s: Snapshot; lobby: Lobby }
type Source = { t: Task; round: GeneralRound }
type Reference = { query: PlanningQuery; plan: PlanningPreview }

function Development({ s, plan }: { s: Snapshot; plan: PlanningPreview }) {
  const { proposal, goal } = plan
  if (!proposal.development.length && !goal) return null
  const steps = goal
    ? goal.nodes.map((node) => ({
        ...node,
        dependsOn: node.dependsOn.map((key) => goal.nodes.findIndex((parent) => parent.key === key)),
      }))
    : proposal.development.map((node) => ({
        ...node,
        review: false,
        employeeId: undefined,
        writeScope: undefined,
      }))
  return (
    <section className="stack tight">
      <h3>{plan.action === 'text' ? '验收方案后再安排' : '研发步骤'}</h3>
      {goal && (
        <div className="hint">
          <strong>{s.roots.find((r) => r.id === goal.rootId)?.name}</strong>
          <p>
            最多并行 {goal.limits.parallel} 步 · 共 {goal.limits.attempts} 次尝试 · {goal.limits.minutes}{' '}
            分钟
          </p>
          <p>
            上限 {goal.limits.tokens.toLocaleString()} Token
            {goal.limits.dollars ? ' · ' + goal.limits.dollars + ' 美元' : ' · 沿用项目费用限制'}
          </p>
          <details>
            <summary>查看草稿需求与约束</summary>
            <p className="description">{goal.requirement}</p>
            {goal.constraints && <p className="description">{goal.constraints}</p>}
            <p className="description">完成标准　{goal.criteria}</p>
          </details>
        </div>
      )}
      <ol className="planning-path">
        {steps.map((step, i) => {
          const member = s.staff?.find((p) => p.id === step.employeeId)
          return (
            <li key={i}>
              <strong>{step.title}</strong>
              <small>
                {step.review ? '独立审查' : step.mode === 'read' ? '只读分析' : '修改副本'}
                {plan.engineering && step.mode === 'write' && ' · ' + writeScopeLabel(step.writeScope)}
                {member &&
                  ' · ' +
                    member.name +
                    ' · ' +
                    providerLabel[member.provider] +
                    ' · ' +
                    (member.model || '默认模型')}
                {step.dependsOn.length > 0 &&
                  ' · 依赖第 ' + step.dependsOn.map((n) => n + 1).join('、') + ' 步'}
              </small>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function ReviewPlan({
  s,
  review,
  disabled,
  back,
  start,
  open,
  openGoal,
}: PlanningLinks & {
  s: Snapshot
  review: Reference
  disabled: boolean
  back: () => void
  start: () => void
}) {
  const [checked, check] = useState(false)
  const { query, plan } = review
  const { action, proposal, estimate, text, goal, calls, linked } = plan
  const model = action === 'model'
  const draft = action === 'goal'
  const available = draft ? !!goal : !!text?.available
  const criteria = text?.input.requirements ?? proposal.requirements
  const supplement = text?.planning?.supplement ?? query.supplement
  return (
    <>
      <div className="row">
        <h3 className="grow">
          {model ? '核对模型规划' : sourceNames[plan.source] + ' · ' + routes[proposal.route]}
        </h3>
        <button type="button" className="link" disabled={disabled} onClick={back}>
          <ArrowLeftIcon />
          返回调整
        </button>
      </div>
      <div className="hint stack tight">
        <strong>{model ? '本次只拟订计划' : proposal.title}</strong>
        <p>
          {model
            ? plan.repository
              ? '目标、材料、验收要求和仓库索引摘要将发送给规划人。请先核对摘要中的路径和脚本名称。'
              : '只向规划人发送目标、材料和验收要求。收到建议后由你确认下一步。'
            : proposal.summary}
        </p>
        {!model && proposal.route === 'mixed' && !draft && (
          <p>本轮仅交付文字方案。验收后可在本机选择项目，另行核对研发草稿并授权。</p>
        )}
        {plan.source === 'handoff' && (
          <p>草稿仅附方案开头最多 620 字和完整摘要。请核对原文，授权研发前可补充其余要求。</p>
        )}
        <details>
          <summary>核对目标与材料</summary>
          <p className="description">{query.brief.request}</p>
          {query.brief.context && <p className="description">{query.brief.context}</p>}
          {supplement && <p className="description">{supplement}</p>}
          {model && query.brief.requirements.map((item) => <p key={item}>{item}</p>)}
          {query.sourceDigest && <small>来源摘要　{query.sourceDigest}</small>}
        </details>
        {!model && (
          <>
            <strong>验收标准{text && ' · ' + formatLabel[text.input.format]}</strong>
            <ol>
              {criteria.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ol>
          </>
        )}
      </div>
      {plan.repository && plan.repositoryBase && (
        <RepositoryOverview index={plan.repository} base={plan.repositoryBase} />
      )}
      {plan.engineering && proposal.route !== 'read' && <EngineeringSummary config={plan.engineering} />}
      {text && <Assignments s={s} plan={text} />}
      {!model && <Development plan={plan} s={s} />}
      <details>
        <summary>计划摘要</summary>
        <small>{plan.digest}</small>
      </details>
      {linked ? (
        <>
          <p className="notice">{plan.block}</p>
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={() => (linked.kind === 'goal' ? openGoal : open)(linked.id)}
          >
            {linked.kind === 'goal' ? '查看已创建的研发目标' : '查看已创建的工单'}
            <ArrowRightIcon />
          </button>
        </>
      ) : plan.block || !available ? (
        <Warning
          text={
            plan.block ||
            (draft ? '请先选择可用的项目。' : '可用执行器不足。请调整人数或在服务端启用执行器。')
          }
        />
      ) : (
        <>
          <div className="stack tight">
            {draft ? (
              <p className="sub">
                本次只保存草稿，不调用模型。进入研发目标后可调整步骤和预算，再单独授权。
              </p>
            ) : (
              <>
                <strong>本轮调用 {calls} 次</strong>
                {estimate && (
                  <small>
                    参考 {estimate.samples} 次历史调用，预计 {estimate.tokens.toLocaleString()} Token
                    {estimate.dollars !== undefined && '，约 ' + estimate.dollars.toFixed(4) + ' 美元'}
                    。以实际用量为准。
                  </small>
                )}
                <small>
                  {model
                    ? '需求会发送给所列模型并消耗账号额度。'
                    : '需求、材料和前序结果会发送给所列模型，仅按文字处理，不联网搜索或操作项目。'}
                </small>
              </>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled}
                onChange={(e) => check(e.target.checked)}
              />
              {draft
                ? '已核对项目和研发步骤，同意保存草稿'
                : model
                  ? '仅授权本次模型规划'
                  : '已核对分工与验收标准，允许本轮执行'}
            </label>
          </div>
          <button type="button" className="primary" disabled={disabled || !checked} onClick={start}>
            {draft ? '保存研发目标草稿' : model ? '生成模型计划' : '确认并开始'}
            <ArrowRightIcon />
          </button>
        </>
      )}
    </>
  )
}

function Questions({ items }: { items: Proposal['questions'] }) {
  if (!items.length) return null
  return (
    <section className="notice stack tight" aria-live="polite">
      <h3>还需要确认</h3>
      <ol>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ol>
      <p>请在下方补充说明，再次预览。</p>
    </section>
  )
}

export function PlanningComposer({
  s,
  lobby,
  work,
  source,
  active = true,
  initialBrief,
  open,
  openGoal,
}: Context & {
  work: ReturnType<typeof useAction>
  source?: Source
  active?: boolean
  initialBrief?: Pick<PlanningBrief, 'request' | 'route' | 'size'>
}) {
  const { network } = useStudio()
  const { act, busy, error, clear } = work
  const origin = source?.round.plan.planning
  const [brief, edit] = useState(() => origin?.brief ?? { ...empty, ...initialBrief })
  const [criteria, write] = useState(brief.requirements.join('\n'))
  const [supplement, explain] = useState('')
  const [review, preview] = useState<Reference>()
  const [inspectRepository, allowIndex] = useState(false)
  const [questions, ask] = useState<string[]>([])
  // Changing the original request needs a fresh plan. The accepted handoff
  // and revision flows pin the original intent and cannot detach from it.
  const [fresh, compose] = useState(!source || (origin?.kind === 'planner' && !source.round.delivery))
  const planner = !fresh && origin?.kind === 'planner'
  const handoff = !fresh && !planner && source?.t.status === 'accepted'
  const revision = !fresh && !planner && !handoff
  const local = lobby.storage === 'layerfs' && !lobby.remote
  const roots = s.roots.filter((root) => root.available && !root.sample)
  const selectedRoot = roots.find((root) => root.id === brief.rootId)
  const mustInspect = !!((planner || handoff) && origin?.repository)
  const canInspect = local && !revision && !!selectedRoot && (brief.route !== 'text' || mustInspect)
  const blocked = busy || network !== 'online' || s.workspace.status !== 'active'
  const requirements = criteria
    .split('\n')
    .map((value) => value.trim())
    .filter(Boolean)
  const problem =
    requirements.length > 6 || requirements.some((item) => item.length > 160)
      ? '请最多填写 6 条验收标准，每条不超过 160 字。'
      : requirements.length !== new Set(requirements).size
        ? '请合并重复的验收标准。'
        : ''
  const valid = brief.request.trim() && !problem && (!mustInspect || (canInspect && inspectRepository))
  const patch = (changes: Partial<PlanningBrief>) => edit((prev) => ({ ...prev, ...changes }))
  const heading = useRef<HTMLDivElement>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    // Preserve the draft across tab switches, never carry over authorization.
    if (!active) {
      preview(undefined)
      allowIndex(false)
    } else if (review || questions.length) heading.current?.scrollIntoView({ block: 'start' })
  }, [active, review, questions])
  if (!active) return null
  const inspect = (useModel = false) =>
    act(async () => {
      if (blocked || !valid) return
      const query: PlanningQuery = {
        brief: { ...brief, request: brief.request.trim(), context: brief.context.trim(), requirements },
        ...(source && !fresh
          ? {
              sourceId: source.t.id,
              sourceVersion: source.t.version,
              ...(revision
                ? { supplement: supplement.trim() }
                : { sourceDigest: source.round.delivery?.digest }),
            }
          : {}),
        ...(useModel ? { useModel: true } : {}),
        ...(canInspect && inspectRepository ? { inspectRepository: true } : {}),
      }
      const plan = await client.post<PlanningPreview>(
        '/planning/preview',
        query,
        query.inspectRepository ? 60000 : 20000,
      )
      if (plan.action === 'ask') {
        if (planner) compose(true)
        ask(
          plan.proposal.questions.length ? plan.proposal.questions : [plan.block || plan.proposal.summary],
        )
        return
      }
      ask([])
      preview({ query, plan })
    })
  const start = () =>
    act(async () => {
      if (!review || blocked) return
      const id = await client.command('/planning/start', {
        ...review.query,
        digest: review.plan.digest,
        confirm: true,
      })
      if (mounted.current) {
        if (review.plan.action === 'goal') openGoal(id)
        else open(id)
      }
    })
  const team = (
    <label>
      文字任务人数
      <select
        value={brief.size}
        onChange={(e) => patch({ size: Number(e.target.value) as PlanningBrief['size'] })}
      >
        {[0, 1, 2, 3].map((n) => (
          <option value={n} key={n} disabled={n > s.employees.length}>
            {n ? n + ' 人' : '自动'}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <div className="general planning stack general-heading" ref={heading}>
      {review ? (
        <ReviewPlan
          s={s}
          open={open}
          openGoal={openGoal}
          review={review}
          disabled={blocked}
          back={() => {
            preview(undefined)
            clear()
          }}
          start={start}
        />
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void inspect()
          }}
        >
          <fieldset disabled={busy} className="stack general-form">
            <Questions items={questions} />
            {fresh && (
              <>
                <label>
                  你想完成什么？
                  <textarea
                    required
                    rows={4}
                    maxLength={1600}
                    value={brief.request}
                    onChange={(e) => patch({ request: e.target.value })}
                    placeholder="例如，先评估校园二手平台的可行性，确认后再开发首页"
                  />
                </label>
                <label>
                  背景与材料
                  <textarea
                    rows={3}
                    maxLength={4000}
                    value={brief.context}
                    onChange={(e) => patch({ context: e.target.value })}
                    placeholder="可选。补充原文、约束或对问题的回答"
                  />
                </label>
                <details className="planning-options">
                  <summary>调整分工与验收要求</summary>
                  <div className="stack tight">
                    <div className="planning-fields">
                      <label>
                        任务方向
                        <select
                          value={brief.route}
                          onChange={(e) => {
                            allowIndex(false)
                            patch({ route: e.target.value as PlanningBrief['route'] })
                          }}
                        >
                          {Object.entries(routes).map(([key, name]) => (
                            <option key={key} value={key}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {team}
                    </div>
                    <label>
                      验收要求
                      <textarea
                        rows={3}
                        value={criteria}
                        maxLength={965}
                        placeholder="每行一项，留空则由系统建议"
                        onChange={(e) => write(e.target.value)}
                      />
                    </label>
                  </div>
                </details>
                <Warning text={problem} />
              </>
            )}
            {revision && (
              <>
                <h3>调整后再执行</h3>
                {source?.t.feedback && <p className="notice">{source.t.feedback}</p>}
                <label>
                  补充说明与调整建议
                  <textarea
                    rows={3}
                    maxLength={1500}
                    value={supplement}
                    onChange={(e) => explain(e.target.value)}
                    placeholder="补充缺失的信息，或说明下一轮要如何调整"
                  />
                </label>
                {team}
                <p className="sub">原始需求和验收要求保持不变。仅在你确认后重新执行。</p>
                {origin?.repository && (
                  <p className="sub">保留原项目与索引关联，本轮仅调整文字方案，不读取仓库。</p>
                )}
              </>
            )}
            {planner && <p className="hint">规划人已提交建议，尚未派发。查看计划不会调用模型。</p>}
            {handoff && (
              <div className="stack tight">
                <h3>
                  <CheckIcon /> 方案已验收
                </h3>
                <p className="sub">下一步可根据这版方案拟订研发目标。先保存为草稿，再单独授权执行。</p>
              </div>
            )}
            {!revision && local && roots.length > 0 && (
              <label>
                关联研发项目
                <select
                  value={brief.rootId ?? ''}
                  disabled={mustInspect}
                  onChange={(e) => {
                    allowIndex(false)
                    patch({ rootId: e.target.value || undefined })
                  }}
                >
                  <option value="">暂不选择</option>
                  {roots.map((root) => (
                    <option key={root.id} value={root.id}>
                      {root.name} · {root.accessMode === 'write' ? '可写' : '只读'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {canInspect && (
              <div className="stack tight">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={inspectRepository}
                    onChange={(e) => allowIndex(e.target.checked)}
                  />
                  允许读取仓库基线并分析相关文件
                </label>
                <p className="sub">
                  {mustInspect
                    ? '此方案已关联仓库索引，继续前需再次核对同一项目的基线。'
                    : '工程写入须先读取仓库。只分析已提交的副本，不执行脚本。'}
                  {fresh && '授权模型规划后，规划人会收到含相对路径的索引摘要。'}
                </p>
              </div>
            )}
            {mustInspect && !canInspect && <Warning text="请在本机恢复原项目连接，再读取仓库基线。" />}
            {fresh && (
              <p className="sub">本地预览不调用模型。也可先核对规划人和费用，再单独授权模型拟订计划。</p>
            )}
            <div className="actions">
              {fresh && (
                <button
                  type="button"
                  className="secondary"
                  disabled={!valid || blocked}
                  onClick={() => inspect(true)}
                >
                  <SparkleIcon />
                  模型规划
                </button>
              )}
              {planner && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    compose(true)
                    clear()
                  }}
                >
                  修改需求
                </button>
              )}
              <button className="primary" type="submit" disabled={!valid || blocked}>
                {planner ? '查看计划' : handoff ? '预览研发计划' : revision ? '预览调整方案' : '本地预览'}
                <ArrowRightIcon />
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {network !== 'online' && <Warning text="等待重新同步后再操作。" />}
      {s.workspace.status !== 'active' && <Warning text="请先恢复办公室派单。" />}
      <Warning text={error} />
    </div>
  )
}

export function PlanningFollowUp({ t, round, ...props }: Context & Source) {
  const work = useAction()
  const origin = round.plan.planning!
  if (origin.kind === 'work' && !['cancelled', 'changes_requested'].includes(t.status)) {
    if (origin.proposal?.route !== 'mixed') return null
    if (t.status !== 'accepted')
      return <p className="hint">当前仅交付文字方案，验收后可继续拟订研发计划。</p>
    if (props.lobby.remote || props.lobby.storage !== 'layerfs')
      return <p className="hint">方案已验收。研发目标仅支持本机 LayerFS 工作室。</p>
  }
  return <PlanningComposer {...props} work={work} source={{ t, round }} />
}
