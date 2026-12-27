import { useEffect, useState } from 'react'
import type { ScreenFrame, Snapshot, Run, Task } from '../../../packages/shared/index.js'
import { client, fileUrl } from './client.js'
import { Modal, Empty, prettyTime, live } from './ui.js'

type Display = ScreenFrame & { id: string; error?: string }
export function useMonitor(run?: Run) {
  const [frame, update] = useState<Display>()
  const id = run?.id,
    active = run && live(run)
  useEffect(() => {
    if (!id) return
    let closed = false,
      timer: number | undefined
    async function fetchFrame() {
      try {
        const frame = await client.get<ScreenFrame>('/runs/' + id + '/monitor')
        if (!closed) update({ ...frame, id: id! })
      } catch {
        if (!closed)
          update({ terminal: '', code: '', error: '暂时无法读取工位，请检查连接和交付文件。', id: id! })
      }
      if (active && !closed) timer = window.setTimeout(fetchFrame, 1350)
    }
    void fetchFrame()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [id, active])
  return frame?.id === id ? frame : undefined
}
export function Monitor({
  s,
  t,
  close,
  open,
}: {
  s: Snapshot
  t: Task
  close: () => void
  open: (id: string) => void
}) {
  const runs = s.runs.filter((r) => r.taskId === t.id)
  const job = runs.find((r) => live(r) && r.status !== 'queued') ?? runs[0]
  const run = runs.find((r) => r.mode === 'read' || r.kind === 'implementation') ?? job
  const frame = useMonitor(run)
  const events = s.events
    .filter((e) => e.taskId === t.id)
    .slice(0, 24)
    .reverse()
  const revision = s.revisions.find((v) => v.taskId === t.id)
  const shots = s.artifacts.filter((a) => a.revisionId === revision?.id && a.kind.startsWith('screenshot.'))
  const [tab, select] = useState('terminal')
  const [photo, show] = useState('')
  const image = shots.find((a) => a.id === photo) ?? shots[0]
  const terminal = [...events.map((e) => prettyTime(e.createdAt) + '  ' + e.message), frame?.terminal]
    .filter(Boolean)
    .join('\n')
  return (
    <Modal close={close} title="工位屏幕" wide>
      <div className="pad stack">
        <div className="row">
          <h2 className="grow">{t.title}</h2>
          <button className="link" onClick={() => open(t.id)}>
            查看工单
          </button>
        </div>
        <div className="monitor-pane">
          <div className="monitor-head">
            {[
              ['terminal', '终端'],
              ['code', '代码变更'],
              ['page', '页面'],
            ].map(([key, title]) => (
              <button key={key} aria-pressed={tab === key} onClick={() => select(key)}>
                {title}
              </button>
            ))}
            <span className="grow" />
            <span>{job && live(job) ? '同步中' : '最近记录'}</span>
          </div>
          {tab === 'page' ? (
            image ? (
              <div className="monitor-page">
                {shots.length > 1 && (
                  <select aria-label="切换页面截图" value={image.id} onChange={(e) => show(e.target.value)}>
                    {shots.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.kind
                          .replace('screenshot.', '')
                          .replace('desktop', '桌面端')
                          .replace('mobile', '手机端')
                          .replace(/page(\d)\./, '页面 $1 · ')}
                      </option>
                    ))}
                  </select>
                )}
                <img src={fileUrl(s.workspace.id, image.id)} alt="最近一次验证截图" />
              </div>
            ) : (
              <Empty>页面验证完成后显示截图</Empty>
            )
          ) : (
            <pre
              ref={(n) => {
                if (n && tab === 'terminal') n.scrollTop = n.scrollHeight
              }}
            >
              {tab === 'terminal'
                ? terminal || '等待运行记录…'
                : frame?.code || frame?.error || '收到代码变更后在这里显示。'}
            </pre>
          )}
        </div>
        <small className="sub">
          {frame?.error ??
            '终端只显示运行事件、命令类型与退出状态。代码显示近期差异节选，页面随验证结果更新。'}
        </small>
      </div>
    </Modal>
  )
}
