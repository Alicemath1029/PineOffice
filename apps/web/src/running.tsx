import { useEffect, useState } from 'react'
import { ShieldCheckIcon, StopIcon } from '@phosphor-icons/react'
import { type Snapshot, type Run, type Approval, runLabel } from '../../../packages/shared/index.js'
import { client, useAction, useStudio } from './client.js'
import { Warning, Avatar } from './ui.js'

function Approve({ item }: { item: Approval }) {
  const [now, setNow] = useState(Date.now)
  const { act, busy, error } = useAction()
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const decide = (decision: string) =>
    act(() => client.command('/approvals/' + item.id + '/decision', { runId: item.runId, decision }))
  return (
    <div className="notice stack">
      <h3>
        <ShieldCheckIcon />
        仅授权本次操作 · {Math.max(0, Math.ceil((item.expiresAt - now) / 1000))} 秒
      </h3>
      <pre>{item.summary}</pre>
      <Warning text={error} />
      <div className="actions">
        <button
          className="secondary"
          disabled={busy || now >= item.expiresAt}
          onClick={() => decide('decline')}
        >
          拒绝
        </button>
        <button
          className="primary"
          disabled={busy || now >= item.expiresAt}
          onClick={() => decide('approve')}
        >
          同意一次
        </button>
      </div>
    </div>
  )
}
export function Running({ s, r }: { s: Snapshot; r: Run }) {
  const [text, setText] = useState(''),
    [confirmed, set] = useState(false)
  const { act, busy, error } = useAction(),
    path = '/runs/' + r.id
  const { lobby, network } = useStudio()
  const employee = [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === r.employeeId)!
  const actions = s.approvals.filter((a) => a.runId === r.id)
  const codex = !r.provider || r.provider === 'codex'
  const steerable =
    !s.tasks.find((t) => t.id === r.taskId)?.goalManaged &&
    codex &&
    !lobby?.account &&
    r.status === 'running' &&
    ['read', 'write'].includes(r.mode)
  return (
    <fieldset className="stack" disabled={network !== 'online'}>
      <div className="row">
        <Avatar p={employee} size={38} />
        <strong className="grow">
          {employee.name} · {runLabel[r.status]}
        </strong>
        {!lobby?.account && r.status !== 'unknown' && (
          <button
            className="secondary"
            disabled={busy || r.status === 'cancelling'}
            onClick={() => act(() => client.command(path + '/interrupt', {}))}
          >
            <StopIcon />
            停止
          </button>
        )}
      </div>
      {r.status === 'queued' &&
        !lobby?.providers?.includes(r.provider ?? 'codex') &&
        ['read', 'write'].includes(r.mode) && (
          <p className="hint">当前执行器未启用。任务已保留在队列，启用后可以继续。</p>
        )}
      {!lobby?.account && r.status === 'unknown' && (
        <>
          <p className="hint">
            当前工位保持占用，不会重新派单。若无法核对，请在本机确认执行已经结束，再手动释放工位。
          </p>
          <label className="check">
            <input type="checkbox" checked={confirmed} onChange={(e) => set(e.target.checked)} />
            我已确认外部进程结束
          </label>
          <div className="actions">
            <button
              className="secondary"
              disabled={busy || !confirmed}
              onClick={() => act(() => client.command(path + '/resolve', { action: 'release', confirmed }))}
            >
              释放工位
            </button>
            {codex && r.mode !== 'general' && (
              <button
                className="primary"
                disabled={busy}
                onClick={() => act(() => client.command(path + '/resolve', { action: 'check' }))}
              >
                查询执行结果
              </button>
            )}
          </div>
        </>
      )}
      {!lobby?.account && actions.map((item) => <Approve item={item} key={item.id} />)}
      {steerable && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            void act(async () => {
              await client.command(path + '/steer', { text: text.trim() })
              setText('')
            })
          }}
        >
          <input
            aria-label="追加要求"
            placeholder="给本轮追加要求"
            maxLength={2400}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="primary" disabled={busy || !text.trim()}>
            追加
          </button>
        </form>
      )}
      <Warning text={error} />
    </fieldset>
  )
}
