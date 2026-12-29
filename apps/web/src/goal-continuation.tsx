import { useEffect, useRef, useState } from 'react'
import { ArrowLeftIcon, ArrowRightIcon, ArrowClockwiseIcon } from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import type {
  ContinuationPreview,
  Goal,
  GoalContinuation,
  GoalPlan,
} from '../../../packages/shared/goals.js'
import { client, useAction } from './client.js'
import { writeScopeLabel } from './engineering.js'
import { Warning } from './ui.js'

export type NextRound = { source: Goal; kind: GoalContinuation['kind'] }

const action = { repair: '精准返工', extend: '继续开发' }

export function ContinuationActions({
  goal,
  disabled,
  choose,
}: {
  goal: Goal
  disabled: boolean
  choose: (next: NextRound) => void
}) {
  if (!goal.engineering || !goal.approvedAt || !goal.nodes.some((step) => step.mode === 'write'))
    return null
  const repair = goal.status === 'review' || goal.status === 'blocked'
  const extend = goal.status === 'review' || goal.status === 'completed'
  if (!repair && !extend) return null
  if (goal.usage.unknown) return <p className="hint">请先核对本版尚未回报的模型用量，再安排下一轮。</p>
  return (
    <div className="goal-heading goal-next">
      {repair && (
        <button
          className="secondary"
          disabled={disabled}
          onClick={() => choose({ source: goal, kind: 'repair' })}
        >
          <ArrowClockwiseIcon />
          精准返工
        </button>
      )}
      {extend && (
        <button
          className="secondary"
          disabled={disabled}
          onClick={() => choose({ source: goal, kind: 'extend' })}
        >
          继续开发
          <ArrowRightIcon />
        </button>
      )}
      <small>先预览新计划，保存草稿后再授权。</small>
    </div>
  )
}

export function RoundSummary({ plan }: { plan: GoalPlan }) {
  const round = plan.continuation
  if (!round) return null
  const step = plan.nodes.find((n) => n.key === round.key)
  return (
    <section className="hint stack tight goal-round">
      <strong>
        从第 {round.generation} 版{action[round.kind]}
        {step && ' · ' + step.title}
      </strong>
      <p className="description">{round.note}</p>
      <div>
        保留 {round.retained.length} 步 · 本轮执行 {plan.nodes.length - round.retained.length} 步
      </div>
      <details className="sub">
        <summary>来源计划摘要 · {round.digest.slice(0, 12)}</summary>
        <code>{round.digest}</code>
      </details>
    </section>
  )
}

export function StepOrigin({ round, step }: { round: GoalContinuation; step: string }) {
  const retained = round.retained.find((r) => r.key === step)
  const source = retained ?? round.seeds.find((r) => r.key === step)
  if (!source)
    return <small className="goal-redo">{round.kind === 'repair' ? '重新执行' : '本轮执行'}</small>
  return (
    <details className="sub">
      <summary className={retained ? 'goal-keep' : 'goal-redo'}>
        {retained ? '保留结果' : round.kind === 'repair' ? '从来源修订返工' : '从来源交付继续'}
        {' · '}
        {source.digest.slice(0, 12)}
      </summary>
      <p>
        来源工单 <code>{source.taskId}</code>
      </p>
      <p>
        来源运行 <code>{source.runId}</code>
      </p>
      {source.revisionId && (
        <p>
          来源修订 <code>{source.revisionId}</code>
        </p>
      )}
      <p>
        输出摘要 <code>{source.digest}</code>
      </p>
    </details>
  )
}

function RoundPreview({ plan, s }: { plan: GoalPlan; s: Snapshot }) {
  const { nodes, limits, continuation } = plan
  if (!continuation) return null
  return (
    <div className="goal-grid">
      <section className="stack">
        <RoundSummary plan={plan} />
        <div className="goal-info">
          <h3>需求</h3>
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
        <p className="sub">
          本轮最多尝试 {limits.attempts} 次 · 每步返工 {limits.reworks} 次 · 并行 {limits.parallel} 步 ·{' '}
          {limits.minutes} 分钟 · {limits.tokens.toLocaleString()} Token
          {limits.dollars ? ' · ' + limits.dollars + ' 美元' : ' · 沿用项目费用限制'}
        </p>
      </section>
      <section>
        <h3>逐步核对</h3>
        <ol className="goal-path" aria-label="新一轮执行范围">
          {nodes.map((step, i) => (
            <li key={step.key}>
              <span className="goal-index">{i + 1}</span>
              <div className="stack tight">
                <strong>{step.title}</strong>
                <small>
                  {s.employees.find((p) => p.id === step.employeeId)?.name ?? '成员不可用'} ·{' '}
                  {step.review
                    ? '独立审查'
                    : step.mode === 'write'
                      ? writeScopeLabel(step.writeScope)
                      : '只读分析'}
                  {!!step.dependsOn.length &&
                    ' · 依赖第 ' +
                      step.dependsOn.map((key) => nodes.findIndex((n) => n.key === key) + 1).join('、') +
                      ' 步'}
                </small>
                <StepOrigin round={continuation} step={step.key} />
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

export function ContinuationEditor({
  s,
  source,
  kind,
  stale,
  locked,
  back,
  saved,
}: NextRound & {
  s: Snapshot
  stale: boolean
  locked: boolean
  back: () => void
  saved: (id: string) => void
}) {
  const repair = kind === 'repair'
  const candidates = source.nodes.filter((n) => n.mode === 'write' && !n.review)
  const [key, pick] = useState(candidates.find((n) => n.status === 'blocked')?.key ?? '')
  const [note, write] = useState('')
  const [preview, show] = useState<ContinuationPreview>()
  const [confirmed, confirm] = useState(false)
  const heading = useRef<HTMLDivElement>(null)
  const { act, busy, error, clear } = useAction()
  const path = '/goals/' + source.id + '/continue'
  const blocked = locked || stale || busy
  const input = { expectedVersion: source.version, kind, ...(repair ? { key } : {}), note: note.trim() }
  const chosen = candidates.find((n) => n.key === key)
  const valid = !!input.note && (!repair || !!chosen)
  useEffect(() => {
    if (stale || locked) {
      confirm(false)
      show(undefined)
    }
  }, [stale, locked, preview])
  useEffect(() => {
    heading.current?.scrollIntoView({ block: 'start' })
  }, [preview])
  function adjust() {
    clear()
    confirm(false)
    show(undefined)
  }
  function check() {
    if (blocked || !valid) return
    void act(async () => {
      const next = await client.post<ContinuationPreview>(path + '/preview', input, 60000)
      if (!next.plan.continuation) throw new Error('未能核对新计划的来源，请重新预览。')
      confirm(false)
      show(next)
    })
  }
  function save() {
    if (blocked || !confirmed || !preview) return
    confirm(false)
    void act(async () => {
      const id = await client.command(path, { ...input, digest: preview.digest, confirmed: true })
      saved(id)
    })
  }
  return (
    <div className="pad stack goal-view" ref={heading}>
      <div className="goal-heading">
        <button className="link" onClick={back} disabled={busy}>
          <ArrowLeftIcon />
          返回目标
        </button>
        <h2>
          {action[kind]} · {source.plan.title}
        </h2>
      </div>
      <p className="sub">
        {s.roots.find((r) => r.id === source.plan.rootId)?.name ?? '仓库已断开'} · 第 {source.generation} 版
        · 来源基线 {source.base.slice(0, 12)}
      </p>
      {stale ? (
        <Warning text="来源目标已更新，请返回目标核对当前版本。" />
      ) : (
        locked && <Warning text="当前无法操作，请核对连接、办公室和紧急停止状态。" />
      )}
      {!preview ? (
        <>
          {repair ? (
            <div className="stack tight">
              <label>
                返工步骤
                <select
                  value={key}
                  onChange={(e) => {
                    pick(e.target.value)
                    clear()
                  }}
                  disabled={busy || stale}
                >
                  <option disabled value="">
                    请选择要修复的写入步骤
                  </option>
                  {candidates.map((n) => (
                    <option key={n.key} value={n.key}>
                      第 {source.nodes.indexOf(n) + 1} 步 · {n.title}
                    </option>
                  ))}
                </select>
              </label>
              {chosen && (
                <strong>
                  {chosen.title} · {writeScopeLabel(chosen.writeScope)}
                </strong>
              )}
              {chosen?.reason && <p className="goal-reason">{chosen.reason}</p>}
              <p className="sub">
                重做所选步骤、依赖它的后续步骤及其他未通过步骤。其余已通过结果经核对后保留。
              </p>
            </div>
          ) : (
            <p className="hint">从当前交付修订继续开发，新增改动需重新验收和独立审查。</p>
          )}
          <label>
            {repair ? '修复说明' : '追加要求'}
            <textarea
              value={note}
              rows={5}
              required
              maxLength={1000}
              disabled={busy || stale}
              onChange={(e) => {
                write(e.target.value)
                clear()
              }}
              placeholder={repair ? '请说明要修复的问题和验收标准' : '下一轮要实现什么？如何验收？'}
            />
          </label>
          <div className="goal-footer">
            <span className="sub">预览不派发任务。</span>
            <button className="primary" onClick={check} disabled={blocked || !valid}>
              预览新计划
              <ArrowRightIcon />
            </button>
          </div>
        </>
      ) : (
        <>
          <RoundPreview plan={preview.plan} s={s} />
          <div className="goal-actions stack tight">
            <p className="sub">
              保存后切换为第 {source.generation + 1} 版草稿，旧版记录保留。审批与验收需单独确认。
            </p>
            <label className="check">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => confirm(e.target.checked)}
                disabled={blocked}
              />
              我已核对来源、保留结果和本轮执行范围
            </label>
            <div className="goal-footer">
              <button className="secondary" onClick={adjust} disabled={busy}>
                返回修改
              </button>
              <button className="primary" onClick={save} disabled={blocked || !confirmed}>
                保存新版草稿
              </button>
            </div>
          </div>
        </>
      )}
      <Warning text={error} />
    </div>
  )
}
