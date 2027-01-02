import {
  useEffect,
  useEffectEvent,
  useRef,
  type Dispatch,
  type SetStateAction,
  useSyncExternalStore,
} from 'react'
import { ArrowRightIcon, ClockIcon, MagnifyingGlassIcon, ShieldCheckIcon } from '@phosphor-icons/react'
import { runLabel, type Task, type Run, type Snapshot } from '../../../packages/shared/index.js'
import { formatLabel } from '../../../packages/shared/general.js'
import { useStudio } from './client.js'
import { Avatar, Badge, Empty, live, prettyTime } from './ui.js'
import { modeName } from './monitor.js'

const compact = matchMedia(
  '(max-width: 800px), (pointer: coarse) and (max-width: 1000px) and (max-height: 540px)',
)
function subscribe(onChange: () => void) {
  compact.addEventListener('change', onChange)
  return () => compact.removeEventListener('change', onChange)
}
export const useCompact = () => useSyncExternalStore(subscribe, () => compact.matches)

// Use one same-document entry while browsing task details. No workspace,
// task or account data is written into the URL or restored on a new login.
export function useTaskBack(visible: boolean, close: () => void, nested: () => boolean) {
  const pop = useEffectEvent(() => {
    if (location.hash) return
    if (nested()) history.pushState({ pineDetail: true }, '')
    close()
  })
  useEffect(() => {
    if (!visible || location.hash) return
    if (!history.state?.pineDetail) history.pushState({ pineDetail: true }, '')
    const back = () => pop()
    window.addEventListener('popstate', back)
    return () => {
      window.removeEventListener('popstate', back)
      if (!location.hash && history.state?.pineDetail) history.back()
    }
  }, [visible])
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
type ListProps = { s: Snapshot; open: (id: string) => void }
export function TaskRow({
  s,
  t,
  open,
  run,
  selected,
  portrait,
}: ListProps & { t: Task; run?: Run; selected?: boolean; portrait?: boolean }) {
  const { lobby } = useStudio()
  const planner = t.general?.planning === 'planner'
  const role = planner ? '智能规划' : t.general ? formatLabel[t.general.format] : undefined
  const employee = [...s.employees, ...(s.alumni ?? [])].find(
    (p) => p.id === (run?.employeeId ?? t.employeeId),
  )!
  return (
    <button className="task-link" aria-current={selected || undefined} onClick={() => open(t.id)}>
      <span className="row">
        {run ? (
          <span
            className={
              'badge ' +
              (run.status === 'waiting_approval'
                ? 'in_review'
                : run.status === 'unknown'
                  ? 'problem'
                  : 'active')
            }
          >
            {run.status === 'waiting_approval' ? <ShieldCheckIcon /> : <ClockIcon />}
            {runLabel[run.status]}
          </span>
        ) : (
          <Badge task={t} s={s} />
        )}
        <span className="grow" />
        <TaskTime updated={t.updatedAt} />
      </span>
      <strong>{t.title}</strong>
      {t.details && <span className="task-excerpt">{t.details}</span>}
      <span className="row">
        {portrait && <Avatar p={employee} size={25} />}
        <span className="task-assignee grow">
          {employee.name} · {run ? modeName(s, run) : (role ?? employee.role)}
        </span>
        <span className="next">
          {lobby?.account || run
            ? '查看'
            : planner && t.status === 'answered'
              ? '查看计划'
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

const filters = {
  active: '进行中',
  approval: '待审批',
  review: '待验收',
}
type Filter = keyof typeof filters

export function taskRuns(s: Snapshot) {
  const running = new Map<string, Run>()
  for (const run of s.runs) {
    if (!live(run)) continue
    const current = running.get(run.taskId)
    if (!current || current.status === 'queued' || run.status === 'waiting_approval')
      running.set(run.taskId, run)
  }
  return running
}

export function taskBucket(t: Task, run?: Run): Filter | undefined {
  if (run?.status === 'waiting_approval') return 'approval'
  if (run || t.status === 'active') return 'active'
  if (t.status === 'in_review') return 'review'
}

export type ProgressView = { filter?: Filter; selected: string; query: string }
export function Progress({
  s,
  open,
  view,
  update,
}: ListProps & { view: ProgressView; update: Dispatch<SetStateAction<ProgressView>> }) {
  const { filter, selected, query } = view
  const select = (id: string) => update((v) => ({ ...v, selected: id }))
  const search = (query: string) => update((v) => ({ ...v, query, selected: '' }))
  const setFilter = (filter?: Filter) => update((v) => ({ ...v, filter, selected: '' }))
  const searchInput = useRef<HTMLInputElement>(null)
  const needle = query.trim().toLocaleLowerCase()
  const running = taskRuns(s)
  const matches = (t: Task) =>
    !needle ||
    t.title.toLocaleLowerCase().includes(needle) ||
    (t.details ?? '').toLocaleLowerCase().includes(needle)
  // Recent state contains every open task and every unresolved run. Count
  // tasks once, even if several actions are awaiting a decision on one run.
  const groups: Record<Filter, Task[]> = { active: [], approval: [], review: [] }
  const recent: Task[] = []
  for (const t of s.tasks) {
    if (!matches(t)) continue
    const bucket = taskBucket(t, running.get(t.id))
    if (bucket) groups[bucket].push(t)
    else if (needle || recent.length < 3) recent.push(t)
  }
  const items = filter
    ? groups[filter]
    : needle
      ? [...groups.approval, ...groups.review, ...groups.active, ...recent]
      : [...groups.approval, ...groups.review, ...groups.active]
  const previous = s.tasks.find((t) => t.id === selected)
  const moved = !needle && previous && !items.includes(previous) && (filter || !recent.includes(previous))
  const row = (t: Task) => (
    <TaskRow
      key={t.id}
      s={s}
      t={t}
      run={running.get(t.id)}
      selected={selected === t.id}
      open={(id) => {
        select(id)
        open(id)
      }}
    />
  )
  return (
    <section className="progress" aria-label="工单进度">
      <div className="row progress-search">
        <MagnifyingGlassIcon />
        <input
          ref={searchInput}
          className="grow"
          type="search"
          value={query}
          aria-label="搜索工单"
          placeholder="搜索标题或说明"
          onChange={(e) => {
            search(e.target.value)
          }}
        />
        {query && (
          <button
            className="link"
            type="button"
            onClick={() => {
              search('')
              searchInput.current?.focus()
            }}
          >
            清除关键词
          </button>
        )}
      </div>
      <div className="progress-filters" role="group" aria-label="按工单状态筛选">
        {(Object.keys(filters) as Filter[]).map((key) => (
          <button
            key={key}
            aria-pressed={filter === key}
            onClick={() => {
              setFilter(filter === key ? undefined : key)
            }}
          >
            <strong>{groups[key].length}</strong>
            {filters[key]}
          </button>
        ))}
      </div>
      {filter && (
        <div className="row group-title">
          <h3 className="grow">{filters[filter]}工单</h3>
          <button className="link" onClick={() => setFilter(undefined)}>
            查看全部
          </button>
        </div>
      )}
      {items.map(row)}
      {!items.length && (filter || !recent.length) && (
        <Empty>
          {needle ? '没有找到匹配的工单' : filter ? '暂无' + filters[filter] + '工单' : '暂无工单'}
        </Empty>
      )}
      {moved && (
        <>
          <h3 className="group-title">刚刚查看</h3>
          {row(previous)}
        </>
      )}
      {!filter && !needle && recent.length > 0 && (
        <>
          <h3 className="group-title">最近更新</h3>
          {recent.map(row)}
        </>
      )}
    </section>
  )
}
