import { useEffect, useState } from 'react'
import type { Lobby, Snapshot, Method } from '../../../packages/shared/index.js'
import type { TimerRow } from '../../../packages/shared/schedule.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import { client, useAction } from './client.js'
import { Empty, Modal, Warning } from './ui.js'

export function SchedulePanel({
  s,
  lobby,
  close,
  open,
}: {
  s: Snapshot
  lobby: Lobby
  close: () => void
  open: (id: string) => void
}) {
  const [jobs, setJobs] = useState<TimerRow[]>([])
  const [editing, edit] = useState(false)
  const [title, setTitle] = useState('')
  const [details, describe] = useState('')
  const [member, pick] = useState(s.employees[0]?.id ?? '')
  const [rootId, choose] = useState(s.roots.find((r) => r.available)?.id ?? '')
  const [mode, method] = useState<Method>(s.roots.find((r) => r.id === rootId)?.sample ? 'sample' : 'read')
  const [at, when] = useState(() => {
    const d = new Date(Date.now() + 600_000)
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  })
  const [every, repeat] = useState(0)
  const [limit, count] = useState(5)
  const [confirmed, confirm] = useState(false)
  const [inspect, show] = useState<Awaited<ReturnType<typeof client.inspect>>>()
  const [issue, warn] = useState('')
  const { act, busy, error } = useAction()
  const profile = s.staff?.find((p) => p.id === member)
  const root = s.roots.find((r) => r.id === rootId)
  const times = every ? limit : 1
  const available = mode === 'sample' || !!(profile && lobby.providers?.includes(profile.provider))
  useEffect(() => {
    let stale = false
    void client.get<TimerRow[]>('/schedules').then(
      (list) => {
        if (!stale) setJobs(list)
      },
      (e) => {
        if (!stale) warn(e.message)
      },
    )
    return () => {
      stale = true
    }
  }, [s.cursor])
  useEffect(() => {
    let stale = false
    warn('')
    show(undefined)
    if (rootId && editing)
      void client.inspect(rootId).then(
        (x) => {
          if (!stale) show(x)
        },
        (e) => {
          if (!stale) warn(e.message)
        },
      )
    return () => {
      stale = true
    }
  }, [rootId, editing])
  useEffect(
    () => confirm(false),
    [editing, mode, member, profile?.version, rootId, every, limit, at, title, details],
  )
  return (
    <Modal title="定时任务" close={close}>
      <div className="pad stack">
        {editing ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              if (!inspect || !profile || !confirmed) return
              void act(async () => {
                await client.command('/schedules', {
                  job: {
                    title,
                    details: details.trim() || undefined,
                    employeeId: member,
                    profileVersion: profile.version,
                    rootId,
                    expectedBase: inspect.base,
                    projectVersion: mode === 'write' ? inspect.project?.version : undefined,
                    mode,
                    at: new Date(at).getTime(),
                    every,
                    limit: times,
                  },
                  confirmed,
                })
                setTitle('')
                describe('')
                edit(false)
              })
            }}
          >
            <label>
              工单标题
              <input value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} required />
            </label>
            <label>
              执行说明
              <textarea value={details} maxLength={6000} onChange={(e) => describe(e.target.value)} />
            </label>
            <label>
              负责人
              <select value={member} onChange={(e) => pick(e.target.value)}>
                {!profile && (
                  <option value={member} disabled>
                    选择负责人
                  </option>
                )}
                {s.employees.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.role}
                  </option>
                ))}
              </select>
            </label>
            <label>
              仓库
              <select
                value={rootId}
                onChange={(e) => {
                  choose(e.target.value)
                  method('read')
                }}
              >
                {s.roots
                  .filter((r) => r.available)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              执行方式
              <select value={mode} onChange={(e) => method(e.target.value as Method)}>
                {root?.sample && <option value="sample">离线商品页演练</option>}
                <option value="read">模型只读分析</option>
                {root?.accessMode === 'write' && profile?.tools.includes('write') && (
                  <option value="write">模型修改独立副本</option>
                )}
              </select>
            </label>
            <label>
              首次执行（本地时间）
              <input type="datetime-local" value={at} onChange={(e) => when(e.target.value)} required />
            </label>
            <label>
              执行周期
              <select value={every} onChange={(e) => repeat(Number(e.target.value))}>
                {[
                  [0, '仅一次'],
                  [15, '每 15 分钟'],
                  [60, '每小时'],
                  [1440, '每天'],
                  [10080, '每周'],
                ].map(([n, text]) => (
                  <option key={n} value={n}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            {!!every && (
              <label>
                总次数
                <input
                  type="number"
                  value={limit}
                  min={1}
                  max={366}
                  required
                  onChange={(e) => count(Number(e.target.value))}
                />
              </label>
            )}
            <p className="hint">
              基线 {inspect?.base.slice(0, 9) || '读取中'} ·
              后台服务运行时执行。错过的轮次合并为一次，基线、授权或员工配置有变时停止。每次会生成独立工单。
            </p>
            {available ? (
              <label className="check">
                <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
                授权 {times} 次
                {mode === 'sample'
                  ? '离线样例演练'
                  : (profile
                      ? providerLabel[profile.provider] + ' · ' + (profile.model || '默认模型')
                      : '') +
                    (mode === 'write' ? ' 写入独立副本' : ' 只读分析') +
                    '，使用账号额度'}
              </label>
            ) : (
              <Warning text="当前员工的执行器不可用。" />
            )}
            <div className="actions">
              <button type="button" className="link" onClick={() => edit(false)}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || !inspect || !profile || !available || !confirmed}
              >
                保存计划
              </button>
            </div>
          </form>
        ) : (
          <>
            <button
              className="primary"
              disabled={
                !s.employees.length || s.workspace.status !== 'active' || !s.roots.some((r) => r.available)
              }
              onClick={() => edit(true)}
            >
              新建计划
            </button>
            {!s.employees.length ? (
              <p>先邀请一位成员，再安排定时任务。</p>
            ) : (
              !s.roots.some((r) => r.available) && <p>先连接要使用的仓库。</p>
            )}
            {!jobs.length && <Empty>尚未安排定时任务</Empty>}
            {jobs.map((j) => (
              <div className="box stack tight" key={j.id}>
                <div className="row">
                  <strong className="grow">{j.job.title}</strong>
                  <small>
                    {
                      { active: '已安排', finished: '已派发', failed: '已停止', cancelled: '已取消' }[
                        j.state
                      ]
                    }
                  </small>
                </div>
                <p className="sub">
                  {[...s.employees, ...(s.alumni ?? [])].find((p) => p.id === j.job.employeeId)?.name} ·{' '}
                  {j.count} / {j.job.limit} 次
                  {j.state === 'active' ? ' · 下次 ' + new Date(j.nextAt).toLocaleString() : ''}
                </p>
                {j.reason && <Warning text={j.reason} />}
                <div className="repo-tools">
                  {j.lastTask && (
                    <button className="link" onClick={() => open(j.lastTask!)}>
                      最近工单
                    </button>
                  )}
                  {j.state === 'active' && (
                    <button
                      className="link"
                      disabled={busy}
                      onClick={() =>
                        act(() =>
                          client.command('/schedules/' + j.id + '/cancel', { expectedVersion: j.version }),
                        )
                      }
                    >
                      取消后续计划
                    </button>
                  )}
                </div>
              </div>
            ))}
          </>
        )}
        <Warning text={issue || error} />
      </div>
    </Modal>
  )
}
