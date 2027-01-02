import { Portrait } from './portrait.js'
import { useStudio } from './client.js'
import { defaultAppearance } from '../../../packages/shared/staff.js'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  XIcon,
  ArrowLeftIcon,
  MonitorIcon,
  WarningCircleIcon,
  StopCircleIcon,
  LockKeyIcon,
  TargetIcon,
  FlaskIcon,
  BugBeetleIcon,
  CheckCircleIcon,
  ClockIcon,
  PencilSimpleLineIcon,
  NotebookIcon,
  ClipboardTextIcon,
  GearSixIcon,
  QuestionIcon,
  BellIcon,
  BuildingsIcon,
  UserPlusIcon,
  ArrowUpRightIcon,
  MagnifyingGlassIcon,
} from '@phosphor-icons/react'
import {
  type Task,
  type Snapshot,
  type Employee,
  type Run,
  unfinished,
  statusLabel,
} from '../../../packages/shared/index.js'
import { stationRecords } from './scene/records.js'
import type { ScenePerson } from './scene/types.js'
export const prettyTime = (n: number) =>
  new Date(n).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export const live = (r: Run) => unfinished.includes(r.status)
export const latestChecks = (s: Snapshot, v: string) => {
  const suite = s.runs.find((r) => r.revisionId === v && r.mode === 'verify')
  return s.checks.filter((c) => c.runId === suite?.id)
}
export const hasDefect = (s: Snapshot, t: Task) =>
  !!t.currentRevisionId && latestChecks(s, t.currentRevisionId).some((c) => c.status === 'failed')
export const forTask = (s: Snapshot, t: Task) => s.runs.filter((r) => r.taskId === t.id)
export function peopleFor(s: Snapshot): ScenePerson[] {
  return stationRecords(s).map(({ person: p, task, run, defects, ...signal }) => {
    const look = s.staff?.find((a) => p.id === a.id)?.appearance
    return {
      ...p,
      ...signal,
      appearance:
        look && JSON.stringify(look) !== JSON.stringify(defaultAppearance(p.seatKey)) ? look : undefined,
      task: task?.title ?? '',
      taskId: task?.id,
      runId: run?.id,
      bug: defects.length > 0,
      defects,
    }
  })
}
export function Avatar({ p, size = 46 }: { p: Employee; size?: number }) {
  const avatar = useStudio().office?.staff?.find((m) => m.id === p.id)?.appearance
  const customized = avatar && JSON.stringify(avatar) !== JSON.stringify(defaultAppearance(p.seatKey))
  return (
    <span className={'avatar a' + p.seatKey} style={{ width: size, height: size }}>
      {customized || Number(p.seatKey) > 6 ? (
        <Portrait seat={p.seatKey} appearance={avatar ?? defaultAppearance(p.seatKey)} />
      ) : (
        <img width={size} height={size} src={'/portraits/' + p.seatKey + '.png'} alt="" />
      )}
    </span>
  )
}
export function Warning({ text }: { text?: string }) {
  return text ? (
    <div className="warning" role="alert">
      <WarningCircleIcon size={19} />
      <span>{text}</span>
    </div>
  ) : null
}
export function Badge({ task, s }: { task: Task; s: Snapshot }) {
  const issue = hasDefect(s, task) && task.status === 'in_review'
  const Icon = issue
    ? BugBeetleIcon
    : task.status === 'accepted'
      ? CheckCircleIcon
      : task.status === 'draft'
        ? PencilSimpleLineIcon
        : ClockIcon
  return (
    <span className={'badge ' + (issue ? 'problem' : task.status)}>
      <Icon size={14} />
      {issue ? '发现问题' : statusLabel[task.status]}
    </span>
  )
}
const dialogIcons: Record<string, typeof ClipboardTextIcon> = {
  策略改进: FlaskIcon,
  研发目标: TargetIcon,
  紧急停止: StopCircleIcon,
  全局锁定: LockKeyIcon,
  工位屏幕: MonitorIcon,
  项目记忆: NotebookIcon,
  办公室设置: GearSixIcon,
  操作帮助: QuestionIcon,
  待处理: BellIcon,
  全局搜索: MagnifyingGlassIcon,
  归档办公室: BuildingsIcon,
  切换办公室: BuildingsIcon,
  新建办公室: BuildingsIcon,
  添加员工: UserPlusIcon,
}
export function Modal({
  title,
  children,
  close,
  returnLabel,
  cancel = close,
  hidden = false,
  className = '',
  tools,
  handle,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  returnLabel?: string
  cancel?: () => void
  tools?: ReactNode
  handle?: ReactNode
  hidden?: boolean
  className?: string
  wide?: boolean
}) {
  const Icon = dialogIcons[title] ?? ClipboardTextIcon
  const ref = useRef<HTMLDialogElement>(null),
    label = useId()
  const resume = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (hidden) return
    const item = ref.current!
    const prev = document.activeElement as HTMLElement | null
    item.showModal()
    resume.current?.focus({ preventScroll: true })
    // On touch devices a keyboard can overlay the layout viewport. Keep the
    // dialog's own scroll area within the part of the screen still visible.
    const viewport = window.visualViewport
    const fit = () => {
      if (!viewport || viewport.scale !== 1) return
      item.style.setProperty('--visible-height', viewport.height + 'px')
      item.style.setProperty('--visible-top', viewport.offsetTop + 'px')
    }
    fit()
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    return () => {
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
      resume.current =
        document.activeElement instanceof HTMLElement && item.contains(document.activeElement)
          ? document.activeElement
          : null
      item.close()
      prev?.focus({ preventScroll: true })
    }
  }, [hidden])
  return (
    <dialog
      ref={ref}
      className={((wide ? 'wide ' : '') + className).trim()}
      aria-labelledby={label}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && e.repeat) e.preventDefault()
      }}
      onCancel={(e) => {
        e.preventDefault()
        cancel()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <section className="sheet">
        {handle}
        <div className="sheet-title">
          {returnLabel && (
            <button type="button" className="link sheet-return" onClick={close}>
              <ArrowLeftIcon />
              {returnLabel}
            </button>
          )}
          <h2 id={label}>
            {!returnLabel && <Icon weight="duotone" />}
            {title}
          </h2>
          {tools}
          <button type="button" className="icon" aria-label="关闭" onClick={close}>
            <XIcon />
          </button>
        </div>
        <div className="sheet-content">{children}</div>
      </section>
    </dialog>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}
export function usePreference(key: string, init = false): [boolean, () => void] {
  const [value, set] = useState(() => {
    try {
      const saved = localStorage.getItem('pine.' + key)
      return saved === null ? init : saved === '1'
    } catch {
      return init
    }
  })
  return [
    value,
    () => {
      try {
        localStorage.setItem('pine.' + key, value ? '0' : '1')
      } catch {
        /* session-only */
      }
      set(!value)
    },
  ]
}
export function Timeline({
  s,
  limit,
  taskId,
  open,
}: {
  s: Snapshot
  taskId?: string
  limit?: number
  open?: (id: string) => void
}) {
  const events = (taskId ? s.events.filter((e) => e.taskId === taskId) : s.events).slice(0, limit)
  return (
    <div className="timeline">
      {!events.length && <Empty>当前没有近期动态</Empty>}
      {events.map((e) => (
        <div key={e.seq} className="activity">
          <time
            dateTime={new Date(e.createdAt).toISOString()}
            title={new Date(e.createdAt).toLocaleString('zh-CN')}
          >
            {prettyTime(e.createdAt)}
          </time>
          <div>
            <span>{e.message}</span>
            {open && e.taskId && (
              <button className="link" onClick={() => open(e.taskId!)}>
                查看工单
                <ArrowUpRightIcon />
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

export function Logo() {
  return (
    <div className="logo">
      <img src="/mark.svg" width={36} height={36} alt="" />
      <strong>松屿工作室</strong>
    </div>
  )
}
