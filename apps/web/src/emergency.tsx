import { useEffect, useState } from 'react'
import { LockKeyIcon, StopCircleIcon } from '@phosphor-icons/react'
import type { EmergencyState } from '../../../packages/shared/emergency.js'
import { client, useAction } from './client.js'
import { Modal, Warning } from './ui.js'

export function useEmergency(enabled: boolean, cursor: number, visible: boolean) {
  const [state, setState] = useState<EmergencyState>()
  const [problem, setProblem] = useState('')
  const [tick, reload] = useState(0)
  const refresh = () => reload((n) => n + 1)
  useEffect(() => {
    if (!enabled) return
    let current = true
    void client.get<EmergencyState>('/emergency').then(
      (data) => {
        if (current) {
          setState(data)
          setProblem('')
        }
      },
      (e) => {
        if (current) setProblem(e.message)
      },
    )
    return () => {
      current = false
    }
  }, [enabled, cursor, visible, tick])
  // Other offices can finish draining without a local task event.
  useEffect(() => {
    if (enabled && visible && state?.stopped && (state.pending || state.unknown || state.gitUnconfirmed)) {
      const timer = setInterval(refresh, 3000)
      return () => clearInterval(timer)
    }
  }, [enabled, visible, state?.stopped, state?.pending, state?.unknown, state?.gitUnconfirmed])
  return { state: enabled ? state : undefined, problem, refresh }
}

export function EmergencyDialog({
  control,
  close,
}: {
  control: ReturnType<typeof useEmergency>
  close: () => void
}) {
  const { state, problem, refresh } = control
  const { act, busy, error } = useAction()
  const [reason, explain] = useState('')
  const [verifiedGit, verifyGit] = useState(0)
  const locked = state?.stopped
  const blocked = locked && !!(state.pending || state.unknown)
  return (
    <Modal title={locked ? '全局锁定' : '紧急停止'} close={close}>
      <div className="pad stack">
        {state ? (
          <>
            {locked ? (
              <>
                <h3>所有办公室均已锁定</h3>
                <p className="hint">
                  {state.at && new Date(state.at).toLocaleString('zh-CN')} · {state.reason}
                </p>
                <p>
                  停止中的步骤 {state.pending} 项 · 结果待核对的操作 {state.unknown} 项
                </p>
                {blocked ? (
                  <Warning text="请等待执行器停止，并到相应办公室核对运行、保留工作区、发布和分支清理的结果。全部处理后才能解除锁定。" />
                ) : (
                  <p>解除后可以重新派单。已取消的任务和定时计划不会自动恢复。</p>
                )}
                {state.gitUnconfirmed > 0 && (
                  <>
                    <Warning
                      text={
                        '仍有 ' +
                        state.gitUnconfirmed +
                        ' 项旧 Git 操作结果未知。请先人工核对远端和本地仓库，解除后原有记录将保留。'
                      }
                    />
                    {!blocked && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={verifiedGit === state.gitUnconfirmed}
                          disabled={busy}
                          onChange={(e) => verifyGit(e.target.checked ? state.gitUnconfirmed : 0)}
                        />
                        我已人工核对以上 {state.gitUnconfirmed} 项旧 Git 操作，不会自动重发
                      </label>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                <h3>立即停止所有办公室的任务？</h3>
                <p>
                  系统将阻止新任务和发布，通知执行器停止，撤销待审批请求，并取消排队任务、后续交接和定时计划。
                </p>
                <p className="hint">已产生的外部操作不会撤回。请保留工作区，并在解除锁定前核对结果。</p>
              </>
            )}
            {!blocked && (
              <label>
                {locked ? '解除理由' : '停止原因（选填）'}
                <input
                  maxLength={300}
                  value={reason}
                  disabled={busy}
                  onChange={(e) => explain(e.target.value)}
                />
              </label>
            )}
          </>
        ) : !problem ? (
          <p className="sub">正在检查全局状态…</p>
        ) : null}
        <Warning text={problem || error} />
        <div className="actions">
          <button className="secondary" disabled={busy} onClick={close}>
            {locked ? '返回工作室' : '取消'}
          </button>
          {problem || blocked ? (
            <button className="secondary" onClick={refresh}>
              重新核对
            </button>
          ) : state ? (
            <button
              className={locked ? 'primary' : 'danger'}
              disabled={
                busy ||
                (locked &&
                  (!reason.trim() || (state.gitUnconfirmed > 0 && verifiedGit !== state.gitUnconfirmed)))
              }
              onClick={() =>
                void act(async () => {
                  try {
                    await client.command(locked ? '/emergency/reset' : '/emergency/stop', {
                      expectedVersion: state.version,
                      gitUnconfirmed: locked && state.gitUnconfirmed ? verifiedGit : undefined,
                      confirmed: true,
                      reason: reason.trim() || undefined,
                    })
                    close()
                  } finally {
                    refresh()
                  }
                })
              }
            >
              {locked ? <LockKeyIcon /> : <StopCircleIcon weight="fill" />}
              {locked ? '确认解除锁定' : '确认紧急停止'}
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}
