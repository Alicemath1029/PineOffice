import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Center, isPanel, type Panel } from './center.js'
import { EmergencyDialog, useEmergency } from './emergency.js'
import { Monitor, useDeskDisplays, preferredRun } from './monitor.js'
import { Notes } from './notes.js'
import {
  SquaresFourIcon,
  NotebookIcon,
  TreeEvergreenIcon,
  CaretDownIcon,
  ArrowsOutSimpleIcon,
  ArrowsInSimpleIcon,
  ArrowLeftIcon,
  BuildingsIcon,
  StorefrontIcon,
  MinusIcon,
  ClockIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  GearSixIcon,
  QuestionIcon,
  PlusIcon,
  ClipboardTextIcon,
  ClockCounterClockwiseIcon,
  UsersIcon,
  MonitorIcon,
  CaretRightIcon,
  BugBeetleIcon,
  FootprintsIcon,
  UserPlusIcon,
  GridFourIcon,
  GitBranchIcon,
  PauseIcon,
  CloudSlashIcon,
  CheckCircleIcon,
  ArrowsClockwiseIcon,
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  CompassIcon,
  CrosshairSimpleIcon,
  BellIcon,
  ArrowRightIcon,
  KeyboardIcon,
  LockKeyIcon,
  StopCircleIcon,
} from '@phosphor-icons/react'
import type { Lobby, Snapshot, Task, Employee } from '../../../packages/shared/index.js'
import { useStudio, useDetail, useHistory, client } from './client.js'
import {
  Avatar,
  Badge,
  Empty,
  Modal,
  Timeline,
  Warning,
  peopleFor,
  live,
  prettyTime,
  usePreference,
} from './ui.js'
import { NewTask } from './dispatch.js'
import { TaskDialog } from './tasks.js'
import { OfficesDialog } from './offices.js'
import { unresolvedBugs, type SceneDefect } from './scene/bugs.js'
import type { OfficeSceneProps, ScenePerson } from './scene/types.js'
import './style.css'

const OfficeScene = lazy(() => import('./scene/OfficeScene.js'))
type View = OfficeSceneProps['view']
type Layer =
  | 'monitor'
  | Panel
  | 'emergency'
  | 'new'
  | 'help'
  | 'list'
  | 'manage'
  | 'hire'
  | 'task'
  | 'alerts'
  | 'notes'
  | null
const staffLabels: Record<ScenePerson['status'], string> = {
  idle: '空闲',
  running: '工作中',
  waiting: '待审批',
  queued: '排队中',
  review: '待验收',
  error: '需关注',
}
const tabs = [
  { id: 'team', label: '团队', Icon: UsersIcon },
  { id: 'tasks', label: '工单', Icon: ClipboardTextIcon },
  { id: 'events', label: '动态', Icon: ClockCounterClockwiseIcon },
] as const
function Logo() {
  return (
    <div className="logo">
      <img src="/mark.svg" width={36} height={36} alt="" />
      <strong>松屿工作室</strong>
    </div>
  )
}
function Status({ person }: { person: ScenePerson }) {
  return (
    <span className={'person-status ' + person.status}>
      <i />
      {staffLabels[person.status]}
    </span>
  )
}
function TaskTime({ updated }: { updated: number }) {
  const date = new Date(updated)
  const today = new Date().toDateString() === date.toDateString()
  const stamp = today
    ? prettyTime(updated)
    : date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
  return (
    <time className="task-time" dateTime={date.toISOString()} title={date.toLocaleString('zh-CN')}>
      <ClockIcon />
      {stamp}
    </time>
  )
}
function TaskRow({ s, t, open }: { s: Snapshot; t: Task; open: (id: string) => void }) {
  const { lobby } = useStudio()
  const employee = [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === t.employeeId)!
  return (
    <button className="task-link" onClick={() => open(t.id)}>
      <span className="row">
        <Badge task={t} s={s} />
        <span className="grow" />
        <TaskTime updated={t.updatedAt} />
      </span>
      <strong>{t.title}</strong>
      {t.details && <span className="task-excerpt">{t.details}</span>}
      <span className="row">
        <Avatar p={employee} size={25} />
        <span className="task-assignee grow">
          {employee.name} · {employee.role}
        </span>
        <span className="next">
          {lobby?.account
            ? '查看'
            : t.status === 'draft'
              ? '去派发'
              : t.status === 'changes_requested'
                ? '去返工'
                : '查看'}
          <ArrowRightIcon />
        </span>
      </span>
    </button>
  )
}
function Studio({ s, lobby }: { s: Snapshot; lobby: Lobby }) {
  const { network, error, lastSync, office, paging, missing } = useStudio()
  const online = network === 'online'
  const w = s.workspace
  const [view, setView] = useState<View>('overview'),
    [selected, choose] = useState<string | null>(null)
  const [evidence, focusEvidence] = useState<SceneDefect>()
  const [layer, show] = useState<Layer>(null),
    [taskId, selectTask] = useState(''),
    [tab, setTab] = useState<'team' | 'tasks' | 'events'>('team')
  const [filter, setFilter] = useState<'all' | 'open' | 'done'>('all')
  const [list, toggleList] = usePreference('list'),
    [reduced, toggleMotion] = usePreference(
      'reduced',
      matchMedia('(prefers-reduced-motion: reduce)').matches,
    )
  const [mute, toggleMute] = usePreference('mute')
  const [expanded, expand] = useState(false),
    [fallback, fallbackToList] = useState(false)
  const [reaction, effect] = useState<OfficeSceneProps['reaction']>()
  const [toast, notify] = useState(''),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const zoom = useRef<((action: 'in' | 'out' | 'fit') => void) | null>(null)
  const orbit = useRef<NonNullable<OfficeSceneProps['orbitControl']>['current']>(null)
  const [sceneReady, setSceneReady] = useState(false)
  const [turned, setTurned] = useState(false)
  const [monitorTarget, setMonitorTarget] = useState<{ employeeId: string; runId?: string }>()
  const scaleLabel = useRef<HTMLButtonElement>(null)
  const zoomIn = useRef<HTMLButtonElement>(null)
  const zoomOut = useRef<HTMLButtonElement>(null)
  const before = useRef<View>('overview')
  const people = useMemo(() => peopleFor(s), [s])
  const bugs = useMemo(() => unresolvedBugs(s), [s])
  const current = people.find((p) => p.id === selected)
  const owner = !lobby.account
  const local = owner && !lobby.remote && !lobby.readOnly
  const emergency = useEmergency(local, s.cursor, layer === 'emergency')
  const locked = emergency.state?.stopped
  const viewer = lobby.account?.role === 'viewer'
  const archived = w.status === 'archived' || lobby.readOnly || viewer
  const task = s.tasks.find((x) => x.id === taskId)
  const ready = useDetail(layer === 'task' ? taskId : undefined)
  const beforePage = office?.sync.before
  // These views calculate totals or cross-task references. Read older
  // summaries in pages on entry, before presenting an incomplete choice.
  const needsHistory = useHistory(
    !!layer &&
      ['board', 'versions', 'git', 'goals', 'staff', 'collab', 'meeting', 'monitor'].includes(layer),
  )
  const active = s.tasks.filter((t) => !['accepted', 'answered', 'cancelled'].includes(t.status))
  const approvals = s.approvals.map((a) => s.runs.find((r) => r.id === a.runId)!).filter(Boolean)
  const alerts = s.tasks.filter(
    (t) =>
      approvals.some((r) => r.taskId === t.id) ||
      t.status === 'in_review' ||
      s.runs.some((r) => r.taskId === t.id && r.status === 'unknown'),
  )
  const extraPending = !owner ? [] : lobby.workspaces.filter((o) => o.id !== w.id && o.pending > 0)
  const inList = list || fallback
  const activeView = inList ? 'overview' : view
  const atDesk = activeView === 'desk'
  const staffTask = (p: Employee) => {
    const job =
      s.runs.find((r) => r.employeeId === p.id && live(r) && r.status !== 'queued') ??
      s.runs.find((r) => r.employeeId === p.id && live(r))
    const defect =
      (s.staff?.find((a) => a.id === p.id)?.duties.includes('test') ?? p.seatKey === '02')
        ? bugs[0]
        : undefined
    const record = s.runs.find((r) => r.employeeId === p.id)
    return (
      s.tasks.find((t) => t.id === job?.taskId) ??
      s.tasks.find((t) => t.id === defect?.taskId) ??
      active.find((t) => t.employeeId === p.id) ??
      s.tasks.find((t) => t.id === record?.taskId)
    )
  }
  const display = useDeskDisplays(
    s,
    people,
    !inList && !layer && online,
    activeView === 'desk' ? selected : null,
  )
  const monitor = (employeeId: string, runId?: string) => {
    setMonitorTarget({ employeeId, runId })
    show('monitor')
  }
  const taskMonitor = (t: Task) => {
    const run = preferredRun(s.runs.filter((r) => r.taskId === t.id))
    monitor(run?.employeeId ?? t.employeeId, run?.id)
  }
  const close = () => show(null)
  const open = (id: string, defect?: SceneDefect) => {
    focusEvidence(defect)
    selectTask(id)
    show('task')
  }
  const focus = (id: string) => {
    if (view !== 'desk') before.current = view
    choose(id)
    setView('desk')
    setTab('team')
  }
  const exit = () => {
    choose(null)
    setView(view === 'desk' ? before.current : 'overview')
  }
  const pick: OfficeSceneProps['onPick'] = (id, kind, defectId) => {
    const p = people.find((p) => p.id === id)
    if (!p) return
    if (kind === 'bug') {
      const bug = defectId ? bugs.find((b) => b.id === defectId) : bugs[0]
      if (bug) open(bug.taskId, bug)
      return
    }
    if (kind === 'screen') {
      monitor(id)
      return
    }
    focus(id)
  }
  const hint = (s: string) => {
    notify(s)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => notify(''), 2100)
  }
  const react = (kind: 'coffee' | 'net' | 'hammer') => {
    const p =
      kind === 'net' && bugs.length ? (people.find((p) => p.bug) ?? people[0]) : (current ?? people[0])
    effect({ kind, id: p.id, nonce: performance.now() })
    hint(
      kind === 'coffee'
        ? p.name + ' 收到了热咖啡'
        : kind === 'net'
          ? bugs.length
            ? '点击小虫查看失败证据'
            : '目前没有待处理的小虫'
          : '轻轻敲了一下桌子',
    )
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        layer ||
        e.isComposing ||
        (e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')
      )
        return
      if (e.key === 'Escape' && view === 'overview') expand(false)
      if (e.key === '?' && !e.ctrlKey && !e.metaKey) show('help')
      if (
        e.key.toLowerCase() === 'n' &&
        online &&
        !archived &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.repeat
      ) {
        e.preventDefault()
        show('new')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [layer, view, online, archived])
  const common = { s, lobby, close }
  const group =
    filter === 'all' ? s.tasks : filter === 'open' ? active : s.tasks.filter((t) => !active.includes(t))
  const create = () => {
    if (!archived && online) show('new')
  }
  return (
    <div
      className={'app ' + (reduced ? 'still ' : '') + (expanded ? 'expanded' : '')}
      data-workspace={w.id}
      data-cursor={s.cursor}
    >
      <header className="top">
        <Logo />
        <i className="divider" />
        {owner ? (
          <button className="switch" onClick={() => show('list')} title="切换办公室">
            {s.roots.some((r) => r.sample) ? (
              <StorefrontIcon weight="duotone" />
            ) : (
              <BuildingsIcon weight="duotone" />
            )}
            <strong>{w.name}</strong>
            <CaretDownIcon weight="bold" />
          </button>
        ) : (
          <span className="row switch">
            <BuildingsIcon weight="duotone" />
            <strong>{w.name}</strong>
          </span>
        )}
        {owner && w.status !== 'active' && (
          <button className="space-state" onClick={() => show('manage')}>
            <PauseIcon />
            {archived ? '已归档' : '暂停派单'}
          </button>
        )}
        <span className="grow" />
        <button
          className="project-link"
          aria-label="项目中心"
          title="项目中心"
          onClick={() => {
            selectTask('')
            show('center')
          }}
        >
          <SquaresFourIcon weight="duotone" />
          <span>项目中心</span>
        </button>
        <span className={'network ' + (online ? '' : 'down')} role="status">
          <i />
          {online ? '本地已连接' : '重连中'}
        </span>
        <i className="divider desktop" />
        <button
          className="icon desktop"
          aria-label={mute ? '开启音效' : '关闭音效'}
          title={mute ? '开启音效' : '关闭音效'}
          onClick={toggleMute}
        >
          {mute ? <SpeakerSlashIcon /> : <SpeakerHighIcon />}
        </button>
        {local && (
          <button
            className="icon emergency-toggle"
            aria-label={locked ? '查看全局锁定' : '紧急停止'}
            title={locked ? '查看全局锁定' : '紧急停止所有办公室'}
            onClick={() => show('emergency')}
          >
            {locked ? <LockKeyIcon weight="fill" /> : <StopCircleIcon weight="duotone" />}
          </button>
        )}
        <button className="icon" title="操作帮助" aria-label="操作帮助" onClick={() => show('help')}>
          <QuestionIcon />
        </button>
        <button className="icon" title="项目记忆" aria-label="项目记忆" onClick={() => show('notes')}>
          <NotebookIcon />
        </button>
        <button className="icon" title="待处理" aria-label="待处理" onClick={() => show('alerts')}>
          <BellIcon />
          {alerts.length + extraPending.length + bugs.length > 0 && <i className="bell-dot" />}
        </button>
        {owner && (
          <button
            className="icon"
            title="办公室设置"
            aria-label="办公室设置"
            onClick={() => show('manage')}
          >
            <GearSixIcon />
          </button>
        )}
      </header>
      {locked && (
        <div className="offline emergency-banner" role="alert">
          <LockKeyIcon weight="fill" />
          <span className="grow">已紧急停止 · 所有办公室锁定</span>
          <button className="link" onClick={() => show('emergency')}>
            查看与解除
          </button>
        </div>
      )}
      {lobby.readOnly && (
        <div className="offline" role="alert">
          <LockKeyIcon />
          {lobby.account
            ? lobby.account.name + ' · 项目访客，仅限查看。'
            : '数据升级未完成，已回滚。当前仅可查看历史，派单和写操作已停用。'}
        </div>
      )}
      {!online && (
        <div className="offline" role="alert">
          <CloudSlashIcon />
          {error} · 最后同步 {prettyTime(lastSync)}
        </div>
      )}
      <main>
        <section className={'stage ' + (inList ? 'list-mode' : '')} aria-label="办公室场景">
          {inList ? (
            <div className="roster-view">
              <div>
                <h2>{w.name}</h2>
                <p>{fallback ? '此设备暂时无法运行三维场景，已切换到工位列表。' : '工位列表'}</p>
              </div>
              <div className="roster-grid">
                {people.map((p) => {
                  const t = staffTask(p)
                  return (
                    <button key={p.id} onClick={() => (t ? open(t.id) : monitor(p.id))}>
                      <Avatar p={p} size={68} />
                      <strong>{p.name}</strong>
                      <small>{p.role}</small>
                      <Status person={p} />
                      {t && <span>{t.title}</span>}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="boot">
                  <TreeEvergreenIcon weight="duotone" />
                  正在布置工位…
                </div>
              }
            >
              <OfficeScene
                room={s.room}
                meeting={s.meeting}
                people={display}
                view={view}
                selectedId={selected}
                reaction={reaction}
                onPick={pick}
                onExit={exit}
                onFallback={() => fallbackToList(true)}
                onReadyChange={setSceneReady}
                paused={!!layer && layer !== 'meeting'}
                reducedMotion={reduced}
                muted={mute}
                orbitControl={orbit}
                onOrbitChange={setTurned}
                zoomControl={zoom}
                onZoom={(percent) => {
                  const label = scaleLabel.current
                  if (!label) return
                  label.textContent = percent + '%'
                  label.parentElement?.setAttribute('data-zoomed', String(percent > 100))
                  if (zoomOut.current) zoomOut.current.disabled = percent <= (atDesk ? 75 : 100)
                  if (zoomIn.current) zoomIn.current.disabled = percent >= (atDesk ? 170 : 260)
                }}
              />
              {people.map((p) => (
                <button
                  data-seat-id={p.id}
                  aria-label={'走近' + p.name}
                  className={'nameplate ' + p.status}
                  key={p.id}
                  onClick={() => focus(p.id)}
                >
                  <i />
                  <strong>{p.name}</strong>
                  <em>
                    {p.status === 'idle'
                      ? p.role.replace('工程师', '').replace('专员', '')
                      : staffLabels[p.status]}
                  </em>
                </button>
              ))}
            </Suspense>
          )}
          <div className="stage-top">
            {activeView === 'desk' ? (
              <button className="floating" onClick={exit}>
                <ArrowLeftIcon />
                返回办公室
              </button>
            ) : (
              <div className="float-group">
                {!fallback && (
                  <>
                    <button
                      aria-pressed={!inList && view === 'overview'}
                      onClick={() => {
                        if (list) toggleList()
                        choose(null)
                        setView('overview')
                      }}
                    >
                      <GridFourIcon weight="fill" />
                      总览
                    </button>
                    <button
                      aria-pressed={!inList && view === 'walk'}
                      onClick={() => {
                        if (list) toggleList()
                        choose(null)
                        setView('walk')
                      }}
                    >
                      <FootprintsIcon weight="duotone" />
                      巡视
                    </button>
                  </>
                )}
                <button
                  aria-pressed={inList}
                  onClick={() => {
                    if (!inList) toggleList()
                    choose(null)
                    setView('overview')
                  }}
                >
                  <UsersIcon weight="duotone" />
                  列表
                </button>
              </div>
            )}
            <span className="grow" />
            {sceneReady && !inList && activeView !== 'walk' && (
              <>
                <div
                  className={'float-group orbit-tools' + (atDesk ? ' desk-orbit' : '')}
                  role="group"
                  aria-label={atDesk ? '工位旋转' : '场景旋转'}
                >
                  <button
                    aria-label={atDesk ? '向左旋转工位' : '向左旋转'}
                    title="向左旋转 30°"
                    onClick={() => orbit.current?.rotate(-Math.PI / 6)}
                  >
                    <ArrowCounterClockwiseIcon weight="bold" />
                  </button>
                  <button
                    className="view-home"
                    data-changed={turned}
                    aria-label={atDesk ? '还原工位视角' : '恢复正面视角'}
                    title={
                      atDesk
                        ? '拖动环绕工位，滚轮或双指缩放。点此还原'
                        : '拖动场景旋转，上下调整俯仰。点此还原'
                    }
                    onClick={() => orbit.current?.resetView()}
                  >
                    <CompassIcon weight="duotone" />
                    <span>{turned ? (atDesk ? '还原工位' : '回到正面') : '拖动旋转'}</span>
                  </button>
                  <button
                    aria-label={atDesk ? '向右旋转工位' : '向右旋转'}
                    title="向右旋转 30°"
                    onClick={() => orbit.current?.rotate(Math.PI / 6)}
                  >
                    <ArrowClockwiseIcon weight="bold" />
                  </button>
                  {!atDesk && (
                    <button
                      className="view-align"
                      aria-label="对正视角"
                      title="对齐最近的墙面，保留俯仰和缩放"
                      onClick={() => orbit.current?.align()}
                    >
                      <CrosshairSimpleIcon weight="bold" />
                      <span>对正</span>
                    </button>
                  )}
                </div>
                <div className="float-group zoom-tools" role="group" aria-label="场景缩放">
                  <button
                    ref={zoomOut}
                    title="缩小"
                    aria-label="缩小场景"
                    onClick={() => zoom.current?.('out')}
                  >
                    <MinusIcon weight="bold" />
                  </button>
                  <button
                    ref={scaleLabel}
                    title="还原视角"
                    aria-label="还原视角"
                    onClick={() => orbit.current?.resetView()}
                  >
                    100%
                  </button>
                  <button
                    ref={zoomIn}
                    title="放大"
                    aria-label="放大场景"
                    onClick={() => zoom.current?.('in')}
                  >
                    <PlusIcon weight="bold" />
                  </button>
                </div>
              </>
            )}
            <button
              className="floating expand-control"
              title={expanded ? '收起场景' : '展开场景'}
              aria-label={expanded ? '收起场景' : '展开场景'}
              onClick={() => expand(!expanded)}
            >
              {expanded ? <ArrowsInSimpleIcon /> : <ArrowsOutSimpleIcon />}
            </button>
          </div>
          {!inList && (
            <div className={'stage-bottom' + (current ? ' at-station' : '')}>
              {activeView === 'walk' ? (
                <button className="floating controls-help" onClick={() => show('help')}>
                  <KeyboardIcon />
                  WASD 移动 · 拖动环视 · E 查看
                </button>
              ) : (
                <>
                  {current && (
                    <button
                      className="floating desk-open"
                      aria-label="查看电脑"
                      onClick={() => monitor(current.id)}
                    >
                      <MonitorIcon weight="duotone" />
                      查看电脑
                    </button>
                  )}
                  {current && (staffTask(current) || (!archived && online)) && (
                    <button
                      className="floating"
                      onClick={() => {
                        const t = staffTask(current)
                        if (t) open(t.id)
                        else create()
                      }}
                    >
                      <ClipboardTextIcon />
                      {staffTask(current) ? '查看工单' : '安排任务'}
                    </button>
                  )}
                  <div className="float-group toys" role="group" aria-label="互动道具">
                    {(
                      [
                        ['coffee', '送咖啡'],
                        ['net', '捕虫网'],
                        ['hammer', '玩具锤'],
                      ] as const
                    ).map(([key, label]) => (
                      <button key={key} aria-label={label} title={label} onClick={() => react(key)}>
                        <img
                          draggable="false"
                          alt=""
                          width="34"
                          height="34"
                          src={'/portraits/' + key + '.png'}
                        />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
          {toast && (
            <span role="status" className="toast">
              {toast}
            </span>
          )}
        </section>
        {!expanded && (
          <aside aria-label="工作台">
            <div className="aside-title">
              <h1>工作台</h1>
              <span className="grow" />
              {!viewer && (
                <button
                  className="primary"
                  onClick={create}
                  aria-keyshortcuts="N"
                  title="新建工单 (N)"
                  disabled={!online || archived}
                >
                  <PlusIcon weight="bold" />
                  新建工单 <kbd aria-hidden="true">N</kbd>
                </button>
              )}
            </div>
            <div className="tabs">
              {tabs.map(({ id, label, Icon }) => (
                <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
                  <Icon weight={tab === id ? 'fill' : 'regular'} />
                  {label}
                  {id === 'tasks' && active.length > 0 && <span>{active.length}</span>}
                </button>
              ))}
            </div>
            <div className="aside-scroll" key={tab}>
              {tab === 'team' && (
                <>
                  <div className="row group-title">
                    <h3>
                      项目成员 <small>{people.length}</small>
                    </h3>
                    <span className="grow" />
                    {owner && people.length < 6 && !archived && (
                      <button
                        className="icon"
                        title="添加员工"
                        aria-label="添加员工"
                        disabled={!online}
                        onClick={() => show('hire')}
                      >
                        <UserPlusIcon />
                      </button>
                    )}
                  </div>
                  <div className="staff">
                    {people.map((p) => (
                      <div key={p.id} className={'staff-line ' + (current === p ? 'selected' : '')}>
                        <div className="staff-main">
                          <button
                            className="person"
                            onClick={() => (p === current ? exit() : focus(p.id))}
                            aria-pressed={current === p}
                          >
                            <Avatar p={p} size={48} />
                            <span className="grow">
                              <strong>{p.name}</strong>
                              <small>{p.role}</small>
                            </span>
                            {s.meeting?.includes(p.id) ? (
                              <span className="sub">开会中</span>
                            ) : (
                              <Status person={p} />
                            )}
                          </button>
                          <button
                            className="staff-screen"
                            aria-label={'查看' + p.name + '的电脑'}
                            title={'查看' + p.name + '的电脑'}
                            data-active={p.status === 'running'}
                            onClick={() => monitor(p.id)}
                          >
                            <MonitorIcon weight="duotone" />
                          </button>
                        </div>
                        {current === p && (!viewer || staffTask(p)) && (
                          <div className="staff-menu">
                            {staffTask(p) && (
                              <button className="link" onClick={() => open(staffTask(p)!.id)}>
                                <ClipboardTextIcon />
                                查看工单
                              </button>
                            )}
                            {!viewer && (
                              <button className="link" disabled={archived || !online} onClick={create}>
                                <PlusIcon />
                                安排任务
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  {bugs.length > 0 && (
                    <button className="issue-bar" onClick={() => open(bugs[0].taskId, bugs[0])}>
                      <BugBeetleIcon weight="fill" />
                      {bugs.length} 个问题待处理
                      <CaretRightIcon />
                    </button>
                  )}
                  <div className="row group-title todo-heading">
                    <h3>
                      待办工单 <small>{active.length}</small>
                    </h3>
                    <span className="grow" />
                    <button className="link" onClick={() => setTab('tasks')}>
                      全部工单
                      <CaretRightIcon />
                    </button>
                  </div>
                  {active.slice(0, 4).map((t) => (
                    <TaskRow s={s} key={t.id} t={t} open={open} />
                  ))}
                  {!active.length && (
                    <Empty>
                      <CheckCircleIcon />
                      暂无待办工单
                    </Empty>
                  )}
                  <div className="lakeshore" aria-hidden="true" />
                </>
              )}
              {tab === 'tasks' && (
                <>
                  <div className="filters">
                    {(['all', 'open', 'done'] as const).map((id) => (
                      <button key={id} aria-pressed={id === filter} onClick={() => setFilter(id)}>
                        {{ all: '全部', open: '待办', done: '已结束' }[id]}
                      </button>
                    ))}
                  </div>
                  {group.map((t) => (
                    <TaskRow s={s} key={t.id} t={t} open={open} />
                  ))}
                  {!group.length && <Empty>这里还没有工单</Empty>}
                  {beforePage && filter !== 'open' && (
                    <button className="link" disabled={paging || !online} onClick={() => client.more()}>
                      {paging ? '正在读取历史…' : '加载更早的工单'}
                    </button>
                  )}
                </>
              )}
              {tab === 'events' && (
                <>
                  <h3 className="group-title">办公室动态</h3>
                  <Timeline s={s} open={open} />
                </>
              )}
            </div>
            {owner && (
              <button className="aside-footer" onClick={() => show('manage')}>
                <GitBranchIcon weight="duotone" />
                <span>{s.roots.length === 1 ? s.roots[0].name : s.roots.length + ' 个仓库'}</span>
                <span className="grow" />
                <span className="repo-state">
                  {s.roots.length === 1
                    ? !s.roots[0].available
                      ? '未连接'
                      : s.roots[0].sample
                        ? '内置样例'
                        : s.roots[0].accessMode === 'write'
                          ? '可写副本'
                          : '只读'
                    : '管理仓库'}
                </span>
                <CaretRightIcon />
              </button>
            )}
          </aside>
        )}
      </main>
      {layer === 'emergency' && local && (
        <EmergencyDialog key={emergency.state?.version} control={emergency} close={close} />
      )}
      {(needsHistory || (layer === 'task' && (!ready || !task))) && (
        <Modal title={layer === 'task' ? '工单详情' : '历史工单'} close={close}>
          <div className="pad" role="status">
            {!online
              ? error || '等待重新连接…'
              : needsHistory
                ? '正在读取工单摘要，已加载 ' + s.tasks.length + ' 条…'
                : missing === taskId
                  ? '该工单已不可用。'
                  : '正在读取交付与答复…'}
          </div>
        </Modal>
      )}
      {!needsHistory && isPanel(layer) && (
        <Center
          {...common}
          panel={layer}
          show={show}
          initialId={taskId || undefined}
          initialTaskId={taskId || undefined}
          halted={locked || !!emergency.problem || !emergency.state}
          open={open}
          create={create}
        />
      )}
      {layer === 'notes' && <Notes s={s} close={close} selected={current?.id} />}
      {layer === 'new' && !viewer && <NewTask {...common} employee={current?.id} open={open} />}
      {!needsHistory && layer === 'monitor' && monitorTarget && (
        <Monitor
          s={s}
          initial={monitorTarget}
          close={close}
          open={open}
          create={
            archived || !online
              ? undefined
              : (id) => {
                  choose(id)
                  create()
                }
          }
        />
      )}
      {layer === 'task' && ready && task && (
        <TaskDialog
          integrate={() => show(lobby.storage === 'layerfs' ? 'versions' : 'git')}
          monitor={() => taskMonitor(task)}
          goal={local && task.goalId && lobby.storage === 'layerfs' ? () => show('goals') : undefined}
          {...common}
          manage={() => show('board')}
          key={task.id}
          evidence={evidence}
          t={task}
        />
      )}
      {owner && (layer === 'list' || layer === 'manage' || layer === 'hire') && (
        <OfficesDialog {...common} initial={layer} />
      )}
      {layer === 'alerts' && (
        <Modal title="待处理" close={close}>
          <div className="pad stack">
            {alerts.map((t) => (
              <TaskRow s={s} t={t} open={open} key={t.id} />
            ))}
            {bugs.map((b) => (
              <button className="issue-bar" key={b.id} onClick={() => open(b.taskId, b)}>
                <BugBeetleIcon />
                {b.summary}
              </button>
            ))}
            {extraPending.map((o) => (
              <button
                className="choice"
                key={o.id}
                onClick={() => {
                  void client.select(o.id)
                  close()
                }}
              >
                {o.name} · {o.pending} 项审批 <ArrowRightIcon />
              </button>
            ))}
            {!alerts.length && !extraPending.length && !bugs.length && <Empty>暂无审批和验收事项</Empty>}
          </div>
        </Modal>
      )}
      {layer === 'help' && (
        <Modal title="操作帮助" close={close}>
          <div className="pad stack">
            <h3>旋转与查看电脑</h3>
            <p>
              拖动旋转，接近正面、侧面或背面时松手自动对齐。点「对正」可随时对齐最近的墙面，上下拖动调整俯仰。用滚轮或双指缩放，按住
              Shift 拖动或双指拖动平移。点击指南针还原视角。
            </p>
            <p>
              走近员工后，左右拖动环绕工位，上下调节俯角，滚轮或双指缩放。点指南针恢复工位特写，返回办公室保留原来的总览视角。点员工的显示器，或工作台姓名旁的电脑图标，查看该员工每次执行的步骤、终端摘要、代码变化和验收截图。
            </p>
            <h3>巡视办公室</h3>
            <p>
              选择总览中的名字走近员工。巡视时拖动画面转头，用 WASD 或方向键移动，靠近后按 E 查看。按 Esc
              返回。{!viewer && '按 N 新建工单。'}
            </p>
            {owner ? (
              <>
                <h3>第一次交付</h3>
                <p>
                  打开商品页工单进行本地演练。预设补丁会在独立副本运行，测试负责人检查两个视口，交付负责人整理报告。选中不完整修复就能体验返工。
                </p>
                <h3>权限与用量</h3>
                <p>
                  真实模型任务需要授权，会使用相应账号的额度。项目中心可以配置员工、仓库和用量预算。点击道具只触发动画，不会发起任务。切换办公室不会停止已派发的工作。
                </p>
              </>
            ) : (
              <>
                <h3>项目权限</h3>
                <p>
                  {viewer
                    ? '访客可以查看工单、讨论和交付记录。'
                    : '协作者可以创建或编辑草稿、调整优先级、记录讨论、委派任务和添加项目记忆。'}{' '}
                  在项目中心的「访问权限」中可以退出登录。
                </p>
              </>
            )}
            <label className="check">
              <input type="checkbox" checked={reduced} onChange={toggleMotion} />
              减少动态效果
            </label>
            <label className="check">
              <input type="checkbox" checked={!mute} onChange={toggleMute} />
              开启道具音效
            </label>
          </div>
        </Modal>
      )}
    </div>
  )
}
function App() {
  const state = useStudio()
  useEffect(() => {
    void client.boot()
  }, [])
  if (!state.office || !state.lobby)
    return (
      <div className="welcome">
        <section>
          <Logo />
          {state.error ? (
            <>
              <h1>{state.network === 'locked' ? '需要登录入口' : '连接未完成'}</h1>
              <Warning text={state.error} />
              <p>
                在项目目录执行 <code>pnpm start --open</code>，或返回已连接的浏览器窗口。
              </p>
              <button className="primary" onClick={() => void client.boot()}>
                <ArrowsClockwiseIcon />
                重新连接
              </button>
            </>
          ) : (
            <p>正在打开办公室…</p>
          )}
        </section>
      </div>
    )
  return <Studio key={state.space} s={state.office} lobby={state.lobby} />
}
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <div className="welcome">
        <section>
          <Logo />
          <h2>界面暂时无法加载</h2>
          <p>重新载入可以恢复工作台。运行中的任务会在本机继续。</p>
          <button className="primary" onClick={() => location.reload()}>
            重新载入
          </button>
        </section>
      </div>
    ) : (
      this.props.children
    )
  }
}
createRoot(document.getElementById('root')!).render(
  <Guard>
    <App />
  </Guard>,
)
