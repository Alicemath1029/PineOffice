import { useState, type ReactNode } from 'react'
import {
  ActivityIcon,
  ArrowUpRightIcon,
  CaretRightIcon,
  CheckCircleIcon,
  CircleDashedIcon,
  ClipboardTextIcon,
  CubeIcon,
  HouseIcon,
  ListChecksIcon,
  ShieldCheckIcon,
  SpinnerGapIcon,
} from '@phosphor-icons/react'
import type { Lobby, Snapshot, Task } from '../../../packages/shared/index.js'
import { projectShortcuts, type Panel } from './center.js'
import { TaskRow, taskBucket, taskRuns } from './task-list.js'
import { Empty, Timeline } from './ui.js'
import './workbench.css'

const pages = {
  progress: { name: '工作台', Icon: HouseIcon },
  tasks: { name: '工单', Icon: ClipboardTextIcon },
  events: { name: '动态', Icon: ActivityIcon },
}
type Page = keyof typeof pages

const scope = {
  open: { label: '全部待办', Icon: ListChecksIcon },
  active: { label: '进行中', Icon: SpinnerGapIcon },
  approval: { label: '待审批', Icon: ShieldCheckIcon },
  review: { label: '待验收', Icon: CheckCircleIcon },
}
type OverviewProps = {
  s: Snapshot
  active: Task[]
  navigate: (page: Page, filter?: 'open' | 'all') => void
  open: (id: string) => void
}

function Overview({ s, active, navigate, open }: OverviewProps) {
  const [filter, setFilter] = useState<keyof typeof scope>('open')
  const running = taskRuns(s)
  const groups: Record<keyof typeof scope, Task[]> = { open: active, active: [], approval: [], review: [] }
  for (const t of active) {
    const bucket = taskBucket(t, running.get(t.id))
    if (bucket) groups[bucket].push(t)
  }
  const items = groups[filter]
  const more = filter === 'open' && items.length > 6
  return (
    <>
      <div className="work-summary" role="group" aria-label="按工单状态筛选">
        {(Object.keys(scope) as (keyof typeof scope)[]).map((key) => {
          const { Icon, label } = scope[key]
          return (
            <button
              key={key}
              aria-pressed={filter === key}
              data-bucket={key}
              onClick={() => setFilter(key)}
            >
              <span>
                <Icon weight="bold" />
                {label}
              </span>
              <strong>{groups[key].length}</strong>
            </button>
          )
        })}
      </div>
      <section className="work-section" aria-label="待办工单">
        <div className="row group-title">
          <h3>{filter === 'open' ? '待办工单' : scope[filter].label + '工单'}</h3>
          <span className="grow" />
          <button className="link" onClick={() => navigate('tasks', 'all')}>
            全部工单
            <CaretRightIcon />
          </button>
        </div>
        {(more ? items.slice(0, 6) : items).map((t) => (
          <TaskRow s={s} key={t.id} t={t} run={running.get(t.id)} open={open} />
        ))}
        {more && (
          <button className="work-more" onClick={() => navigate('tasks', 'open')}>
            另有 {items.length - 6} 条待办
            <CaretRightIcon />
          </button>
        )}
        {!items.length && (
          <Empty>
            <CircleDashedIcon />
            暂无{filter === 'open' ? '待办' : scope[filter].label}工单
          </Empty>
        )}
      </section>
      <section className="work-section">
        <div className="row group-title">
          <h3>近期动态</h3>
          <span className="grow" />
          <button className="link" onClick={() => navigate('events')}>
            全部动态
            <CaretRightIcon />
          </button>
        </div>
        <Timeline s={s} open={open} limit={4} />
      </section>
    </>
  )
}

export function Workbench({
  s,
  active,
  lobby,
  tab,
  navigate,
  open,
  project,
  enter,
  actions,
  team,
  repository,
  children,
}: OverviewProps & {
  lobby: Lobby
  tab: Page
  project: (panel: Panel) => void
  enter: () => void
  actions: ReactNode
  team: ReactNode
  repository: ReactNode
  children: ReactNode
}) {
  return (
    <aside className="workbench" aria-label="工作台">
      <nav className="work-nav" aria-label="工作空间">
        <h3>工作空间</h3>
        {(Object.keys(pages) as Page[]).map((id) => {
          const { Icon, name } = pages[id]
          return (
            <button key={id} aria-pressed={tab === id} onClick={() => navigate(id)}>
              <Icon weight={tab === id ? 'fill' : 'regular'} />
              {name}
              {id === 'tasks' && active.length > 0 && <span aria-hidden="true">{active.length}</span>}
            </button>
          )
        })}
        <h3>项目工具</h3>
        {projectShortcuts(lobby).map(({ id, name, Icon }) => (
          <button key={id} aria-label={'打开' + name} onClick={() => project(id)}>
            <Icon />
            {name}
          </button>
        ))}
        <div className="work-landscape" aria-hidden="true" />
        <button className="work-office" onClick={enter}>
          <CubeIcon />
          3D 办公室
          <ArrowUpRightIcon />
        </button>
      </nav>
      <div className="work-scroll" key={tab}>
        <div className="work-page">
          <div className="aside-title">
            <h1>{pages[tab].name}</h1>
            <span className="grow" />
            {actions}
          </div>
          <div className="work-main">
            {tab === 'progress' ? (
              <Overview {...{ s, active, navigate, open }} />
            ) : (
              <section className="work-section">{children}</section>
            )}
          </div>
          <div className="work-side">
            <section className="work-section">{team}</section>
            {repository && (
              <section className="work-section">
                <h3 className="group-title">项目仓库</h3>
                {repository}
              </section>
            )}
          </div>
        </div>
      </div>
    </aside>
  )
}
