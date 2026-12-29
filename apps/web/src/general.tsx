import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  DownloadSimpleIcon,
  UsersIcon,
} from '@phosphor-icons/react'
import { runLabel, type Snapshot, type Task } from '../../../packages/shared/index.js'
import {
  formatLabel,
  type GeneralDetail,
  type GeneralInput,
  type GeneralPlan,
  type GeneralRound,
  type GeneralDelivery,
} from '../../../packages/shared/general.js'
import { capabilityLabel, providerLabel } from '../../../packages/shared/staff.js'
import { client, pathFor, useAction, useStudio } from './client.js'
import type { TaskProps } from './dispatch.js'
import { Avatar, Badge, live, Modal, Timeline, Warning } from './ui.js'
import { Running } from './running.js'
import './general.css'

const suggested = {
  answer: '直接回答问题，说明不确定之处',
  document: '保留原意和关键信息\n用语适合目标读者',
  report: '说明分析依据\n区分事实与推测，注明信息缺口',
  plan: '列出具体步骤和所需资源\n标明风险和备选方案',
}
type Brief = Omit<GeneralInput, 'requirements'> & { criteria: string }
export const initialBrief: Brief = {
  title: '',
  details: '',
  size: 0,
  format: 'answer',
  criteria: suggested.answer,
}
function Assignments({
  s,
  plan,
  steps,
}: {
  s: Snapshot
  plan: GeneralPlan
  steps?: GeneralRound['steps']
}) {
  const team = [...s.employees, ...(s.alumni ?? [])]
  return (
    <ol className="general-steps" aria-label="本轮分工">
      {plan.steps.map((step, index) => {
        const person = team.find((p) => p.id === step.employeeId)
        const progress = steps?.[index]
        return (
          <li key={index}>
            <div className="row">
              {person && <Avatar p={person} size={36} />}
              <div className="grow">
                <strong>
                  {step.role} · {person?.name ?? '历史成员'}
                </strong>
                <small>
                  {person && '档案岗位 ' + person.role + ' · '}
                  {capabilityLabel[step.capability]}
                </small>
              </div>
              <span className="general-state">
                {progress
                  ? runLabel[progress.status]
                  : step.dependsOn.length
                    ? '汇总'
                    : plan.steps.length === 3
                      ? '并行'
                      : '第 ' + (index + 1) + ' 步'}
              </span>
            </div>
            <p>{step.instruction}</p>
            <small>
              {step.dependsOn.length > 0 &&
                '接收' + step.dependsOn.map((n) => plan.steps[n].role).join('、') + '的结果 · '}
              {providerLabel[step.provider]} · {step.model || '默认模型'}
            </small>
            <small>{step.reason}</small>
            {progress?.result && progress.status !== 'completed' ? (
              <Warning text={progress.result} />
            ) : (
              progress?.result && (
                <details>
                  <summary>步骤结果</summary>
                  <p className="description">{progress.result}</p>
                </details>
              )
            )}
          </li>
        )
      })}
    </ol>
  )
}

type ComposerProps = {
  s: Snapshot
  brief: Brief
  edit: (draft: Brief) => void
  open?: (id: string) => void
  work: ReturnType<typeof useAction>
  retry?: Task
}
export function GeneralComposer({ s, brief, edit, open, work, retry }: ComposerProps) {
  const { network, lobby } = useStudio()
  const [plan, preview] = useState<GeneralPlan>()
  const header = useRef<HTMLDivElement>(null)
  const [confirmed, confirm] = useState(false)
  useEffect(() => {
    if (plan) header.current?.scrollIntoView({ block: 'start' })
  }, [plan])
  const { act, error, busy, clear } = work
  const requirements = brief.criteria
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const problem =
    !requirements.length || requirements.length > 8 || requirements.some((x) => x.length > 200)
      ? '请填写 1 到 8 条验收标准，每条不超过 200 字。'
      : new Set(requirements).size !== requirements.length
        ? '验收标准有重复，请合并。'
        : ''
  const blocked = busy || network !== 'online' || s.workspace.status !== 'active'
  const reference = retry ? { taskId: retry.id, expectedVersion: retry.version } : {}
  function reset() {
    confirm(false)
    preview(undefined)
    clear()
  }
  const inspect = () =>
    act(async () => {
      const { title, details, size, format } = brief
      const result = await client.post<GeneralPlan>('/general/preview', {
        ...reference,
        title: title.trim(),
        details: details.trim(),
        size,
        format,
        requirements,
      })
      confirm(false)
      preview(result)
    })
  const start = () =>
    act(async () => {
      if (!plan?.available || !confirmed || blocked) return
      const id = await client.command('/general/start', {
        ...reference,
        input: plan.input,
        digest: plan.digest,
        confirm: true,
      })
      open?.(id)
    })
  return (
    <div className="general stack">
      {!plan ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (!blocked && !problem && brief.title.trim()) void inspect()
          }}
        >
          <fieldset disabled={busy} className="stack general-form">
            {!retry && (
              <>
                <p className="sub">
                  适合问答、写作、分析和策划。根据已有知识和提供的材料作答，无需选择仓库。
                </p>
                <label>
                  任务标题
                  <input
                    required
                    value={brief.title}
                    maxLength={80}
                    placeholder="例如，策划一场 20 人的周末团建"
                    onChange={(e) => edit({ ...brief, title: e.target.value })}
                  />
                </label>
                <label>
                  任务说明与材料
                  <textarea
                    rows={3}
                    maxLength={8000}
                    value={brief.details}
                    placeholder="补充背景、原文、预算或其他限制。本轮不联网检索。"
                    onChange={(e) => edit({ ...brief, details: e.target.value })}
                  />
                </label>
                <label>
                  交付形式
                  <select
                    value={brief.format}
                    onChange={(e) => {
                      const format = e.target.value as GeneralInput['format']
                      edit({
                        ...brief,
                        format,
                        criteria:
                          brief.criteria === suggested[brief.format] ? suggested[format] : brief.criteria,
                      })
                    }}
                  >
                    {Object.entries(formatLabel).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  验收标准 <small className="general-limit">每行一项，最多 8 项</small>
                  <textarea
                    required
                    rows={2}
                    maxLength={1607}
                    value={brief.criteria}
                    onChange={(e) => edit({ ...brief, criteria: e.target.value })}
                  />
                </label>
                <Warning text={problem} />
              </>
            )}
            <fieldset>
              <legend>参与人数</legend>
              <div className="segmented">
                {([0, 1, 2, 3] as const).map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-pressed={brief.size === n}
                    disabled={n > s.employees.length}
                    onClick={() => edit({ ...brief, size: n })}
                  >
                    {n ? n + ' 人' : '自动'}
                  </button>
                ))}
              </div>
            </fieldset>
            <p className="sub">{retry ? '沿用原需求和验收标准。' : ''}预览只安排分工，不消耗模型额度。</p>
            <button
              type="submit"
              className="primary"
              disabled={blocked || !!problem || !brief.title.trim()}
            >
              <UsersIcon />
              预览分工
            </button>
          </fieldset>
        </form>
      ) : (
        <>
          <div className="row general-heading" ref={header}>
            <h3 className="grow">本轮分工 · {plan.steps.length} 人</h3>
            <button className="link" disabled={busy} onClick={reset}>
              <ArrowLeftIcon />
              {retry ? '调整人数' : '修改需求'}
            </button>
          </div>
          <div className="hint">
            <strong>
              {plan.input.title} · {formatLabel[plan.input.format]}
            </strong>
            {plan.input.details && (
              <details>
                <summary>查看任务说明与材料</summary>
                <p className="description">{plan.input.details}</p>
              </details>
            )}
            <p>验收标准</p>
            <ol>
              {plan.input.requirements.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ol>
          </div>
          <Assignments s={s} plan={plan} />
          <details className="sub">
            <summary>计划摘要</summary>
            {plan.digest}
          </details>
          {!plan.available ? (
            <Warning
              text={
                lobby?.remote
                  ? '可用的模型执行器不足，请调整人数或联系管理员。'
                  : '可用的模型执行器不足，请调整人数或在本机启用对应的模型执行器后再预览。'
              }
            />
          ) : (
            <>
              <p className="sub">
                需求、材料和步骤结果将发送给所列模型。角色仅用于本次分工，不会改变员工档案或增加工具权限。
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => confirm(e.target.checked)}
                  disabled={blocked}
                />
                我已核对分工和验收标准，允许本轮调用模型 {plan.steps.length} 次
              </label>
              <button className="primary" disabled={blocked || !confirmed} onClick={start}>
                确认并开始
                <ArrowRightIcon />
              </button>
            </>
          )}
        </>
      )}
      {network !== 'online' && <Warning text="等待重新同步后再提交。" />}
      {s.workspace.status !== 'active' && <Warning text="请先恢复办公室派单。" />}
      <Warning text={error} />
    </div>
  )
}

function Evaluate({
  t,
  delivery,
  requirements,
  blocked,
}: {
  t: Task
  delivery: GeneralDelivery
  requirements: string[]
  blocked: boolean
}) {
  const [checked, setChecked] = useState<number[]>([])
  const [returning, ask] = useState(false)
  const [reason, explain] = useState('')
  const { act, busy, error } = useAction()
  const decide = () =>
    act(() =>
      client.command('/general/' + t.id + '/decide', {
        digest: delivery.digest,
        expectedVersion: t.version,
        decision: returning ? 'return' : 'accept',
        confirmed: returning ? [] : checked,
        reason: returning ? reason.trim() : '',
      }),
    )
  return (
    <fieldset className="stack tight" disabled={busy || blocked}>
      <legend>逐项验收</legend>
      {requirements.map((item, i) => (
        <label key={item} className="check">
          <input
            type="checkbox"
            checked={checked.includes(i)}
            disabled={returning}
            onChange={(e) =>
              setChecked(e.target.checked ? [...checked, i] : checked.filter((n) => n !== i))
            }
          />
          {item}
        </label>
      ))}
      {returning && (
        <label>
          退回意见
          <textarea
            required
            value={reason}
            rows={3}
            maxLength={500}
            placeholder="说明需要补充或调整的内容"
            onChange={(e) => explain(e.target.value)}
          />
        </label>
      )}
      <Warning text={error} />
      <div className="actions">
        <button className="secondary" onClick={() => ask(!returning)}>
          {returning ? '取消' : '退回修改'}
        </button>
        <button
          className="primary"
          disabled={returning ? !reason.trim() : checked.length !== requirements.length}
          onClick={decide}
        >
          <CheckIcon />
          {returning ? '确认退回' : '确认验收'}
        </button>
      </div>
    </fieldset>
  )
}

function Retry({ s, t, input }: { s: Snapshot; t: Task; input: GeneralInput }) {
  const [brief, edit] = useState<Brief>({ ...input, criteria: input.requirements.join('\n') })
  const work = useAction()
  return (
    <section className="stack tight">
      <h3>重新安排</h3>
      <GeneralComposer s={s} brief={brief} edit={edit} work={work} retry={t} />
    </section>
  )
}

type GeneralProps = TaskProps & { returnLabel?: string; monitor: () => void }
export function GeneralTask({ s, t, lobby, close, returnLabel, monitor }: GeneralProps) {
  const { network } = useStudio()
  const [view, select] = useState<number>()
  const [data, set] = useState<GeneralDetail>()
  const [message, warn] = useState('')
  const [revision, reload] = useState(0)
  const { act, busy, error } = useAction()
  const runs = s.runs.filter((r) => r.taskId === t.id)
  const stamp = runs.map((r) => r.id + r.status).join(',')
  useEffect(() => {
    if (network !== 'online') return
    let active = true
    void client.get<GeneralDetail>('/general/' + t.id).then(
      (result) => {
        if (!active) return
        set(result)
        warn('')
      },
      (e) => {
        if (active) warn(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [t.id, t.version, stamp, network, revision])
  const editable = !lobby.account && !lobby.readOnly && s.workspace.status !== 'archived'
  const blocked = network !== 'online' || !!message
  const current = t.general!
  const title = useRef<HTMLDivElement>(null)
  useEffect(() => {
    title.current?.scrollIntoView({ block: 'start' })
  }, [current.round])
  const round = data?.rounds.find((r) => r.round === (view ?? current.round))
  const active = runs.find((r) => live(r) && r.status !== 'unknown' && r.status !== 'cancelling')
  const delivery = round?.delivery
  const latest = round?.round === current.round
  return (
    <Modal title="通用任务" returnLabel={returnLabel} close={close}>
      <div className="pad stack general">
        <div className="row general-heading" ref={title}>
          <Badge s={s} task={t} />
          <small className="grow">
            {formatLabel[current.format]} · 第 {current.round} 轮
          </small>
          {runs.length > 0 && (
            <button className="link" onClick={monitor}>
              工位屏幕
            </button>
          )}
        </div>
        <h2>{t.title}</h2>
        {editable && active && (
          <button
            className="danger"
            disabled={busy || blocked}
            onClick={() => act(() => client.command('/runs/' + active.id + '/interrupt', {}))}
          >
            停止本轮全部步骤
          </button>
        )}
        <Warning text={error} />
        {t.details && (
          <details>
            <summary>任务说明与材料</summary>
            <p className="description">{t.details}</p>
          </details>
        )}
        {network !== 'online' && <Warning text="连接已中断，等待恢复同步后再操作。" />}
        {message && (
          <>
            <Warning text={message} />
            <button
              className="secondary"
              disabled={network !== 'online'}
              onClick={() => reload(revision + 1)}
            >
              重新读取
            </button>
          </>
        )}
        {data && data.rounds.length > 1 && (
          <label>
            查看轮次
            <select value={view ?? ''} onChange={(e) => select(Number(e.target.value) || undefined)}>
              <option value="">第 {current.round} 轮 · 当前</option>
              {data.rounds
                .filter((r) => r.round !== current.round)
                .map((r) => (
                  <option value={r.round} key={r.round}>
                    第 {r.round} 轮 · 历史
                  </option>
                ))}
            </select>
          </label>
        )}
        {!round && !message && <p role="status">正在同步分工…</p>}
        {round && (
          <>
            {round.feedback && <p className="hint">本轮修改要求　{round.feedback}</p>}
            {delivery && (
              <section className="stack tight">
                <div className="row">
                  <h3 className="grow">
                    {{ pending: '待验收', accepted: '已验收', returned: '已退回' }[delivery.decision]} ·{' '}
                    {delivery.digest.slice(0, 8)}
                  </h3>
                  <a
                    className="link"
                    download
                    href={
                      pathFor(s.workspace.id) + '/general/' + t.id + '/' + delivery.digest + '/download'
                    }
                  >
                    <DownloadSimpleIcon />
                    下载文本
                  </a>
                </div>
                <p className="result general-text">{delivery.text}</p>
                {delivery.reason && <p className="hint">退回意见　{delivery.reason}</p>}
              </section>
            )}
            {editable && latest && delivery?.decision === 'pending' && t.status === 'in_review' ? (
              <Evaluate
                key={round.round + '-' + delivery.digest}
                t={t}
                delivery={delivery}
                requirements={round.plan.input.requirements}
                blocked={blocked}
              />
            ) : (
              <details>
                <summary>验收标准 · {round.plan.input.requirements.length} 项</summary>
                <ol>
                  {round.plan.input.requirements.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ol>
              </details>
            )}
            {latest &&
              editable &&
              ['cancelled', 'changes_requested'].includes(t.status) &&
              !runs.some(live) &&
              !message && <Retry s={s} input={round.plan.input} t={t} key={t.version} />}
            <section className="stack tight">
              <h3>第 {round.round} 轮分工</h3>
              <Assignments s={s} plan={round.plan} steps={round.steps} />
            </section>
          </>
        )}
        {editable &&
          runs.filter((r) => r.status === 'unknown').map((r) => <Running s={s} key={r.id} r={r} />)}
        <details>
          <summary>近期动态</summary>
          <Timeline s={s} taskId={t.id} />
        </details>
      </div>
    </Modal>
  )
}
