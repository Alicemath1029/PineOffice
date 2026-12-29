import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
  type ScreenFrame,
  type Snapshot,
  type Run,
  type MonitorStep,
  type Employee,
} from '../../../packages/shared/index.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import type { ScenePerson } from './scene/types.js'
import { client, fileUrl, useStudio, useDetail } from './client.js'
import { Avatar, Modal, live, prettyTime } from './ui.js'
import './monitor.css'

type Display = ScreenFrame & { error?: boolean }
type Target = { employeeId: string; runId?: string }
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
export function preferredRun(runs: Run[]) {
  return runs.find((r) => live(r) && r.status !== 'queued') ?? runs.find(live) ?? runs[0]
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
function useFrames(workspace: string, runs: Run[]) {
  const [frames, set] = useState<Record<string, Display>>({})
  const key = JSON.stringify(runs.map((r) => [r.id, active(r)]))
  useEffect(() => {
    const list = JSON.parse(key) as [string, boolean][]
    let timer: number | undefined,
      epoch = 0
    const refresh = () => {
      clearTimeout(timer)
      const current = ++epoch
      if (document.hidden || !list.length) return
      const poll = async (first: boolean) => {
        await Promise.all(
          list.map(async ([id, running]) => {
            if (!first && !running) return
            let frame: Display | undefined
            try {
              frame = await client.get<ScreenFrame>('/runs/' + id + '/monitor')
            } catch {
              frame = undefined
            }
            if (current !== epoch) return
            set((previous) => {
              const previousFrame = previous[id]
              const next = frame ?? {
                ...previousFrame,
                terminal: previousFrame?.terminal ?? '',
                code: previousFrame?.code ?? '',
                error: true,
              }
              if (JSON.stringify(next) === JSON.stringify(previousFrame)) return previous
              return { ...previous, [id]: next }
            })
          }),
        )
        if (current === epoch && list.some(([, running]) => running))
          timer = window.setTimeout(() => void poll(false), 1200)
      }
      void poll(true)
    }
    set((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([id]) => list.some(([job]) => job === id))),
    )
    document.addEventListener('visibilitychange', refresh)
    refresh()
    return () => {
      epoch++
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [workspace, key])
  return frames
}

// Resolve a station from the executor, never just from the shared task. A
// developer, tester and reporter can all own separate runs for the same ticket.
export function useDeskDisplays(
  s: Snapshot,
  people: ScenePerson[],
  visible: boolean,
  focus: string | null,
) {
  const jobs = useMemo(
    () => people.map((p) => preferredRun(s.runs.filter((r) => r.employeeId === p.id))),
    [people, s.runs],
  )
  const frames = useFrames(
    s.workspace.id,
    visible ? jobs.filter((r): r is Run => !!r && (active(r) || r.employeeId === focus)) : [],
  )
  return useMemo(
    () =>
      people.map((person, i) => {
        const job = jobs[i]
        if (!job) return person
        const frame = frames[job.id]
        const title = s.tasks.find((t) => t.id === job.taskId)?.title ?? person.task
        const screenshot =
          job.mode === 'verify'
            ? s.artifacts.find((a) => a.runId === job.id && a.kind === 'screenshot.desktop')
            : undefined
        const last = frame?.steps?.slice(-4).map((v) => v.text) ?? []
        const patch = frame?.code
          ?.split('\n')
          .filter(
            (line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---)/.test(line) && /[\p{L}\p{N}]/u.test(line),
          )
          .slice(-3)
        const revision = s.revisions.find((v) => v.sourceRunId === job.id)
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
          .filter((c) => c.runId === job.id)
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
        return {
          ...person,
          task: title,
          operation: modeName(s, job) + ' · ' + runLabel[job.status],
          lines: lines.length ? lines : undefined,
          image: screenshot && !active(job) ? fileUrl(s.workspace.id, screenshot.id) : undefined,
        }
      }),
    [people, s, jobs, frames],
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
}: {
  s: Snapshot
  person: Employee
  run: Run
  frame?: Display
}) {
  const [tab, select] = useState<(typeof tabs)[number]['id']>('process')
  const [photo, show] = useState('')
  const [full, enlarge] = useState(false)
  const { network } = useStudio()
  const shots = s.artifacts.filter((a) => a.runId === run.id && a.kind.startsWith('screenshot.'))
  const image = shots.find((a) => a.id === photo) ?? shots[0]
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
        <span className="agent-sync" role="status">
          <b />
          {error ? '同步中断' : running ? '实时同步' : '历史记录'}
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
              本轮暂无可展示的终端命令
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
            本轮暂无代码变更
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
export function Monitor({
  s,
  initial,
  close,
  open,
  create,
}: {
  s: Snapshot
  initial: Target
  close: () => void
  open: (id: string) => void
  create?: (id: string) => void
}) {
  const [target, setTarget] = useState<Target>(initial)
  const person = [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === target.employeeId)
  const runs = s.runs.filter((r) => r.employeeId === target.employeeId)
  const latest = preferredRun(runs)
  const run = target.runId ? runs.find((r) => r.id === target.runId) : latest
  const ready = useDetail(run?.taskId)
  const frames = useFrames(s.workspace.id, run ? [run] : [])
  const idleTask = person && s.tasks.find((t) => t.employeeId === person.id && t.status === 'draft')
  const id = run?.taskId ?? idleTask?.id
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
    <Modal title="工位屏幕" close={close} wide>
      <div className="agent-desktop" data-employee-id={target.employeeId} data-run-id={run?.id ?? ''}>
        <div ref={switcher} className="computer-list" role="group" aria-label="切换员工电脑">
          {roster.map((p) => {
            const current = preferredRun(s.runs.filter((r) => r.employeeId === p.id))
            return (
              <button
                key={p.id}
                aria-label={'查看' + p.name + '的电脑'}
                aria-pressed={p.id === target.employeeId}
                onClick={() => setTarget({ employeeId: p.id })}
              >
                <Avatar p={p} size={34} />
                <span>
                  <strong>{p.name}</strong>
                  <small>{current && live(current) ? runLabel[current.status] : p.role}</small>
                </span>
                {current && active(current) && <i />}
              </button>
            )
          })}
        </div>
        {!ready ? (
          <div role="status">正在读取执行详情…</div>
        ) : person && run ? (
          <DesktopPane key={run.id} s={s} person={person} run={run} frame={frames[run.id]} />
        ) : (
          <div className="agent-empty">
            {person && <Avatar p={person} size={88} />}
            <h2>{person ? person.name + '的电脑' : '工位已变更'}</h2>
            <p>{person ? (target.runId ? '这次执行已不可用' : '等待任务') : '请选择其他员工'}</p>
            {idleTask && !target.runId && (
              <button onClick={() => open(idleTask.id)}>
                {idleTask.title}
                <ArrowRightIcon />
              </button>
            )}
            {!idleTask && person && create && !target.runId && s.employees.includes(person) && (
              <button className="primary" onClick={() => create(person.id)}>
                <PlusIcon />
                安排任务
              </button>
            )}
          </div>
        )}
        {person && run && (
          <div className="agent-bottom">
            <select
              value={target.runId ?? ''}
              aria-label="选择执行记录"
              onChange={(e) => setTarget({ employeeId: person.id, runId: e.target.value || undefined })}
            >
              <option value="">跟随当前 · {latest ? modeName(s, latest) : person.name}</option>
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {historyLabel(r, s)}
                </option>
              ))}
            </select>
            {id && s.tasks.some((t) => t.id === id) && (
              <button className="link" onClick={() => open(id)}>
                查看工单
                <ArrowSquareOutIcon />
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
