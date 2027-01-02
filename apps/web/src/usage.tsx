import { useState, useEffect } from 'react'
import type { Snapshot } from '../../../packages/shared/index.js'
import type { Experience, Budget, UsageReport, Meter } from '../../../packages/shared/execution.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import { Modal, Warning, Empty, prettyTime } from './ui.js'
import { client, useAction, useStudio } from './client.js'
import './usage.css'

type Props = { s: Snapshot; close: () => void; open: (id: string) => void }
const fields: Record<Exclude<keyof Budget, 'version'>, string> = {
  calls: '项目调用次数',
  tokens: '项目 Token 上限',
  perRunTokens: '单次 Token 上限',
  dollars: '费用上限（美元）',
  retries: '每单重试次数',
  inputRate: '输入单价',
  outputRate: '输出单价',
  cachedRate: '缓存输入单价',
}
function money(n: number) {
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
}
function Reconciliation({ row, refresh }: { row: Meter; refresh: () => void }) {
  const { lobby } = useStudio()
  const { act, busy, error } = useAction()
  if (row.reconciliation) {
    const { decidedAt, reason } = row.reconciliation
    return (
      <p className="sub">
        本机所有者已核对 · {prettyTime(decidedAt)} · 原回报
        {row.reported ? '含用量' : '缺少用量'}，{row.costUsd == null ? '费用未知' : money(row.costUsd)}
        {reason && ' · ' + reason}
      </p>
    )
  }
  if (row.reported && row.costUsd != null) return null
  if (row.status === 'unknown') return <p className="sub">请先核对运行状态，再按账单核对。</p>
  if (!['completed', 'failed', 'interrupted'].includes(row.status)) return null
  if (lobby?.remote || lobby?.account || lobby?.readOnly)
    return <p className="sub">请由本机所有者按账单核对。</p>
  return (
    <details className="hint">
      <summary>按账单核对</summary>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          void act(async () => {
            await client.command('/usage/reconcile', {
              runId: row.runId,
              input: Number(data.get('input')),
              cached: Number(data.get('cached')),
              output: Number(data.get('output')),
              costUsd: Number(data.get('costUsd')),
              reason: data.get('reason'),
              confirmed: true,
            })
            refresh()
          })
        }}
      >
        <p className="sub">运行 {row.runId} · 按服务商账单补全未知项目，原回报保留。</p>
        <div className="usage-fields">
          {(['input', 'cached', 'output', 'costUsd'] as const).map((field, index) => {
            const known = field === 'costUsd' ? row.costUsd != null : !!row.reported
            return (
              <label key={field}>
                {['输入 Token（含缓存）', '缓存 Token', '输出 Token', '实付费用（美元）'][index]}
                <input
                  name={field}
                  type="number"
                  required
                  min={0}
                  step={field === 'costUsd' ? 'any' : 1}
                  readOnly={known}
                  defaultValue={known ? row[field] : undefined}
                />
              </label>
            )
          })}
        </div>
        <label>
          核对依据
          <input name="reason" required maxLength={500} placeholder="账单日期和条目，请勿填写密钥" />
        </label>
        <label className="check">
          <input type="checkbox" required />
          已核对运行和账单，确认计入累计预算。每次调用只能核对一次。
        </label>
        <Warning text={error} />
        <button className="primary" disabled={busy}>
          确认核对用量
        </button>
      </form>
    </details>
  )
}
export function Usage({ s, close, open }: Props) {
  const [report, setReport] = useState<UsageReport>()
  const [draft, set] = useState<Budget>()
  const [loadingError, warn] = useState('')
  const [tab, select] = useState(0)
  const { act, error, busy } = useAction()
  const [rev, retry] = useState(0)
  useEffect(() => {
    let stale = false
    void client.get<UsageReport>('/usage').then(
      (next) => {
        if (!stale) {
          setReport(next)
          warn('')
        }
      },
      (e) => {
        if (!stale) warn(e.message)
      },
    )
    return () => {
      stale = true
    }
  }, [s.cursor, rev])
  const b = draft ?? report?.budget
  const total = report?.totals
  return (
    <Modal title="用量与预算" close={close} wide>
      <div className="pad stack">
        <Warning text={error || loadingError} />
        {report && total && b ? (
          <>
            <div className="usage-totals">
              {[
                [total.calls, '已发起请求'],
                [total.tokens.toLocaleString(), '已知 Token'],
                [money(total.dollars), '已知及估算费用'],
              ].map(([n, label]) => (
                <div key={label} className="box">
                  <small className="sub">{label}</small>
                  <h2>{n}</h2>
                </div>
              ))}
            </div>
            <p className="sub">
              统计本项目启用计量后的累计用量。{total.pending} 次进行中，{total.unknownUsage} 次未回报用量，
              {total.unknownCosts} 次费用未知。
            </p>
            <div className="tabs">
              {['调用明细', '编辑预算'].map((label, i) => (
                <button key={label} aria-pressed={i === tab} onClick={() => select(i)}>
                  {label}
                </button>
              ))}
            </div>
            {tab === 0 ? (
              report.rows.length ? (
                <div className="office-list">
                  {report.rows.map((r) => {
                    const person = [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === r.employeeId)
                    const charged = r.reconciliation ?? r
                    return (
                      <div className="stack tight usage-call" key={r.runId}>
                        <button className="choice" onClick={() => open(r.taskId)}>
                          <span className="grow">
                            <strong>
                              {person?.name} · {providerLabel[r.provider]} / {r.model || '默认模型'}
                            </strong>
                            <small>
                              {prettyTime(r.beganAt!)} ·{' '}
                              {r.reported || r.reconciliation
                                ? '输入 ' +
                                  charged.input +
                                  '（缓存 ' +
                                  charged.cached +
                                  '） · 输出 ' +
                                  charged.output
                                : '尚无用量'}
                            </small>
                            <small>
                              {s.tasks.find((t) => t.id === r.taskId)?.title ??
                                '工单 ' + r.taskId.slice(0, 8)}
                            </small>
                          </span>
                          <span>
                            {charged.costUsd == null
                              ? '费用未知'
                              : (r.estimate ? '约 ' : '') + money(charged.costUsd)}
                          </span>
                        </button>
                        <Reconciliation row={r} refresh={() => retry((v) => v + 1)} />
                      </div>
                    )
                  })}
                </div>
              ) : (
                <Empty>还没有模型请求</Empty>
              )
            ) : (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  void act(async () => {
                    await client.command('/budget', { budget: b })
                    set(undefined)
                    retry(rev + 1)
                    select(0)
                  })
                }}
              >
                <p className="hint">
                  调用次数为硬上限。Token
                  与费用按回报检查，达到阈值会请求停止并阻止新调用，末次请求可能超出预算。启用限额后，缺少对应计量数据时也会暂停新调用。
                </p>
                <div className="usage-fields">
                  {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
                    <label key={k}>
                      {fields[k]}
                      <input
                        type="number"
                        min={0}
                        max={k === 'retries' ? 5 : undefined}
                        step={k.endsWith('Rate') || k === 'dollars' ? 'any' : 1}
                        required
                        value={b[k]}
                        onChange={(e) => set({ ...b, [k]: Number(e.target.value) })}
                      />
                    </label>
                  ))}
                </div>
                <p className="sub">
                  上限为 0 表示不限，重试为 0 表示不重试。项目统一单价按百万 Token
                  美元填写，仅用于新调用。缓存填 0 沿用输入单价，优先采用服务商回报的费用。
                </p>
                {b.version !== report.budget.version && (
                  <button type="button" className="link" onClick={() => set(undefined)}>
                    预算已更改，载入最新值
                  </button>
                )}
                <button
                  className="primary"
                  disabled={
                    busy || b.version !== report.budget.version || s.workspace.status === 'archived'
                  }
                >
                  保存预算
                </button>
              </form>
            )}
          </>
        ) : (
          !loadingError && <p>正在读取用量…</p>
        )}
      </div>
    </Modal>
  )
}

export function ExperienceLog({ s, close, open }: Props) {
  const { lobby } = useStudio()
  const members = [...s.employees, ...(s.alumni ?? [])]
  const [person, pick] = useState(members[0]?.id ?? '')
  const [query, search] = useState('')
  const [items, update] = useState<Experience[]>([])
  const [failure, warn] = useState('')
  const [remove, confirm] = useState('')
  const { act, busy, error } = useAction()
  useEffect(() => {
    let stale = false
    update([])
    if (!person) return
    const timer = setTimeout(() => {
      void client.get<Experience[]>('/experience/' + person + '?text=' + encodeURIComponent(query)).then(
        (list) => {
          if (!stale) {
            update(list)
            warn('')
          }
        },
        (e) => {
          if (!stale) warn(e.message)
        },
      )
    }, 150)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [person, s.cursor, query])
  return (
    <Modal title="员工经验" close={close}>
      <div className="pad stack">
        <p className="sub">
          从已答复的分析和已验收的交付中提取。派单时勾选检索后，才会发送与任务相关的本人经验。
        </p>
        <select
          disabled={!members.length}
          aria-label="查看员工"
          value={person}
          onChange={(e) => pick(e.target.value)}
        >
          {!person && (
            <option value="" disabled>
              {members.length ? '选择成员' : '暂无项目成员'}
            </option>
          )}
          {members.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.role}
            </option>
          ))}
        </select>
        <input
          type="search"
          disabled={!person}
          aria-label="检索经验"
          placeholder="按主题搜索，如手机端或页面性能"
          maxLength={200}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <Warning text={failure || error} />
        {items.length ? (
          items.map((item) => (
            <div className="box stack tight" key={item.id}>
              <p className="description">{item.summary}</p>
              <div className="repo-tools">
                <span className="sub">{prettyTime(item.createdAt)}</span>
                <button className="link" onClick={() => open(item.taskId)}>
                  来源工单
                </button>
                {!lobby?.account && !lobby?.readOnly && s.workspace.status !== 'archived' && (
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() =>
                      remove !== item.id
                        ? confirm(item.id)
                        : void act(async () => {
                            await client.command('/experience/' + item.id + '/forget', {})
                            confirm('')
                          })
                    }
                  >
                    {remove === item.id ? '确认移除' : '移除经验'}
                  </button>
                )}
              </div>
            </div>
          ))
        ) : (
          <Empty>{query ? '没有找到相关经验' : '还没有可用经验'}</Empty>
        )}
      </div>
    </Modal>
  )
}
