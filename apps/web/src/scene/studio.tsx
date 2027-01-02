import { useEffect, useState } from 'react'
import {
  ArrowRightIcon,
  BugBeetleIcon,
  CloudSunIcon,
  MoonStarsIcon,
  SunHorizonIcon,
  GitCommitIcon,
  CaretRightIcon,
} from '@phosphor-icons/react'
import { statusLabel, type Snapshot, type Task } from '../../../../packages/shared/index.js'
import { timeLabels, type Room } from '../../../../packages/shared/room.js'
import { Avatar, prettyTime } from '../ui.js'
import { studioLighting } from './lighting.js'
import type { Handoff } from './records.js'
import type { ScenePerson } from './types.js'

type Time = Room['time']
// Preview only. Changing the light never writes a shared room or changes a ticket.
export function useStudioClock(room: Room | undefined, enabled: boolean) {
  const [now, setNow] = useState(Date.now)
  const [override, preview] = useState<{ version: number; time: Time }>()
  useEffect(() => {
    if (!enabled) return
    const tick = () => setNow(Date.now())
    tick()
    const id = window.setInterval(tick, 30000)
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('focus', tick)
    return () => {
      window.removeEventListener('focus', tick)
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [enabled])
  const saved = room?.time ?? 'local',
    version = room?.version ?? 0
  const configured = override?.version === version ? override.time : saved
  const { time, next } = studioLighting(saved, configured, new Date(now).getHours())
  const Icon = time === 'day' ? CloudSunIcon : time === 'sunset' ? SunHorizonIcon : MoonStarsIcon
  const label =
    '光照 · ' +
    timeLabels[configured] +
    '，切换至' +
    timeLabels[next] +
    (next === saved ? '（项目设置）' : '（仅本页）')
  return {
    time,
    configured,
    button: (
      <button
        type="button"
        className="studio-clock"
        aria-label={label}
        title={label}
        onClick={() => preview({ version, time: next })}
      >
        <Icon />
        <time>{prettyTime(now)}</time>
      </button>
    ),
  }
}

export function ActiveTickets({
  s,
  tasks,
  people,
  focus,
  open,
  issues,
  issueTaskId,
  inspect,
}: {
  s: Snapshot
  tasks: Task[]
  people: ScenePerson[]
  focus: (id: string) => void
  open: (id: string) => void
  issues: number
  issueTaskId?: string
  inspect: () => void
}) {
  // Keep the rest in the task list. Only link to a station still displaying this task.
  const urgent = s.runs.find((r) => r.status === 'waiting_approval' || r.status === 'unknown')
  const decision = tasks.find((t) => t.id === urgent?.taskId)
  const defect = !decision && issues > 0
  const task =
    decision ??
    (defect
      ? s.tasks.find((t) => t.id === issueTaskId)
      : (tasks.find((t) => people.some((p) => p.taskId === t.id && p.status === 'error')) ??
        tasks.find((t) => t.status === 'in_review') ??
        tasks[0]))
  if (!task) return null
  const person = people.find(
    (p) =>
      p.taskId === task.id &&
      (decision ? p.runId === urgent?.id : defect ? p.bug : p.id === task.employeeId),
  )
  const status = decision
    ? urgent?.status === 'unknown'
      ? '待核对'
      : '待审批'
    : person?.status === 'error'
      ? person.label
      : statusLabel[task.status]
  return (
    <div className="studio-tickets" aria-label="当前待办">
      <button
        className={'task-link' + (defect ? ' studio-issue' : '')}
        onClick={defect ? inspect : () => open(task.id)}
        title={task.title}
      >
        {person && <Avatar p={person} size={38} />}
        <span className="ticket-copy">
          <small>
            {person && person.name + ' · '}
            {defect ? (
              <>
                <BugBeetleIcon />
                {issues} 个问题待处理
              </>
            ) : (
              status
            )}
          </small>
          <strong>{task.title}</strong>
        </span>
        {!person && <CaretRightIcon />}
      </button>
      {person && (
        <button className="visit-ticket" onClick={() => focus(person.id)} title={'走近' + person.name}>
          去工位
          <CaretRightIcon />
        </button>
      )}
    </div>
  )
}

export function HandoffView({
  edge,
  people,
  title,
  open,
}: {
  edge: Handoff
  people: ScenePerson[]
  title: string
  open: () => void
}) {
  const from = people.find((p) => p.id === edge.from),
    to = people.find((p) => p.id === edge.to)
  if (!from || !to) return null
  return (
    <>
      <svg className="handoff-arc" aria-hidden="true">
        <path className="arc-shadow" />
        <path className="arc-thread" />
      </svg>
      <button
        className="arc-pin"
        title={'查看交接工单 · 修订 ' + edge.revisionId}
        aria-label="查看交接修订"
        onClick={open}
      >
        <GitCommitIcon />
        {edge.revisionId.slice(0, 7)}
      </button>
      <div className="handoff-note" role="status">
        <div className="relay">
          <Avatar p={from} size={34} />
          <ArrowRightIcon />
          <Avatar p={to} size={34} />
        </div>
        <div>
          <small>{title}</small>
          <strong>
            {from.name} → {to.name} · {to.label || '已接收修订'}
          </strong>
        </div>
        <button onClick={open}>查看交接工单</button>
      </div>
    </>
  )
}
