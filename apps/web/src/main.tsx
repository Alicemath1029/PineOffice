import { lazy, Suspense, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import { teamLimit } from '../../../packages/shared/space.js'
import { defaultRoom } from '../../../packages/shared/room.js'
import { areaDecor, areaPeople, areas, currentArea, rememberArea, slotName, stationsFor } from './space.js'
import { AreaBar, SpaceInfo } from './zones.js'
import { SceneDock } from './scene/dock.js'
import { Workbench } from './workbench.js'
import { Center, isPanel, type Panel } from './center.js'
import { EmergencyDialog, useEmergency } from './emergency.js'
import type { ScreenSource } from './scene/reading.js'
import { type ReaderBack, Monitor, useDeskDisplays, preferredRun } from './monitor.js'
import {
  CubeIcon,
  PackageIcon,
  DotsThreeIcon,
  SidebarSimpleIcon,
  SquaresFourIcon,
  NotebookIcon,
  TreeEvergreenIcon,
  CaretDownIcon,
  CaretLeftIcon,
  CaretUpIcon,
  EyeIcon,
  EyeSlashIcon,
  ArrowsOutSimpleIcon,
  ArrowsInSimpleIcon,
  ArrowLeftIcon,
  BuildingsIcon,
  StorefrontIcon,
  MinusIcon,
  ActivityIcon,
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
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  CompassIcon,
  HouseLineIcon,
  DeskIcon,
  CrosshairSimpleIcon,
  BellIcon,
  ArrowRightIcon,
  KeyboardIcon,
  LockKeyIcon,
  StopCircleIcon,
} from '@phosphor-icons/react'
import type { Lobby, Snapshot, Task } from '../../../packages/shared/index.js'
import { useStudio, useDetail, useHistory, client } from './client.js'
import { Avatar, Empty, Modal, Timeline, Logo, peopleFor, prettyTime, usePreference } from './ui.js'
import { handoffsFor } from './scene/records.js'
import { unresolvedBugs, type SceneDefect } from './scene/bugs.js'
import type { OfficeSceneProps, ScenePerson } from './scene/types.js'
import { type ProgressView, Progress, TaskRow, useCompact, useTaskBack } from './task-list.js'
import { GlobalSearch, SearchButton } from './task-search.js'
import { ActiveTickets, HandoffView, useStudioClock } from './scene/studio.js'
import './office.css'
import './studio.css'
import './reading.css'
import { DisplayScreen } from './showcase.js'
import { roomAddress } from './buildings.js'
import { revealArrival } from './lodge/arrival.js'

const FloorOverview = lazy(() => import('./floor-overview.js'))
const Lodge = lazy(() => import('./lodge.js'))
const Gallery = lazy(() => import('./gallery.js').then((m) => ({ default: m.Gallery })))

const Notes = lazy(() => import('./notes.js').then((m) => ({ default: m.Notes })))
const TaskDialog = lazy(() => import('./tasks.js').then((m) => ({ default: m.TaskDialog })))
const OfficesDialog = lazy(() => import('./offices.js').then((m) => ({ default: m.OfficesDialog })))
const NewTask = lazy(() => import('./dispatch.js').then((m) => ({ default: m.NewTask })))
const OfficeScene = lazy(() => import('./scene/OfficeScene.js'))
type View = OfficeSceneProps['view']
type Layer =
  | 'newRoom'
  | 'gallery'
  | 'monitor'
  | Panel
  | 'emergency'
  | 'search'
  | 'new'
  | 'brief'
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
  { id: 'progress', label: '进度', Icon: ActivityIcon },
  { id: 'team', label: '团队', Icon: UsersIcon },
  { id: 'tasks', label: '工单', Icon: ClipboardTextIcon },
  { id: 'events', label: '动态', Icon: ClockCounterClockwiseIcon },
] as const
function Status({ person }: { person: ScenePerson }) {
  return (
    <span className={'person-status ' + person.status}>
      <i />
      {person.label ?? staffLabels[person.status]}
    </span>
  )
}
export default function Studio({ s, lobby }: { s: Snapshot; lobby: Lobby }) {
  const { network, error, lastSync, office, paging, missing, destination } = useStudio()
  const online = network === 'online'
  const w = s.workspace
  const [view, setView] = useState<View>('overview'),
    [selected, choose] = useState<string | null>(null)
  const [evidence, focusEvidence] = useState<SceneDefect>()
  const compact = useCompact()
  const [focusSearch, setFocusSearch] = useState(false)
  const [plannedGoal, setPlannedGoal] = useState<string>()
  const rooms = lobby.workspaces
  const room = rooms.find((r) => r.id === w.id)
  const landing = typeof destination === 'object' ? destination : undefined
  const [building, setBuilding] = useState(!!landing?.building)
  const lodgeBack = useRef<(() => void) | null>(null)
  const galleryBack = useRef<{ nested: boolean; back: () => void } | null>(null)
  const [galleryTarget, setGalleryTarget] = useState<{ id?: string; projects?: boolean }>(() => ({
    id: landing?.itemId,
  }))
  const [returnGallery, setReturnGallery] = useState(false)
  const startInOffice = !!destination || !compact || !lobby.remote
  const [layer, show] = useState<Layer>(landing?.gallery ? 'gallery' : null),
    [taskId, selectTask] = useState(''),
    [tab, setTab] = useState<(typeof tabs)[number]['id']>(startInOffice ? 'team' : 'progress')
  const [progress, setProgress] = useState<ProgressView>({ query: '', selected: '' })
  const progressPosition = useRef(0)
  const scrollArea = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!compact || tab !== 'progress' || !scrollArea.current) return
    // Narrow layouts scroll the page. The tablet layout scrolls its own list.
    if (getComputedStyle(scrollArea.current).overflowY === 'visible')
      window.scrollTo(0, progressPosition.current)
    else scrollArea.current.scrollTop = progressPosition.current
  }, [compact, tab])
  const [officeOpen, setOfficeOpen] = useState(startInOffice)
  const [filter, setFilter] = useState<'all' | 'open' | 'done'>('all')
  const [list, toggleList] = usePreference('list'),
    [reduced, toggleMotion] = usePreference(
      'reduced',
      matchMedia('(prefers-reduced-motion: reduce)').matches,
    )
  const [mute, toggleMute] = usePreference('mute')
  const [expanded, expand] = useState(false),
    [fallback, fallbackToList] = useState(false)
  const [quiet, setQuiet] = useState(false)
  const [reaction, effect] = useState<OfficeSceneProps['reaction']>()
  const [toast, notify] = useState(''),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const zoom = useRef<((action: 'in' | 'out' | 'fit') => void) | null>(null)
  const orbit = useRef<NonNullable<OfficeSceneProps['orbitControl']>['current']>(null)
  const [sceneReady, setSceneReady] = useState(false)
  const [turned, setTurned] = useState(false)
  const [wholeRoom, setWholeRoom] = useState(false)
  const projection = useRef<NonNullable<OfficeSceneProps['screenProjection']>['current']>(null)
  const reader = useRef<ReaderBack>(null)
  const [source, setSource] = useState<ScreenSource>()
  const [returnMonitor, setReturnMonitor] = useState(false)
  const [openedRevision, setOpenedRevision] = useState<string>()
  const parked = layer === 'task' && returnMonitor
  const [monitorTarget, setMonitorTarget] = useState<{
    employeeId: string
    runId?: string
    taskId?: string
  }>()
  const scaleLabel = useRef<HTMLButtonElement>(null)
  const zoomIn = useRef<HTMLButtonElement>(null)
  const zoomOut = useRef<HTMLButtonElement>(null)
  const before = useRef<View>('overview')
  const bugs = useMemo(() => unresolvedBugs(s), [s])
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
  const deskOnly = !officeOpen || (compact && tab !== 'team' && !expanded)
  const desktop = deskOnly && !compact
  const immersive = !deskOnly && !inList
  const [showTeam, setShowTeam] = useState(false)
  const drawer = immersive && !expanded && (showTeam || tab !== 'team')
  const shelf = immersive && !drawer && !expanded
  const stage = useRef<HTMLElement>(null)
  const panelOrigin = useRef<'team' | 'tasks' | null>(null)
  useEffect(() => {
    // The dock unmounts while its drawer is open. Restore the corresponding
    // button only when returning to the dock, never over a dialog or a desk.
    if (drawer || !panelOrigin.current) return
    if (shelf && !layer) {
      stage.current
        ?.querySelector<HTMLButtonElement>('[data-panel="' + panelOrigin.current + '"]')
        ?.focus({ preventScroll: true })
    }
    panelOrigin.current = null
  }, [drawer, shelf, layer])
  const clock = useStudioClock(s.room, immersive)
  const { space } = s
  const [preferred, prefer] = useState(() => currentArea(w.id, space))
  const [floorOpen, viewFloor] = useState(false)
  useEffect(() => {
    if (!space?.dynamic || !online) return
    // Read back the authoritative assignment when a visit or its hold ends.
    // Normal polling also covers clock skew and suspended tabs.
    const now = Date.now()
    const next = Math.min(...space.slots.map((p) => p.presentUntil ?? p.heldUntil ?? Infinity))
    if (!Number.isFinite(next) || next <= now || next - now > 20_000) return
    const timer = window.setTimeout(() => void client.refresh(), next - now + 100)
    return () => clearTimeout(timer)
  }, [space, online])
  const area = currentArea(w.id, space, preferred)
  const zones = areas(space)
  const slotFor = (id: string) => space?.slots.find((p) => p.employeeId === id)
  const here = !space || space.slots.some((p) => p.area === area && p.present && p.employeeId === selected)
  const activeView = inList || (view === 'desk' && !here) ? 'overview' : view
  useLayoutEffect(() => {
    if (space) rememberArea(w.id, area)
    if (area !== preferred) prefer(area)
  }, [area, preferred, w.id, space])
  const atDesk = activeView === 'desk'
  const roomOverview = sceneReady && !inList && activeView === 'overview' && wholeRoom
  const people = useMemo(() => {
    const roster = peopleFor(s)
    if (online && !locked) return roster
    return roster.map((p) => ({
      ...p,
      status: 'error' as const,
      stopped: true,
      label: locked ? '已急停' : '连接中断',
    }))
  }, [s, online, locked])
  const staffTask = (p: ScenePerson) => s.tasks.find((t) => t.id === p.taskId)
  const display = useDeskDisplays(
    s,
    people,
    !building && !deskOnly && !inList && !layer && online && !locked,
    activeView === 'desk' ? selected : null,
    area,
  )
  const stations = useMemo(() => stationsFor(display, space, area), [display, space, area])
  const occupants = areaPeople(display, space, area)
  const present = space ? display.filter((p) => slotFor(p.id)?.present) : display
  const zoneTasks =
    zones.length <= 1
      ? active
      : active.filter((task) => {
          const person = present.find((p) => p.taskId === task.id)
          const slot = slotFor(person?.id ?? task.employeeId)
          return slot?.present ? slot.area === area : area === 0
        })
  const empty = space?.dynamic && !people.length
  const firstPrompt =
    !owner && empty
      ? '等待项目所有者组队'
      : space?.dynamic && s.initialRequest
        ? '继续编辑需求'
        : empty
          ? '第一件事，想做什么？'
          : undefined
  const current = display.find((p) => p.id === selected)
  const visiting = atDesk ? current : undefined
  const switching = atDesk && current && present.length > 1
  const seatIndex = current ? present.indexOf(current) : -1
  const adjacent = (step: number) => present[(seatIndex + step + present.length) % present.length]
  const teamTitle = useRef<HTMLHeadingElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected && (!current || (view === 'desk' && !here))) {
      choose(null)
      setView('overview')
      teamTitle.current?.focus({ preventScroll: true })
    }
  }, [selected, current, view, here])
  useEffect(() => {
    if (atDesk && !deskOnly) backButton.current?.focus({ preventScroll: true })
  }, [atDesk, deskOnly])

  // A handoff is an explicit, temporary look at the selected ticket. Clear
  // it immediately on navigation, disconnection or a change of evidence.
  const [handoff, highlight] = useState<string>()
  const edge = useMemo(() => {
    if (!online || locked || inList || !(layer === 'task' || handoff)) return
    return handoffsFor(s, taskId).find(
      (e) =>
        (!handoff || e.runId + '/' + e.revisionId === handoff) &&
        (!space ||
          [e.from, e.to].every((id) =>
            space.slots.some((slot) => slot.present && slot.area === area && slot.employeeId === id),
          )),
    )
  }, [online, locked, inList, layer, handoff, s, taskId, space, area])
  const pair =
    handoff &&
    !deskOnly &&
    !layer &&
    view === 'overview' &&
    edge &&
    display.every((p) => (p.id !== edge.from && p.id !== edge.to) || !p.stopped)
      ? edge
      : undefined
  const panoramic = expanded && !deskOnly && !inList && activeView === 'overview' && !pair
  const cleanScene = panoramic && quiet
  useEffect(() => {
    if (!panoramic) setQuiet(false)
  }, [panoramic])
  useEffect(() => {
    if (!handoff) return
    if (!pair) {
      highlight(undefined)
      return
    }
    const timeout = window.setTimeout(() => highlight(undefined), 5500)
    return () => window.clearTimeout(timeout)
  }, [handoff, !!pair])
  const [returnTask, setReturnTask] = useState(false)
  const [fromAlerts, setFromAlerts] = useState(false)
  const monitor = (employeeId: string, runId?: string, taskId?: string) => {
    if (parked) {
      setReturnMonitor(false)
      show('monitor')
      return
    }
    setSource(
      immersive && !drawer && !layer
        ? { employeeId, projection, origin: projection.current?.(employeeId) ?? null }
        : undefined,
    )
    const seat = taskId ? undefined : people.find((p) => p.id === employeeId)
    setReturnTask(layer === 'task')
    setMonitorTarget({ employeeId, runId: runId ?? seat?.runId, taskId: taskId ?? seat?.taskId })
    show('monitor')
  }
  const taskMonitor = (t: Task) => {
    const run = preferredRun(s.runs.filter((r) => r.taskId === t.id))
    monitor(run?.employeeId ?? t.employeeId, run?.id, t.id)
  }
  const previous = parked
    ? 'monitor'
    : layer === 'task' && returnGallery
      ? 'gallery'
      : layer === 'task' && fromAlerts
        ? 'alerts'
        : layer === 'monitor' && returnTask
          ? 'task'
          : null
  const close = () => {
    setDraftOwner(undefined)
    setPlannedGoal(undefined)
    if (parked) setReturnMonitor(false)
    show(previous)
  }
  const openGoal = (id: string) => {
    setDraftOwner(undefined)
    setPlannedGoal(id)
    show('goals')
  }
  const open = (id: string, defect?: SceneDefect) => {
    setPlannedGoal(undefined)
    setDraftOwner(undefined)
    setReturnMonitor(false)
    setOpenedRevision(undefined)
    setReturnGallery(layer === 'gallery')
    setFromAlerts(compact && layer === 'alerts')
    focusEvidence(defect)
    selectTask(id)
    show('task')
  }
  const switchArea = (next: number) => {
    viewFloor(false)
    if (next === area || !zones.includes(next)) return
    choose(null)
    setView('overview')
    setTurned(false)
    prefer(next)
  }
  const focus = (id: string) => {
    const location = slotFor(id)
    if (space && !location?.present) {
      const task = display.find((p) => p.id === id)?.taskId
      return task ? open(task) : monitor(id)
    }
    if (location) prefer(location.area)
    setShowTeam(false)
    if (view !== 'desk') before.current = view
    choose(id)
    setView('desk')
    setTab('team')
  }
  const exit = (target = view === 'desk' ? before.current : 'overview') => {
    choose(null)
    setView(target)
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
      kind === 'net' && bugs.length
        ? (occupants.find((p) => p.bug) ?? occupants[0])
        : (visiting ?? occupants[0])
    if (!p) return hint('当前区域暂时没有成员在场')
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
        building ||
        floorOpen ||
        layer ||
        e.defaultPrevented ||
        document.querySelector(':popover-open') ||
        e.isComposing ||
        (e.target instanceof Element &&
          e.target.closest('input,textarea,select,[contenteditable],[role=textbox]'))
      )
        return
      if (e.key === 'Escape' && drawer) {
        setShowTeam(false)
        setTab('team')
        return
      }
      if (
        e.key.toLowerCase() === 'h' &&
        immersive &&
        !drawer &&
        view === 'overview' &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.repeat &&
        !pair
      ) {
        expand(true)
        setQuiet(!cleanScene)
      }
      if (e.key === 'Escape' && view === 'overview' && !e.repeat) {
        if (cleanScene) setQuiet(false)
        else if (roomOverview && !expanded) orbit.current?.toggleWholeRoom()
        else expand(false)
      }
      if (e.key === '/' && !e.altKey && !e.metaKey && !e.ctrlKey && !e.repeat && !expanded) {
        e.preventDefault()
        setFocusSearch(true)
        show('search')
      }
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
  }, [
    layer,
    view,
    online,
    archived,
    expanded,
    cleanScene,
    roomOverview,
    drawer,
    immersive,
    pair,
    building,
    floorOpen,
  ])
  const common = { s, lobby, close }
  const group =
    filter === 'all' ? s.tasks : filter === 'open' ? active : s.tasks.filter((t) => !active.includes(t))
  const project = (panel: Panel) => {
    selectTask('')
    show(panel)
  }
  const [draftOwner, setDraftOwner] = useState<string>()
  const create = () => {
    if (!archived && online) show('new')
  }
  const navigate = (id: typeof tab, listFilter?: typeof filter) => {
    if (compact && tab === 'progress' && id !== tab)
      progressPosition.current = window.scrollY + (scrollArea.current?.scrollTop ?? 0)
    setShowTeam(false)
    if (id === 'tasks' && listFilter) setFilter(listFilter)
    if (id === 'team' || id === 'progress' || compact) {
      setOfficeOpen(id === 'team')
      if (id !== tab) {
        choose(null)
        setView('overview')
        setTurned(false)
        effect(undefined)
      }
    }
    setTab(id)
    if (compact && tab !== id) window.scrollTo(0, 0)
  }
  // Explicitly entering a room (including "查看成果展示屏") needs the window
  // in view. Closing the gallery or the building keeps the previous camera.
  const returnToDisplay = useRef(false)
  useLayoutEffect(() => {
    if (!returnToDisplay.current || layer || building || view !== 'overview') return
    returnToDisplay.current = false
    orbit.current?.resetView()
  }, [building, layer, view])
  const enterRoom = (id: string) => {
    if (id !== w.id) {
      if (online) void client.select(id, 'room')
      else hint('已离线，请在恢复连接后切换项目。')
      return
    }
    returnToDisplay.current = true
    setBuilding(false)
    show(null)
    navigate('team')
    choose(null)
    expand(false)
    setView('overview')
    if (list && !fallback) toggleList()
  }
  useLayoutEffect(() => {
    if (!building && inList) revealArrival(w.id)
  }, [building, inList, w.id])
  const openGallery = (id?: string, projects = false) => {
    setGalleryTarget({ id, projects })
    show('gallery')
  }
  const chooseGallery = (id: string, itemId?: string) => {
    if (id !== w.id) {
      if (online) void client.select(id, { gallery: true, itemId, building })
      return
    }
    openGallery(itemId, building && !itemId)
  }
  const leaveBuilding = () => {
    setBuilding(false)
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('.building-link')?.focus({ preventScroll: true }),
    )
  }
  const mobileVisit = immersive && atDesk && !drawer
  const remoteTeam = !!lobby.remote && immersive && !drawer && !expanded
  useTaskBack(
    compact &&
      (building ||
        floorOpen ||
        layer === 'gallery' ||
        layer === 'task' ||
        layer === 'monitor' ||
        layer === 'alerts' ||
        (!layer && (mobileVisit || remoteTeam))),
    () => {
      if (floorOpen) viewFloor(false)
      else if (layer === 'monitor' && reader.current) reader.current.back()
      else if (layer === 'gallery' && galleryBack.current) galleryBack.current.back()
      else if (layer) close()
      else if (building) {
        const dialog = document.querySelector<HTMLDialogElement>('.lodge dialog[open]')
        if (dialog) dialog.requestClose()
        else if (lodgeBack.current) lodgeBack.current()
        else leaveBuilding()
      } else if (mobileVisit) exit()
      else navigate('progress')
    },
    () =>
      !!previous ||
      (floorOpen && remoteTeam) ||
      (layer === 'gallery' && !!galleryBack.current?.nested) ||
      (building &&
        (!!layer || remoteTeam || mobileVisit || !!document.querySelector('.lodge dialog[open]'))) ||
      (layer === 'monitor' && !!reader.current?.nested) ||
      (!!layer && mobileVisit) ||
      (remoteTeam && !!(layer || mobileVisit)),
  )
  const emergencyButton = local && (
    <button
      className="icon emergency-toggle"
      aria-label={locked ? '查看全局锁定' : '紧急停止'}
      title={locked ? '查看全局锁定' : '紧急停止所有办公室'}
      onClick={() => show('emergency')}
    >
      {locked ? <LockKeyIcon weight="fill" /> : <StopCircleIcon weight="duotone" />}
    </button>
  )
  const collapseTools = immersive && !compact
  const tools = (
    <>
      <button
        className={collapseTools ? 'icon' : 'icon desktop'}
        aria-label={mute ? '开启音效' : '关闭音效'}
        title={mute ? '开启音效' : '关闭音效'}
        onClick={toggleMute}
      >
        {mute ? <SpeakerSlashIcon /> : <SpeakerHighIcon />}
        {collapseTools && <span>{mute ? '开启音效' : '关闭音效'}</span>}
      </button>
      <button className="icon" title="操作帮助" aria-label="操作帮助" onClick={() => show('help')}>
        <QuestionIcon />
        {collapseTools && <span>操作帮助</span>}
      </button>
      <button className="icon" title="项目记忆" aria-label="项目记忆" onClick={() => show('notes')}>
        <NotebookIcon />
        {collapseTools && <span>项目记忆</span>}
      </button>
      {owner && (
        <button className="icon" title="办公室设置" aria-label="办公室设置" onClick={() => show('manage')}>
          <GearSixIcon />
          {collapseTools && <span>办公室设置</span>}
        </button>
      )}
    </>
  )
  const actions = (
    <>
      <SearchButton
        show={() => {
          setFocusSearch(!compact)
          show('search')
        }}
      />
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
    </>
  )
  const team = (
    <>
      <div className="row group-title">
        <h3 tabIndex={-1} data-team-heading ref={teamTitle}>
          项目成员 <small>{people.length}</small>
        </h3>
        <span className="grow" />
        {owner && people.length < (lobby.dynamicEnabled ? teamLimit : 6) && !archived && (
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
      {space && <SpaceInfo s={s} people={present} editable={owner && online && !archived} />}
      {firstPrompt && owner && !archived && (
        <button className="link" disabled={!online} onClick={create}>
          {firstPrompt}
        </button>
      )}
      <div className="staff">
        {display.map((p) => (
          <div key={p.id} className={'staff-line ' + (current === p ? 'selected' : '')}>
            <div className="staff-main">
              <button
                className="person"
                onClick={() =>
                  deskOnly ? choose(p === current ? null : p.id) : p === current ? exit() : focus(p.id)
                }
                aria-pressed={current === p}
              >
                {!p.appearance ? (
                  <span aria-hidden="true" className={'monogram a' + p.seatKey}>
                    {Array.from(p.name).slice(-1)}
                  </span>
                ) : (
                  <Avatar p={p} size={36} />
                )}
                <span className="grow">
                  <strong>{p.name}</strong>
                  <small>
                    {space && slotName(slotFor(p.id)) + ' · '}
                    {p.role}
                  </small>
                </span>
                {!p.stopped && s.meeting?.includes(p.id) ? (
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
    </>
  )
  const collection = (
    <>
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
    </>
  )
  const repository = owner && (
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
  )
  return (
    <div
      className={'app ' + (reduced ? 'still ' : '') + (expanded ? 'expanded' : '')}
      data-mode={desktop ? 'work' : deskOnly ? 'mobile' : 'office'}
      data-studio={immersive ? clock.time : undefined}
      data-reading={layer === 'monitor' && source ? true : undefined}
      data-drawer={drawer || undefined}
      data-quiet={cleanScene || undefined}
      data-workspace={w.id}
      data-cursor={s.cursor}
    >
      <header className="top" inert={building}>
        <div className="studio-brand">
          {!immersive && <Logo />}
          <button
            className="building-link"
            aria-label="办公楼总览"
            title="办公楼总览"
            onClick={() => setBuilding(true)}
          >
            {immersive ? (
              <>
                <ArrowLeftIcon weight="bold" />
                <span>总览</span>
              </>
            ) : (
              <BuildingsIcon weight="duotone" />
            )}
          </button>
          <i className="divider" />
          {owner ? (
            <button className="switch" onClick={() => show('list')} title="切换办公室">
              {s.roots.some((r) => r.sample) ? (
                <StorefrontIcon weight="duotone" />
              ) : (
                <BuildingsIcon weight="duotone" />
              )}
              {immersive && (
                <small className="room-number">{roomAddress(rooms, w.id).replace(' 栋 · ', ' · ')}</small>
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
        </div>
        <span className="grow" />
        <div className="studio-system">
          {room?.showcase && (
            <button
              className="gallery-link"
              aria-label="产物中心"
              title="产物中心"
              onClick={() => openGallery()}
            >
              <PackageIcon weight="duotone" />
              <span>产物中心</span>
              {!!room?.showcase?.count && <b>{room.showcase.count}</b>}
            </button>
          )}
          {immersive && clock.button}
          {!desktop && (!compact || immersive) && !expanded && (
            <button
              className="data-view"
              aria-label={compact ? '进度' : '工作台'}
              title={compact ? '进度' : '工作台'}
              onClick={() => navigate('progress')}
            >
              <SidebarSimpleIcon />
              <span>{compact ? '进度' : '工作台'}</span>
            </button>
          )}
          <button
            className="project-link"
            aria-label="项目中心"
            title="项目中心"
            onClick={() => project('center')}
          >
            <SquaresFourIcon weight="duotone" />
            <span>项目中心</span>
          </button>
          {shelf && (
            <SearchButton
              show={() => {
                setFocusSearch(!compact)
                show('search')
              }}
            />
          )}
          <span
            title={online ? (lobby.remote ? '服务器已连接' : '本地已连接') : '重连中'}
            className={'network ' + (online ? '' : 'down')}
            role="status"
          >
            <i />
            {online ? (lobby.remote ? '服务器已连接' : '本地已连接') : '重连中'}
          </span>
          <i className="divider desktop" />
          {emergencyButton}
          <button className="icon" title="待处理" aria-label="待处理" onClick={() => show('alerts')}>
            <BellIcon />
            {alerts.length + extraPending.length + bugs.length > 0 && <i className="bell-dot" />}
          </button>
          {collapseTools ? (
            <>
              <button
                className="icon"
                aria-label="更多选项"
                title="更多选项"
                popoverTarget="office-options"
              >
                <DotsThreeIcon weight="bold" />
              </button>
              <div
                popover="auto"
                id="office-options"
                onClick={(event) => {
                  if ((event.target as Element).closest('button')) event.currentTarget.hidePopover()
                }}
              >
                {tools}
              </div>
            </>
          ) : (
            tools
          )}
        </div>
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
      <main inert={building} className={deskOnly ? 'desk-only' : undefined}>
        <section
          ref={stage}
          inert={compact && drawer}
          hidden={deskOnly}
          className={'stage ' + (inList ? 'list-mode' : '')}
          data-clean={cleanScene || undefined}
          data-small-team={occupants.length <= 3 || undefined}
          data-area={space && area}
          aria-label="办公室场景"
          onKeyDown={(e) => {
            if (
              !switching ||
              layer ||
              e.defaultPrevented ||
              e.repeat ||
              e.nativeEvent.isComposing ||
              e.ctrlKey ||
              e.altKey ||
              e.metaKey ||
              e.shiftKey ||
              (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')
            )
              return
            e.preventDefault()
            focus(adjacent(e.key === 'ArrowLeft' ? -1 : 1).id)
          }}
        >
          {deskOnly ? null : inList ? (
            <div className="roster-view">
              <div>
                <h2>{w.name}</h2>
                <p>{fallback ? '此设备暂时无法运行三维场景，已切换到工位列表。' : '工位列表'}</p>
              </div>
              {empty &&
                (owner && !archived ? (
                  <button className="primary" disabled={!online} onClick={create}>
                    {firstPrompt}
                  </button>
                ) : (
                  <p>等待项目所有者组队</p>
                ))}
              <div className="roster-grid">
                {display.map((p) => {
                  const t = staffTask(p)
                  return (
                    <button key={p.id} onClick={() => (t ? open(t.id) : monitor(p.id))}>
                      <Avatar p={p} size={68} />
                      <strong>{p.name}</strong>
                      <small>
                        {space && slotName(slotFor(p.id)) + ' · '}
                        {p.role}
                      </small>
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
                workspaceId={w.id}
                room={areaDecor(s.room ?? defaultRoom(), space, area)}
                area={space && area}
                lighting={clock.configured}
                meeting={
                  online && !locked
                    ? s.meeting?.filter((id) => occupants.some((p) => p.id === id))
                    : undefined
                }
                people={stations}
                view={activeView}
                selectedId={selected}
                reaction={reaction}
                screenProjection={projection}
                onPick={pick}
                onExit={exit}
                onFallback={() => fallbackToList(true)}
                onReadyChange={(ready) => {
                  setSceneReady(ready)
                  if (!ready) setWholeRoom(false)
                }}
                onFirstPaint={() => revealArrival(w.id)}
                occluded={building || floorOpen}
                paused={building || floorOpen || (!!layer && layer !== 'meeting') || (compact && drawer)}
                reducedMotion={reduced}
                muted={mute}
                orbitControl={orbit}
                onOrbitChange={setTurned}
                onWholeRoomChange={setWholeRoom}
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
              {occupants.map((p) => (
                <button
                  data-seat-id={p.id}
                  data-handoff={pair && (p.id === pair.from ? 'from' : p.id === pair.to ? 'to' : undefined)}
                  aria-label={'走近' + p.name}
                  className={'nameplate ' + p.status}
                  data-assignment={p.task || undefined}
                  aria-description={[p.label ?? staffLabels[p.status], p.task || p.role].join(' · ')}
                  key={p.id}
                  onClick={() => focus(p.id)}
                >
                  <span className="seat-caption">
                    <i />
                    <strong>{p.name}</strong>
                    {!p.stopped && s.meeting?.includes(p.id) ? (
                      <em>开会中</em>
                    ) : (
                      p.status !== 'idle' && <em>{p.label ?? staffLabels[p.status]}</em>
                    )}
                  </span>
                </button>
              ))}
            </Suspense>
          )}
          {room?.showcase &&
            sceneReady &&
            shelf &&
            view === 'overview' &&
            !turned &&
            !pair &&
            !roomOverview && (
              <DisplayScreen
                rooms={rooms}
                office={room}
                open={openGallery}
                enter={enterRoom}
                online={online}
              />
            )}
          {space && shelf && activeView === 'overview' && !pair && !roomOverview && (
            <AreaBar
              space={space}
              people={present}
              area={area}
              select={switchArea}
              reduced={reduced}
              team={() => setShowTeam(true)}
              overview={() => viewFloor(true)}
            />
          )}
          <div className="stage-top">
            {activeView === 'desk' ? (
              <div className="float-group visit-tools" role="group" aria-label="工位导航">
                <button
                  ref={backButton}
                  aria-label="返回办公室"
                  title="返回办公室 (Esc)"
                  onClick={() => exit()}
                >
                  <ArrowLeftIcon />
                  <span>返回办公室</span>
                </button>
                {switching && (
                  <>
                    <button
                      aria-label="上一个工位"
                      aria-keyshortcuts="ArrowLeft"
                      title={'上一个工位 · ' + adjacent(-1).name + ' (←)'}
                      onClick={() => focus(adjacent(-1).id)}
                    >
                      <CaretLeftIcon weight="bold" />
                    </button>
                    <span className="visit-count" aria-live="polite" aria-atomic="true">
                      <span className="sr-only">{current.name}，工位 </span>
                      {seatIndex + 1} / {present.length}
                    </span>
                    <button
                      aria-label="下一个工位"
                      aria-keyshortcuts="ArrowRight"
                      title={'下一个工位 · ' + adjacent(1).name + ' (→)'}
                      onClick={() => focus(adjacent(1).id)}
                    >
                      <CaretRightIcon weight="bold" />
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="float-group mode-tools">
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
                  aria-label={atDesk ? '工位旋转' : '场景取景与旋转'}
                >
                  {!atDesk && (
                    <button
                      className="view-frame"
                      aria-label={wholeRoom ? '工位取景' : '整屋取景'}
                      title={wholeRoom ? '回到工位取景' : '查看完整办公室'}
                      onClick={() => orbit.current?.toggleWholeRoom()}
                    >
                      {wholeRoom ? <DeskIcon weight="duotone" /> : <HouseLineIcon weight="duotone" />}
                      {wholeRoom ? '工位' : '整屋'}
                    </button>
                  )}
                  <button
                    className="view-home"
                    data-changed={turned}
                    aria-label={atDesk ? '还原工位视角' : '恢复初始视角'}
                    title={
                      atDesk
                        ? '拖动环绕工位，滚轮缩至 100% 后继续向下滚动返回全景。点此还原'
                        : '拖动场景旋转，上下调整俯仰。点此还原'
                    }
                    onClick={() => orbit.current?.resetView()}
                  >
                    <CompassIcon weight="duotone" />
                  </button>
                  <button aria-label="旋转工具" title="旋转与对正" popoverTarget="orbit-actions">
                    <CaretUpIcon weight="bold" />
                  </button>
                  <div popover="auto" id="orbit-actions">
                    <button
                      aria-label={atDesk ? '向左旋转工位' : '向左旋转'}
                      title="向左旋转 30°"
                      onClick={() => orbit.current?.rotate(-Math.PI / 6)}
                    >
                      <ArrowCounterClockwiseIcon weight="bold" />
                    </button>
                    <button
                      aria-label={atDesk ? '向右旋转工位' : '向右旋转'}
                      title="向右旋转 30°"
                      onClick={() => orbit.current?.rotate(Math.PI / 6)}
                    >
                      <ArrowClockwiseIcon weight="bold" />
                    </button>
                    {!atDesk && (
                      <>
                        <button
                          aria-label="45° 斜视"
                          title="切到 45° 斜视"
                          popoverTarget="orbit-actions"
                          popoverTargetAction="hide"
                          onClick={() => orbit.current?.diagonal()}
                        >
                          45°
                        </button>
                        <button
                          className="view-align"
                          aria-label="对正视角"
                          title="对齐最近的墙面，保留俯仰和缩放"
                          onClick={() => orbit.current?.align()}
                        >
                          <CrosshairSimpleIcon weight="bold" />
                        </button>
                      </>
                    )}
                  </div>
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
            {panoramic && (
              <button
                className="floating clean-control"
                title={cleanScene ? '显示场景控件 (Esc)' : '隐藏场景控件和姓名牌'}
                aria-label={cleanScene ? '显示场景控件' : '隐藏场景控件'}
                onClick={() => setQuiet(!quiet)}
              >
                {cleanScene ? <EyeSlashIcon /> : <EyeIcon />}
              </button>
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
          {immersive && !drawer && !pair && !panoramic && !roomOverview && (
            <div className={'stage-bottom' + (visiting ? ' at-station' : '')}>
              {activeView === 'walk' ? (
                <button className="floating controls-help" onClick={() => show('help')}>
                  <KeyboardIcon />
                  WASD 移动 · 拖动环视 · E 查看
                </button>
              ) : (
                <aside className="studio-shelf" aria-label="工作台">
                  {!visiting && !expanded && (
                    <ActiveTickets
                      s={s}
                      tasks={zoneTasks}
                      open={open}
                      people={occupants}
                      focus={focus}
                      issueTaskId={bugs[0]?.taskId}
                      issues={bugs.length}
                      inspect={() => open(bugs[0].taskId, bugs[0])}
                    />
                  )}
                  <SceneDock
                    key={visiting?.id}
                    lobby={lobby}
                    exit={() => exit('overview')}
                    person={visiting}
                    task={visiting && staffTask(visiting)}
                    project={project}
                    monitor={monitor}
                    open={open}
                    create={archived || !online || (empty && !owner) ? undefined : create}
                    react={react}
                    prompt={firstPrompt}
                    vacant={!occupants.length}
                    brief={firstPrompt ? create : () => show('brief')}
                    team={() => {
                      panelOrigin.current = 'team'
                      expand(false)
                      setShowTeam(true)
                    }}
                    tasks={() => {
                      if (!compact) panelOrigin.current = 'tasks'
                      expand(false)
                      navigate('tasks', 'all')
                    }}
                  />
                </aside>
              )}
            </div>
          )}
          {pair && (
            <HandoffView edge={pair} people={display} title={task?.title ?? ''} open={() => open(taskId)} />
          )}
          {toast && (
            <span role="status" className="toast">
              {toast}
            </span>
          )}
        </section>
        {desktop && tab !== 'team' ? (
          <Workbench
            {...{ s, active, lobby, tab, navigate, open, actions, team, repository }}
            enter={() => navigate('team')}
            project={project}
          >
            {collection}
          </Workbench>
        ) : (
          !expanded &&
          (!immersive || drawer) && (
            <aside className={drawer ? 'studio-panel' : undefined} aria-label="工作台">
              <div className="aside-title">
                {compact && (
                  <>
                    <h1>{deskOnly ? '工作台' : '办公室'}</h1>
                    <span className="grow" />
                  </>
                )}
                {deskOnly && (
                  <button
                    className="icon"
                    title="3D 办公室"
                    aria-label="3D 办公室"
                    onClick={() => navigate('team')}
                  >
                    <CubeIcon />
                  </button>
                )}
                {actions}
                {drawer && (
                  <button
                    type="button"
                    className="icon"
                    aria-label="收起工作台"
                    autoFocus={!layer}
                    title="收起工作台"
                    onClick={() => {
                      setShowTeam(false)
                      setTab('team')
                    }}
                  >
                    <ArrowsInSimpleIcon />
                  </button>
                )}
              </div>
              {drawer && compact && (
                <div className="drawer-actions">
                  <button onClick={() => show('notes')}>
                    <NotebookIcon />
                    项目记忆
                  </button>
                  {owner && (
                    <button onClick={() => show('manage')}>
                      <GearSixIcon />
                      办公室设置
                    </button>
                  )}
                  <button onClick={() => show('help')}>
                    <QuestionIcon />
                    操作帮助
                  </button>
                </div>
              )}
              <div className="tabs">
                {(compact ? tabs : tabs.slice(1)).map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    aria-pressed={tab === id}
                    onClick={() => {
                      navigate(id)
                      if (drawer && id === 'team') setShowTeam(true)
                    }}
                  >
                    <Icon weight={tab === id ? 'fill' : 'regular'} />
                    {label}
                    {id === 'tasks' && active.length > 0 && <span aria-hidden="true">{active.length}</span>}
                  </button>
                ))}
              </div>
              <div className="aside-scroll" key={tab} ref={scrollArea}>
                {tab === 'progress' && (
                  <>
                    <Progress s={s} open={open} view={progress} update={setProgress} />
                    {team}
                  </>
                )}
                {tab === 'team' && (
                  <>
                    {team}
                    <div className="row group-title todo-heading">
                      <h3>
                        待办工单 <small>{active.length}</small>
                      </h3>
                      <span className="grow" />
                      <button className="link" onClick={() => navigate('tasks', 'all')}>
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
                    {!compact && s.events.length > 0 && (
                      <section className="office-events">
                        <div className="row group-title">
                          <h3>近期动态</h3>
                          <span className="grow" />
                          <button className="link" onClick={() => navigate('events')}>
                            全部动态
                            <CaretRightIcon />
                          </button>
                        </div>
                        <Timeline s={s} limit={3} open={open} />
                      </section>
                    )}
                  </>
                )}
                {collection}
              </div>
              {repository}
            </aside>
          )
        )}
      </main>
      {floorOpen && (
        <Suspense fallback={null}>
          <FloorOverview
            s={s}
            people={display}
            area={area}
            select={switchArea}
            close={() => viewFloor(false)}
            reduced={reduced}
          />
        </Suspense>
      )}
      {(building || sceneReady) && (
        <Suspense fallback={null}>
          {building ? (
            <Lodge
              orbit={immersive ? orbit : undefined}
              back={lodgeBack}
              paused={!!layer}
              locked={!!locked}
              online={online}
              lobby={lobby}
              current={w.id}
              rooms={rooms}
              enter={enterRoom}
              close={leaveBuilding}
              create={owner && !lobby.readOnly && online ? () => show('newRoom') : undefined}
              reduced={reduced}
              gallery={chooseGallery}
              tools={
                <>
                  {!online && <span role="status">已离线</span>}
                  {emergencyButton}
                </>
              }
            />
          ) : (
            <Lodge preload />
          )}
        </Suspense>
      )}
      <GlobalSearch s={s} open={open} visible={layer === 'search'} focus={focusSearch} close={close} />
      {layer === 'emergency' && local && (
        <EmergencyDialog key={emergency.state?.version} control={emergency} close={close} />
      )}
      {(needsHistory || (layer === 'task' && (!ready || !task))) && (
        <Modal title={layer === 'task' ? '工单详情' : '历史工单'} close={close} tools={emergencyButton}>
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
          initialGoalId={plannedGoal}
          halted={locked || !!emergency.problem || !emergency.state}
          open={open}
          create={create}
        />
      )}
      <Suspense
        fallback={
          <Modal title="打开工作台" close={close}>
            <div className="pad">正在加载…</div>
          </Modal>
        }
      >
        {layer === 'gallery' && (
          <Gallery
            key={w.id}
            s={s}
            lobby={lobby}
            rooms={rooms}
            initial={galleryTarget.id}
            projects={!!galleryTarget.projects}
            close={close}
            back={galleryBack}
            tools={emergencyButton}
            visit={() => enterRoom(w.id)}
            select={(id) => (id !== w.id ? chooseGallery(id) : openGallery())}
            open={(taskId, revisionId, itemId) => {
              open(taskId)
              setOpenedRevision(revisionId)
              setGalleryTarget({ id: itemId })
            }}
          />
        )}
        {layer === 'notes' && <Notes s={s} close={close} selected={current?.id} />}
        {(layer === 'new' || layer === 'brief') && !viewer && (
          <NewTask
            compactStart={layer === 'brief'}
            {...common}
            employee={draftOwner ?? current?.id}
            open={open}
            openGoal={openGoal}
          />
        )}
        {!needsHistory && (layer === 'monitor' || parked) && monitorTarget && (
          <Monitor
            s={s}
            initial={monitorTarget}
            close={close}
            source={source}
            reader={reader}
            still={reduced}
            emergency={emergencyButton}
            parked={parked}
            exitDesk={mobileVisit && source ? () => exit() : undefined}
            open={(id, revision) => {
              open(id)
              setOpenedRevision(revision)
              setReturnMonitor(!returnTask)
              setReturnTask(false)
            }}
            create={
              archived || !online
                ? undefined
                : (id) => {
                    setDraftOwner(id)
                    create()
                  }
            }
          />
        )}
        {layer === 'task' && ready && task && (
          <TaskDialog
            initialRevision={openedRevision}
            tools={parked ? emergencyButton : undefined}
            open={open}
            openGoal={openGoal}
            integrate={
              lobby.storage === 'layerfs'
                ? () => show('versions')
                : !lobby.remote
                  ? () => show('git')
                  : undefined
            }
            handoff={
              edge
                ? () => {
                    show(null)
                    navigate('team')
                    choose(null)
                    setView('overview')
                    expand(false)
                    highlight(edge.runId + '/' + edge.revisionId)
                  }
                : undefined
            }
            monitor={() => taskMonitor(task)}
            goal={local && task.goalId && lobby.storage === 'layerfs' ? () => show('goals') : undefined}
            {...common}
            returnLabel={
              returnGallery
                ? '返回产物中心'
                : parked
                  ? '返回电脑'
                  : compact
                    ? fromAlerts
                      ? '返回待处理'
                      : mobileVisit
                        ? '返回工位'
                        : '返回工作台'
                    : undefined
            }
            manage={() => show('board')}
            key={task.id}
            evidence={evidence}
            t={task}
          />
        )}
        {owner && layer === 'newRoom' && <OfficesDialog {...common} initial="new" />}
        {owner && (layer === 'list' || layer === 'manage' || layer === 'hire') && (
          <OfficesDialog {...common} initial={layer} />
        )}
      </Suspense>
      {layer === 'alerts' && (
        <Modal title="待处理" close={close}>
          <div className="pad stack">
            {alerts.map((t) => (
              <TaskRow s={s} t={t} open={open} key={t.id} portrait />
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
            <h3>工作台</h3>
            <p>
              点击工单状态查看对应任务，点成员旁的电脑图标查看执行过程。按 /
              打开全局搜索，组合关键词、负责人、状态和日期进行查询。{!viewer && '按 N 新建工单。'}
            </p>
            <h3>项目房间与成果</h3>
            <p>
              点击办公楼总览切换项目，每栋最多四层。点击成果展示屏查看当前版本，进入产物中心查找历史交付与工单。固定上屏不会验收或发布交付。
            </p>
            <h3>3D 办公室</h3>
            <p>
              在场景中点名字走近工位，点显示器查看电脑。点底部的「团队」展开成员列表，点「互动」打开道具。点时钟可以临时切换光照。点顶部「工作台」切换数据视图，点侧栏的「3D
              办公室」回到场景。手机上用「团队」和「进度」切换。
            </p>
            <h3>旋转与查看电脑</h3>
            <p>
              点「整屋」查看完整办公室，点「工位」回到工位取景。左右拖动旋转，接近墙面正向或 45°
              斜角时松手自动对齐。点指南针旁的箭头可选「45°
              斜视」或「对正视角」。上下拖动调整俯仰。用滚轮或双指缩放，按住 Shift
              拖动或双指拖动平移。点击指南针还原视角。按 H 或在展开总览后点眼睛隐藏控件和姓名牌，按 Esc
              恢复。
            </p>
            <p>
              走近员工后，左右拖动环绕工位，上下调节俯角，滚轮或双指缩放。工位在 100%
              或更小时，向下滚动滚轮即可返回原来的办公室全景。点工位导航的箭头或使用左右方向键切换工位。点指南针恢复工位特写。点员工的显示器，或工作台姓名旁的电脑图标，查看该员工每次执行的步骤、终端摘要、代码变化和验收截图。
            </p>
            <h3>巡视办公室</h3>
            <p>
              选择总览中的名字走近员工。巡视时拖动画面转头，用 WASD 或方向键移动，靠近后按 E 查看。按 Esc
              返回。
            </p>
            {owner ? (
              <>
                {lobby.planningEnabled && (
                  <>
                    <h3>智能规划</h3>
                    <p>
                      在「新建工单」选择「智能规划」并描述目标。本地预览不调用模型。也可以单独授权模型拟订计划，再核对分工与调用次数。研发目标需在本机另行授权。
                    </p>
                  </>
                )}
                {lobby.generalEnabled && (
                  <>
                    <h3>安排通用任务</h3>
                    <p>
                      在「新建工单」选择「通用任务」，填写需求和验收标准。可以自动安排人数，也可以指定人数。核对本轮角色、分工与模型后再授权执行。
                    </p>
                  </>
                )}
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
