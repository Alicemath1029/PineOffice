import { useEffect, useState } from 'react'
import { ArrowClockwiseIcon, FlaskIcon } from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import type {
  LearningAction,
  LearningProposal,
  LearningState,
  LearningStatus,
  LearningUse,
} from '../../../packages/shared/learning.js'
import { client, useAction } from './client.js'
import { Modal, Warning } from './ui.js'
import './learning.css'

const status: Record<LearningStatus, string> = {
  proposed: '待审批',
  blocked: '评测未通过',
  trial: '试用中',
  ready: '待采纳',
  adopted: '已限期采纳',
  rolled_back: '已撤回',
  rejected: '已拒绝',
  completed: '已结束',
}
const outcome: Record<LearningUse['outcome'], string> = {
  improved: '首次失败提前',
  regressed: '首次失败推迟',
  pending: '验证中',
  neutral: '无变化',
  invalid: '结果无效',
}
const actions: Record<LearningAction, string> = {
  trial: '批准试用',
  adopt: '限期采纳',
  rollback: '撤回策略',
  reject: '拒绝提议',
}
const when = (at: number) =>
  new Date(at).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })

function Decision({
  p,
  disabled,
  locked,
  refresh,
}: {
  p: LearningProposal
  disabled: boolean
  locked: boolean
  refresh: () => void
}) {
  const { busy, act, error, clear } = useAction()
  const [decline, setDecline] = useState(false)
  const [reason, setReason] = useState('')
  const [confirmed, confirm] = useState(false)
  const [limit, setLimit] = useState(1)
  const trial = p.status === 'proposed'
  const approve = trial || p.status === 'ready'
  const action = approve && !decline ? (trial ? 'trial' : 'adopt') : trial ? 'reject' : 'rollback'
  const stopping = action === 'rollback' || action === 'reject'
  const blocked = busy || disabled || (locked && !stopping)
  if (!approve && p.status !== 'trial' && p.status !== 'adopted') return null
  const explanation = {
    trial: '仅在 24 小时内试用。达到上限后恢复默认顺序，观察到改善后还需单独采纳。',
    adopt: '最多用于 10 次验证，有效期 7 天。达到任一上限即恢复默认顺序。',
    rollback: '后续验证恢复默认顺序。保留已开始的验证和历史记录。',
    reject: '关闭本次提议，保留评测记录。后续可根据新证据重新评测。',
  }
  return (
    <form
      className="stack tight"
      onSubmit={(event) => {
        event.preventDefault()
        if (!confirmed || !reason.trim() || blocked) return
        void act(async () => {
          await client.command('/learning/' + p.id + '/' + action, {
            expectedVersion: p.version,
            digest: p.digest,
            confirmed,
            reason: reason.trim(),
            ...(action === 'trial' ? { limit } : {}),
          })
          refresh()
        })
      }}
    >
      <div className="row">
        <h3 className="grow">{actions[action]}</h3>
        {approve && (
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => {
              setDecline(!decline)
              clear()
              confirm(false)
              setReason('')
            }}
          >
            {decline ? '返回审批' : trial ? actions.reject : actions.rollback}
          </button>
        )}
      </div>
      <p className="sub">{explanation[action]}</p>
      {action === 'trial' && (
        <label>
          试用次数
          <select
            value={limit}
            disabled={blocked}
            onChange={(e) => {
              setLimit(Number(e.target.value))
              confirm(false)
            }}
          >
            {[1, 2, 3].map((n) => (
              <option value={n} key={n}>
                {n} 次验证
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        操作理由
        <textarea
          rows={2}
          required
          disabled={blocked}
          maxLength={240}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value)
            confirm(false)
          }}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          disabled={blocked || !reason.trim()}
          checked={confirmed}
          onChange={(e) => confirm(e.target.checked)}
        />
        我已核对项目与评测记录，确认{actions[action]}
        {action === 'trial' && ' ' + limit + ' 次'}
      </label>
      <Warning text={error} />
      <button
        className={stopping ? 'danger' : 'primary'}
        disabled={blocked || !reason.trim() || !confirmed}
      >
        确认{actions[action]}
      </button>
    </form>
  )
}

function Evidence({ p, s, open }: { p: LearningProposal; s: Snapshot; open: (id: string) => void }) {
  const e = p.evaluation
  const current = p.uses.filter((use) => use.phase === p.status)
  return (
    <section className="stack">
      <div className="learning-summary stack tight">
        <h3>离线评测{e.passed ? '通过' : '未通过'}</h3>
        <p>{e.reason}</p>
        <div className="learning-metrics">
          <div>
            <small>提议样本</small>
            <strong>{e.training}</strong>
          </div>
          <div>
            <small>验证样本</small>
            <strong>{e.holdout}</strong>
          </div>
          <div>
            <small>关联返工</small>
            <strong>{e.reworks}</strong>
          </div>
          <div>
            <small>首次失败提前</small>
            <strong>{e.improved}</strong>
          </div>
          <div>
            <small>首次失败推迟</small>
            <strong>{e.regressed}</strong>
          </div>
        </div>
        <small>
          用较早的工单提出建议，用后续工单验证。每个工单只看首次提交，比较首次失败在检查序列中的位置。
        </small>
        {p.evidence.length > 0 && (
          <details>
            <summary>查看 {p.evidence.length} 份验收凭证</summary>
            {p.evidence.map((record, i) => (
              <div className="learning-record" key={record.suiteId}>
                <strong>
                  {i < e.training ? '提议' : '验证'} · {outcome[record.outcome]}
                  {record.rework ? ' · 有返工' : ''}
                </strong>
                <button
                  className="link"
                  disabled={!s.tasks.some((t) => t.id === record.taskId)}
                  onClick={() => open(record.taskId)}
                >
                  查看原工单 · {record.taskId.slice(0, 8)}
                </button>
                <small>验证运行 {record.suiteId}</small>
                <small>
                  凭证摘要 <code>{record.digest}</code>
                </small>
              </div>
            ))}
          </details>
        )}
      </div>
      {(p.limit > 0 || p.uses.length > 0) && (
        <div className="stack tight">
          <h3>实际验证</h3>
          {(p.status === 'trial' || p.status === 'adopted') && (
            <p className="sub">
              本阶段已用 {current.length} / {p.limit} 次{p.expiresAt && ' · 截至 ' + when(p.expiresAt)}
            </p>
          )}
          {p.status === 'ready' && <p className="sub">试用结束，采纳前保持默认顺序。</p>}
          {p.uses.map((use) => (
            <div className="repo-tools" key={use.runId}>
              <div className="grow">
                <strong>
                  {use.phase === 'trial' ? '试用' : '采纳'} · {outcome[use.outcome]}
                </strong>
                <small title={use.runId}>
                  {when(use.at)} · {use.runId.slice(0, 8)}
                </small>
              </div>
              <button
                className="link"
                disabled={!s.tasks.some((t) => t.id === use.taskId)}
                onClick={() => open(use.taskId)}
              >
                查看工单
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

type Props = {
  s: Snapshot
  close: () => void
  open: (id: string) => void
  halted?: boolean
}
export function Learning({ s, close, open, halted }: Props) {
  const [data, setData] = useState<LearningState>()
  const [selectedRoot, chooseRoot] = useState('')
  const [selected, select] = useState('')
  const [tick, reload] = useState(0)
  const [problem, warn] = useState('')
  const { act, busy, error, clear } = useAction()
  const refresh = () => reload((n) => n + 1)
  useEffect(() => {
    let active = true
    void client.get<LearningState>('/learning').then(
      (state) => {
        if (active) {
          setData(state)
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
  }, [s.cursor, tick])
  const roots = [...(data?.roots ?? [])]
  for (const { rootId } of data?.proposals ?? []) {
    if (roots.some((r) => r.id === rootId)) continue
    const old = [...s.roots, ...(s.detached ?? [])].find((r) => r.id === rootId)
    roots.push({ id: rootId, label: (old?.name ?? rootId.slice(0, 8)) + ' · 历史', sample: !!old?.sample })
  }
  const root = roots.find((r) => r.id === selectedRoot) ?? roots[0]
  const history = data?.proposals.filter((p) => p.rootId === root?.id) ?? []
  const p = history.find((p) => p.id === selected) ?? history[0]
  const expiresAt = p?.expiresAt
  useEffect(() => {
    if (!expiresAt || expiresAt <= Date.now()) return
    const timer = setTimeout(refresh, expiresAt - Date.now() + 100)
    return () => clearTimeout(timer)
  }, [expiresAt])
  const disabled = !!problem || busy || !!halted
  const locked = !data?.roots.some((r) => r.id === root?.id) || s.workspace.status !== 'active'
  const active = history.some((item) => ['proposed', 'trial', 'ready', 'adopted'].includes(item.status))
  return (
    <Modal title="策略改进" close={close} wide>
      <div className="pad stack learning">
        <div className="row">
          <div className="grow">
            <h2>优先检查手机端</h2>
            <p className="sub">
              每页先查手机端，再查桌面端。只对新派工单的首次验证生效，仍须完成全部验收项。
            </p>
          </div>
          <button className="link" disabled={busy} onClick={refresh}>
            <ArrowClockwiseIcon />
            刷新
          </button>
        </div>
        <Warning text={problem || error} />
        {halted && <Warning text="全局锁定或状态未确认，暂不能操作策略。" />}
        {!data && !problem && <p className="sub">正在读取策略记录…</p>}
        {data && !root && (
          <p className="hint">
            暂时没有可评测的项目。请选择商品页演练，或为静态项目启用页面验收并关闭构建、测试命令和页面脚本。
          </p>
        )}
        {root && (
          <>
            <div className="learning-toolbar">
              <label>
                项目
                <select
                  value={root.id}
                  disabled={busy}
                  onChange={(e) => {
                    chooseRoot(e.target.value)
                    select('')
                    clear()
                  }}
                >
                  {roots.map((r) => (
                    <option value={r.id} key={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              {p && (
                <label>
                  提议记录
                  <select value={p.id} disabled={busy} onChange={(e) => select(e.target.value)}>
                    {history.map((item) => (
                      <option value={item.id} key={item.id}>
                        {when(item.createdAt)} · {status[item.status]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button
                className="secondary"
                disabled={disabled || active || locked}
                onClick={() =>
                  void act(async () => {
                    select(await client.command('/learning/propose', { rootId: root.id }))
                    refresh()
                  })
                }
              >
                <FlaskIcon weight="duotone" />
                生成提议并评测
              </button>
            </div>
            {locked && <Warning text="当前项目或办公室不符合条件，暂不能评测或批准新策略。" />}
            {!p ? (
              <div className="hint">
                <h3>还没有策略提议</h3>
                <p>
                  从至少两个不同工单的独立验收记录中寻找重复出现的问题。离线评测不会启动新工单或改变当前策略。
                </p>
                {root.sample && <p>可在「研发目标」中分别完成两次商品页返工演练来收集样本。</p>}
              </div>
            ) : (
              <div className="learning-grid" key={p.id}>
                <Evidence p={p} open={open} s={s} />
                <section className="stack">
                  <div>
                    <div role="status">
                      <h3>{status[p.status]}</h3>
                    </div>
                    {p.expiresAt && (p.status === 'ready' || p.status === 'proposed') && (
                      <small>审批期限至 {when(p.expiresAt)}</small>
                    )}
                    <details>
                      <summary>提议摘要 · {p.digest.slice(0, 12)}</summary>
                      <code>{p.digest}</code>
                    </details>
                  </div>
                  <Decision p={p} refresh={refresh} disabled={disabled} locked={locked} key={p.version} />
                  <div className="stack tight learning-events">
                    <h3>操作记录</h3>
                    {p.events.map((event, i) => (
                      <div key={i}>
                        <small>{when(event.at)}</small>
                        {event.message}
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
