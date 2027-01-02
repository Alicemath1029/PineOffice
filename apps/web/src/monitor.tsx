import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { SheetHandle } from './scene/SheetHandle.js'
import { useScreenMotion, type ScreenSource } from './scene/reading.js'
import { revisionForRun, verificationFor } from './scene/review.js'
import { Review, type ReviewTarget } from './review.js'
import {
  ActivityIcon,
  WarningCircleIcon,
  ArrowSquareOutIcon,
  CheckCircleIcon,
  ClockIcon,
  CodeIcon,
  DesktopIcon,
  FileCodeIcon,
  ImageIcon,
  PlusIcon,
  TerminalWindowIcon,
  PathIcon,
  ArrowDownIcon,
  ArrowRightIcon,
} from '@phosphor-icons/react'
import {
  runLabel,
  statusLabel,
  type ScreenFrame,
  type Snapshot,
  type Run,
  type MonitorStep,
  type Employee,
} from '../../../packages/shared/index.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import type { ScenePerson } from './scene/types.js'
import {
  computerRecord,
  gestureTracker,
  pinComputer,
  stationRecords,
  type ComputerTarget,
} from './scene/records.js'
import { client, fileUrl, useStudio, useDetail } from './client.js'
import { Avatar, Modal, live, prettyTime } from './ui.js'
import './monitor.css'
export { preferredRun } from './scene/records.js'

type Display = ScreenFrame & Pick<ScenePerson, 'action' | 'actionAt'> & { error?: boolean }
const emptyFrames: Record<string, Display> = {}
const modes = {
  sample: '本地演练',
  read: '只读分析',
  write: '修改副本',
  verify: '交付测试',
  report: '整理报告',
  general: '通用任务',
}
export const modeName = (s: Snapshot, r: Run) =>
  r.mode === 'verify' && s.revisions.some((v) => v.id === r.revisionId && !v.sourceRunId)
    ? '基线检查'
    : r.role || modes[r.mode]
const tabs = [
  { id: 'process', label: '处理过程', Icon: PathIcon },
  { id: 'terminal', label: '终端', Icon: TerminalWindowIcon },
  { id: 'code', label: '代码变更', Icon: CodeIcon },
  { id: 'page', label: '页面', Icon: ImageIcon },
] as const
const categories = {
  phase: { label: '进度', Icon: ActivityIcon },
  tool: { label: '工具', Icon: TerminalWindowIcon },
  change: { label: '变更', Icon: FileCodeIcon },
  check: { label: '检查', Icon: CheckCircleIcon },
  result: { label: '结果', Icon: CheckCircleIcon },
}
const active = (r: Run) => live(r) && r.status !== 'unknown'
const stamp = (at: number) =>
  new Date(at).toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

// Poll only the visible, active computers. Changing tabs, changing workspace or
// completing a run invalidates the old requests, including the last in-flight one.
function useFrames(workspace: string, runs: Run[], paused = false) {
  const { network, lobby, office, space } = useStudio()
  const account = lobby?.account
  const key = JSON.stringify({
    workspace,
    generation: office?.sync.generation,
    account: account?.id,
    role: account?.role,
    jobs:
      network === 'online' && space === workspace
        ? runs.map((r) => [r.id, r.status, active(r), r.taskId, r.employeeId])
        : [],
  })
  const [cache, set] = useState({ key: '', frames: emptyFrames })
  useEffect(() => {
    if (paused) return
    const list = JSON.parse(key).jobs as [string, Run['status'], boolean][]
    if (!list.length) {
      set({ key, frames: emptyFrames })
      return
    }
    let timer: number | undefined,
      epoch = 0
    const refresh = () => {
      clearTimeout(timer)
      const current = ++epoch
      if (document.hidden) {
        set({ key, frames: emptyFrames })
        return
      }
      set((previous) => (previous.key === key ? previous : { key, frames: emptyFrames }))
      const gesture = gestureTracker()
      const poll = async (first: boolean) => {
        await Promise.all(
          list.map(async ([id, status, watch]) => {
            if (!first && !watch) return
            let frame: ScreenFrame | undefined
            try {
              frame = await client.get<ScreenFrame>('/runs/' + encodeURIComponent(id) + '/monitor')
            } catch {
              frame = undefined
            }
            if (current !== epoch) return
            const cue = gesture(id, status, frame, Date.now())
            const next: Display = frame
              ? { code: frame.code, terminal: frame.terminal, steps: frame.steps, ...cue }
              : { terminal: '', code: '', error: true }
            set((previous) => {
              if (current !== epoch || previous.key !== key) return previous
              if (JSON.stringify(next) === JSON.stringify(previous.frames[id])) return previous
              return { key, frames: { ...previous.frames, [id]: next } }
            })
          }),
        )
        if (current === epoch && list.some(([, , watch]) => watch))
          timer = window.setTimeout(() => void poll(false), 1200)
      }
      void poll(true)
    }
    document.addEventListener('visibilitychange', refresh)
    refresh()
    return () => {
      epoch++
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [key, paused])
  return cache.key === key ? cache.frames : emptyFrames
}

// Resolve a station from the executor, never just from the shared task. A
// developer, tester and reporter can all own separate runs for the same ticket.
export function useDeskDisplays(
  s: Snapshot,
  people: ScenePerson[],
  visible: boolean,
  focus: string | null,
  area: number,
) {
  const jobs = useMemo(
    () =>
      people.map((p) => {
        if (
          s.space &&
          !s.space.slots.some((slot) => slot.present && slot.area === area && slot.employeeId === p.id)
        )
          return
        return s.runs.find((r) => r.id === p.runId && r.employeeId === p.id && r.taskId === p.taskId)
      }),
    [people, s.runs, s.space, area],
  )
  const frames = useFrames(
    s.workspace.id,
    visible
      ? jobs.filter((r, i): r is Run => !!r && !people[i].stopped && (active(r) || r.employeeId === focus))
      : [],
  )
  return useMemo(
    () =>
      people.map((person, i): ScenePerson => {
        const job = jobs[i]
        if (!job || !visible || person.stopped) return person
        const frame = frames[job.id]
        if (frame?.error) return { ...person, status: 'error', stopped: true, label: '同步中断' }
        const screenshot =
          person.id === focus &&
          job.mode === 'verify' &&
          job.status === 'completed' &&
          job.revisionId &&
          frame
            ? s.artifacts.find(
                (a) =>
                  a.runId === job.id && a.revisionId === job.revisionId && a.kind === 'screenshot.desktop',
              )
            : undefined
        const last = frame?.steps?.slice(-4).map((v) => v.text) ?? []
        const code = person.id === focus && job.mode !== 'general' ? frame?.code : undefined
        const patch = code
          ?.split('\n')
          .filter(
            (line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---)/.test(line) && /[\p{L}\p{N}]/u.test(line),
          )
          .slice(-3)
        const revision = s.revisions.find((v) => v.sourceRunId === job.id && v.taskId === job.taskId)
        const summary = revision
          ? ['已更改 ' + (revision.fileCount ?? revision.files.length) + ' 个文件']
          : job.mode === 'report' && job.status === 'completed'
            ? ['已整理本轮验证报告']
            : job.mode === 'read' && job.status === 'completed'
              ? ['已完成只读分析']
              : job.mode === 'general' && job.status === 'completed'
                ? ['已完成本轮分工']
                : []
        const checks = s.checks
          .filter((c) => c.runId === job.id && c.revisionId === job.revisionId)
          .slice(-4)
          .map(
            (c) =>
              projectCaseLabel(c.caseId) +
              ' · ' +
              { passed: '通过', failed: '未通过', error: '检查出错' }[c.status],
          )
        const lines = patch?.length
          ? [...patch, ...last.slice(-1)]
          : last.length
            ? last
            : checks.length
              ? checks
              : summary
        const task = s.tasks.find((t) => t.id === job.taskId)
        const prior = task?.status === 'accepted' ? '上次 · 工单已验收 · ' : '上次 · '
        return {
          ...person,
          action: frame?.action,
          actionAt: frame?.actionAt,
          operation: (person.historical ? prior : '') + modeName(s, job) + ' · ' + runLabel[job.status],
          lines: lines.length ? lines : undefined,
          image: screenshot ? fileUrl(s.workspace.id, screenshot.id) : undefined,
        }
      }),
    [people, s, jobs, frames, focus, visible],
  )
}

function Follow({
  children,
  watch,
  styleName,
}: {
  children: ReactNode
  watch: unknown
  styleName: string
}) {
  const element = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const size = useRef({ width: 0, height: 0 })
  const [jump, show] = useState(false)
  const end = () => {
    const box = element.current
    if (box) box.scrollTop = box.scrollHeight
    pinned.current = true
    show(false)
  }
  useLayoutEffect(() => {
    if (pinned.current) end()
  }, [watch])
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      const box = element.current
      if (!box) return
      size.current = { width: box.clientWidth, height: box.clientHeight }
      if (pinned.current) end()
    })
    observer.observe(element.current!)
    return () => observer.disconnect()
  }, [])
  return (
    <div className="agent-follow">
      <div
        ref={element}
        className={styleName + ' agent-scroll'}
        tabIndex={0}
        onScroll={(e) => {
          const box = e.currentTarget
          if (box.clientWidth !== size.current.width || box.clientHeight !== size.current.height) return
          pinned.current = box.scrollHeight - box.clientHeight - box.scrollTop < 32
          show(!pinned.current)
        }}
      >
        {children}
      </div>
      {jump && (
        <button className="agent-jump" onClick={end}>
          <ArrowDownIcon />
          回到最新
        </button>
      )}
    </div>
  )
}

function Steps({ steps, run, failed }: { steps: MonitorStep[]; run: Run; failed: boolean }) {
  const result = run.result.trim()
  const bad = ['failed', 'unknown', 'interrupted'].includes(run.status)
  const Outcome = bad ? WarningCircleIcon : CheckCircleIcon
  const latest = steps.at(-1)
  return (
    <Follow watch={JSON.stringify([steps, result])} styleName="agent-steps">
      <ol>
        {steps.map((step, i) => {
          const warning =
            (bad && step.kind === 'result') ||
            (step.kind === 'check' && /未通过|失败|出错|异常/.test(step.text))
          const label = categories[step.kind].label
          const Icon = warning ? WarningCircleIcon : categories[step.kind].Icon
          return (
            <li key={i + '-' + step.at} className={warning ? 'phase-warning' : 'phase-' + step.kind}>
              <time dateTime={new Date(step.at).toISOString()}>{stamp(step.at)}</time>
              <span className="step-symbol">
                <Icon weight="bold" />
              </span>
              <span className="step-kind">{label}</span>
              <p>{step.text}</p>
            </li>
          )
        })}
        {!!result && result !== latest?.text && (
          <li className={bad ? 'phase-warning' : 'phase-result'}>
            <time>{stamp(run.endedAt ?? run.createdAt)}</time>
            <span className="step-symbol">
              <Outcome weight="bold" />
            </span>
            <span className="step-kind">{bad ? '说明' : run.mode === 'read' ? '答复' : '交付'}</span>
            <p>{result}</p>
          </li>
        )}
      </ol>
      {!steps.length && !result && (
        <div className="agent-nothing">
          {failed ? '读取失败，暂时无法显示本轮记录。' : runLabel[run.status] + ' · 等待步骤记录'}
        </div>
      )}
    </Follow>
  )
}

function DesktopPane({
  s,
  person,
  run,
  frame,
  fromScene,
  onPreview,
}: {
  fromScene: boolean
  onPreview: (exit: (() => void) | null) => void
  s: Snapshot
  person: Employee
  run: Run
  frame?: Display
}) {
  const [choice, select] = useState<(typeof tabs)[number]['id']>()
  const [photo, show] = useState('')
  const [full, enlarge] = useState(false)
  const { network } = useStudio()
  const shots = s.artifacts.filter(
    (a) => a.runId === run.id && a.revisionId === run.revisionId && a.kind.startsWith('screenshot.'),
  )
  const image = shots.find((a) => a.id === photo) ?? shots[0]
  const highlight = fromScene && run.status === 'completed' && run.mode !== 'general'
  const tab = choice ?? (highlight && image ? 'page' : highlight && frame?.code ? 'code' : 'process')
  const revision = revisionForRun(s, run)
  useLayoutEffect(() => {
    onPreview(full && tab === 'page' && image ? () => enlarge(false) : null)
    return () => onPreview(null)
  }, [full, tab, image?.id, onPreview])
  const steps = frame?.steps ?? []
  const lines =
    frame?.terminal?.trim() ||
    steps
      .filter((e) => e.kind === 'tool')
      .map((e) => stamp(e.at) + '  ' + e.text)
      .join('\n')
  const title = s.tasks.find((t) => t.id === run.taskId)?.title
  const error = !!frame?.error || network !== 'online'
  const running = active(run)
  return (
    <div className="agent-window" data-live={!error && running}>
      <div className="agent-caption">
        <DesktopIcon weight="duotone" />
        <span>{person.name}的电脑</span>
        <i />
        <span>{run.role || (run.provider ? providerLabel[run.provider] : modeName(s, run))}</span>
        {revision && (
          <span className="read-revision" title={revision.id}>
            {revision.sourceRunId ? '修订 ' + revision.id.slice(0, 7) : '原始基线'}
          </span>
        )}
        <span className="agent-sync" role="status">
          <b />
          {error ? '同步中断' : running ? '实时同步' : run.status === 'unknown' ? '待核对' : '历史记录'}
        </span>
      </div>
      <div className="agent-subject">
        <h2>{title || '历史工单'}</h2>
        <span className="agent-status">{runLabel[run.status]}</span>
      </div>
      <div className="agent-tabs" role="group" aria-label="电脑窗口">
        {tabs
          .filter((tab) => run.mode !== 'general' || tab.id === 'process')
          .map(({ id, label, Icon }) => (
            <button key={id} aria-pressed={tab === id} onClick={() => select(id)}>
              <Icon />
              {label}
            </button>
          ))}
      </div>
      <div className="agent-work" key={tab}>
        {tab === 'process' ? (
          <Steps steps={steps} run={run} failed={error} />
        ) : tab === 'page' ? (
          image ? (
            <div className="agent-photo">
              {shots.length > 1 && (
                <select
                  aria-label="切换页面截图"
                  value={image.id}
                  onChange={(e) => {
                    enlarge(false)
                    show(e.target.value)
                  }}
                >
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
              <div className="agent-photo-view" key={image.id} data-zoom={full}>
                <button
                  aria-label={full ? '适应窗口' : '查看原始大小'}
                  onClick={() => enlarge(!full)}
                  title={full ? '适应窗口' : '查看原始大小'}
                >
                  <img src={fileUrl(s.workspace.id, image.id)} alt="最近一次验证截图" />
                </button>
              </div>
            </div>
          ) : (
            <div className="agent-nothing">
              <ImageIcon />
              本轮还没有页面截图。请在负责验证的员工电脑上查看截图。
            </div>
          )
        ) : tab === 'terminal' ? (
          lines ? (
            <Follow styleName="agent-shell" watch={lines}>
              <pre>{lines}</pre>
            </Follow>
          ) : (
            <div className="agent-nothing">
              <TerminalWindowIcon />
              {error ? '暂时无法读取终端记录' : !frame ? '正在读取终端记录…' : '本轮暂无可展示的终端命令'}
            </div>
          )
        ) : frame?.code ? (
          <pre className="agent-source" tabIndex={0}>
            {frame.code.split('\n').map((line, i) => (
              <span
                key={i}
                data-op={
                  line.startsWith('+')
                    ? 'add'
                    : line.startsWith('-')
                      ? 'remove'
                      : line.startsWith('@@')
                        ? 'hunk'
                        : ''
                }
              >
                {line || ' '}
              </span>
            ))}
          </pre>
        ) : (
          <div className="agent-nothing">
            <CodeIcon />
            {error ? '暂时无法读取变更记录' : !frame ? '正在读取变更记录…' : '本轮暂无代码变更'}
          </div>
        )}
      </div>
      <div className="agent-meta">
        <span>
          <ClockIcon />
          {prettyTime(run.createdAt)} 开始
        </span>
        <span>
          {error
            ? '暂时无法读取最新记录'
            : tab === 'terminal'
              ? '仅显示命令类型与退出状态'
              : tab === 'code'
                ? '显示本轮差异节选'
                : tab === 'page'
                  ? shots.length
                    ? (full ? '点图还原 · ' : '点图放大 · ') + shots.length + ' 张截图'
                    : '本轮无截图'
                  : steps.length + ' 条执行记录'}
        </span>
      </div>
    </div>
  )
}

function historyLabel(r: Run, s: Snapshot) {
  const date = new Date(r.createdAt)
  const title = s.tasks.find((t) => t.id === r.taskId)?.title ?? '历史工单'
  return (
    date.getMonth() +
    1 +
    '/' +
    date.getDate() +
    ' ' +
    stamp(r.createdAt) +
    ' · ' +
    modeName(s, r) +
    ' · ' +
    title.slice(0, 26)
  )
}
export type ReaderBack = { nested: boolean; back: () => void }
export function Monitor({
  s,
  initial,
  close,
  open,
  create,
  source,
  still,
  emergency,
  reader,
  parked,
  exitDesk,
}: {
  s: Snapshot
  source?: ScreenSource
  still: boolean
  emergency?: ReactNode
  reader: RefObject<ReaderBack | null>
  parked: boolean
  exitDesk?: () => void
  initial: ComputerTarget
  close: () => void
  open: (id: string, revision?: string) => void
  create?: (id: string) => void
}) {
  const records = useMemo(() => stationRecords(s), [s])
  const [target, setTarget] = useState<ComputerTarget>(() => pinComputer(records, initial))
  const { person, runs, latest, run, idleTask } = computerRecord(s, records, target)
  const [review, inspect] = useState<ReviewTarget>()
  const [zoom, showImage] = useState<string>()
  const full = useRef<(() => void) | null>(null)
  const onPreview = useMemo(
    () => (exit: (() => void) | null) => {
      full.current = exit
    },
    [],
  )
  const { surface, dismiss, leaving } = useScreenMotion(source, target.employeeId, still, close)
  const proofButton = useRef<HTMLButtonElement>(null)
  const revision = run && revisionForRun(s, run)
  const back = () => {
    if (zoom) showImage(undefined)
    else if (review) {
      inspect(undefined)
      requestAnimationFrame(() => proofButton.current?.focus({ preventScroll: true }))
    } else if (full.current) full.current()
    else dismiss()
  }
  // A second explicit Back during the closing animation belongs to the desk.
  // A repeated click on the close button must never advance two levels.
  const navigateBack = () => {
    if (leaving.current && exitDesk) {
      close()
      exitDesk()
    } else back()
  }
  useLayoutEffect(() => {
    reader.current = {
      get nested() {
        return !!(review || full.current)
      },
      back: navigateBack,
    }
    return () => {
      reader.current = null
    }
  })
  const ready = useDetail(parked ? undefined : run?.taskId)
  const frames = useFrames(s.workspace.id, run ? [run] : [], parked || !!review)
  const missing = target.runId ? '这次执行已不可用' : '工单已不可用'
  const fixed = !!(target.taskId || target.runId)
  const switcher = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = switcher.current
    const selected = row?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (!row || !selected) return
    const box = selected.getBoundingClientRect()
    const area = row.getBoundingClientRect()
    if (box.left < area.left || box.right > area.right)
      row.scrollLeft += box.left - area.left - (area.width - box.width) / 2
  }, [target.employeeId])
  const roster = person && !s.employees.includes(person) ? [...s.employees, person] : s.employees
  return (
    <Modal
      title={review ? '工单复验' : '工位屏幕'}
      close={back}
      cancel={navigateBack}
      wide
      className={'reader' + (source ? ' from-screen' : '')}
      hidden={parked}
      tools={emergency}
      handle={<SheetHandle label="收起面板" onCollapse={back} />}
    >
      <div
        ref={surface}
        hidden={!!review}
        className="agent-desktop"
        data-employee-id={target.employeeId}
        data-run-id={run?.id ?? ''}
      >
        <div ref={switcher} className="computer-list" role="group" aria-label="切换员工电脑">
          {roster.map((p) => {
            const current = records.find((record) => record.person.id === p.id)
            return (
              <button
                key={p.id}
                aria-label={'查看' + p.name + '的电脑'}
                aria-pressed={p.id === target.employeeId}
                onClick={() => setTarget(pinComputer(records, { employeeId: p.id }))}
              >
                <Avatar p={p} size={34} />
                <span>
                  <strong>{p.name}</strong>
                  <small>{current?.label ?? p.role}</small>
                </span>
                {current?.run && !current.stopped && active(current.run) && <i />}
              </button>
            )
          })}
        </div>
        {!ready ? (
          <div className="reader-loading" role="status">
            {person?.name} · 正在读取执行详情…
          </div>
        ) : person && run ? (
          <DesktopPane
            key={run.id}
            s={s}
            person={person}
            run={run}
            frame={frames[run.id]}
            fromScene={!!source && target.employeeId === source.employeeId}
            onPreview={onPreview}
          />
        ) : (
          <div className="agent-empty">
            {person && <Avatar p={person} size={88} />}
            <h2>{person ? person.name + '的电脑' : '工位已变更'}</h2>
            <p>{!person ? '请选择其他员工' : fixed && !idleTask ? missing : '等待任务'}</p>
            {idleTask && !target.runId && (
              <button onClick={() => open(idleTask.id)}>
                {idleTask.title}
                <ArrowRightIcon />
              </button>
            )}
            {!idleTask &&
              person &&
              create &&
              !target.taskId &&
              !target.runId &&
              s.employees.includes(person) && (
                <button className="primary" onClick={() => create(person.id)}>
                  <PlusIcon />
                  安排任务
                </button>
              )}
          </div>
        )}
        {person && runs.length > 0 && (
          <div className="agent-bottom">
            <select
              value={fixed ? (run?.id ?? 'pinned') : ''}
              aria-label="选择执行记录"
              onChange={(e) => setTarget({ employeeId: person.id, runId: e.target.value || undefined })}
            >
              <option value="">跟随当前 · {latest ? modeName(s, latest) : person.name}</option>
              {fixed && !run && (
                <option disabled value="pinned">
                  {idleTask ? statusLabel[idleTask.status] + ' · ' + idleTask.title : missing}
                </option>
              )}
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {historyLabel(r, s)}
                </option>
              ))}
            </select>
            {run && (
              <button
                className="link"
                onClick={() => {
                  setTarget({ employeeId: person.id, taskId: run.taskId, runId: run.id })
                  open(run.taskId, revision?.id)
                }}
              >
                查看工单
                <ArrowSquareOutIcon />
              </button>
            )}
            {ready && run && revision && (
              <button
                ref={proofButton}
                className="review-return"
                onClick={() => {
                  // Lock both identities even when the computer was following live activity.
                  setTarget({ employeeId: person.id, taskId: run.taskId, runId: run.id })
                  inspect({
                    taskId: run.taskId,
                    revisionId: revision.id,
                    verifyId: verificationFor(s, revision, run)?.id,
                  })
                }}
              >
                {revision.sourceRunId ? '查看复验' : '查看基线'}
                <ArrowRightIcon />
              </button>
            )}
          </div>
        )}
      </div>
      {review && (
        <Review
          s={s}
          target={review}
          openCurrent={() => open(review.taskId)}
          back={back}
          zoom={zoom}
          showImage={showImage}
        />
      )}
    </Modal>
  )
}
