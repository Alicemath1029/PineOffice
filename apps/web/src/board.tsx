import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeftIcon,
  ChartBarIcon,
  ArrowBendDownRightIcon,
  ArrowClockwiseIcon,
  CheckIcon,
  CheckCircleIcon,
  CircleDashedIcon,
  ClockIcon,
  ClipboardTextIcon,
  FlagIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
  TreeStructureIcon,
  XCircleIcon,
} from '@phosphor-icons/react'
import { statusLabel, type Task, type TaskStatus, type Snapshot } from '../../../packages/shared/index.js'
import {
  canParent,
  cancellableStatus,
  completedStatus,
  editableStatus,
  levels,
  priorityLabel,
  type BoardData,
  type BoardEntry,
  type Priority,
} from '../../../packages/shared/board.js'
import { client, useStudio, useAction } from './client.js'
import { Modal, Avatar, Warning, Badge, live } from './ui.js'
import './board.css'

type Props = {
  s: Snapshot
  close: () => void
  open: (id: string) => void
  create: () => void
  initialId?: string
}
type EditorView = { id: string; child: boolean }
type Cards = Map<string, BoardEntry>
const columns: { name: string; states: TaskStatus[]; Icon: typeof CheckIcon }[] = [
  { name: '待处理', states: ['draft', 'changes_requested'], Icon: CircleDashedIcon },
  { name: '执行中', states: ['active'], Icon: ClockIcon },
  { name: '待验收', states: ['in_review'], Icon: ClipboardTextIcon },
  { name: '已结束', states: ['accepted', 'answered', 'cancelled'], Icon: CheckCircleIcon },
]
const path = (id: string, action: string) => '/board/' + id + '/' + action
const priorityOf = (items: Cards, id: string) => items.get(id)?.priority ?? 1
function roster(s: Snapshot) {
  return [
    ...s.employees.map((p) => ({ ...p, retired: false })),
    ...(s.alumni ?? []).map((p) => ({ ...p, name: p.name + ' · 已离职', retired: true })),
  ]
}
function progress(tasks: Task[]) {
  const done = tasks.filter((t) => completedStatus(t.status)).length
  const total = tasks.filter((t) => t.status !== 'cancelled').length
  return { done, total, percent: total ? Math.round((done * 100) / total) : 0 }
}
function childrenOf(tasks: Task[], cards: Cards) {
  const children = new Map<string, Task[]>()
  for (const t of tasks) {
    const parent = cards.get(t.id)?.parentId
    if (!parent) continue
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent)!.push(t)
  }
  return children
}

type EditProps = Pick<Props, 's' | 'open'> & {
  task: Task
  child: boolean
  cards: Cards
  writable: boolean
  exit: () => void
  reload: () => void
}
function Editor({ s, task, child, cards, writable, exit, open, reload }: EditProps) {
  const { act, busy, error, clear } = useAction()
  const account = useStudio().lobby?.account
  const viewer = account?.role === 'viewer'
  const [initial] = useState(() => ({ task, meta: cards.get(task.id) }))
  const [title, setTitle] = useState(child ? '' : initial.task.title)
  const [details, setDetails] = useState(child ? '' : initial.task.details)
  const [owner, setOwner] = useState(initial.task.employeeId)
  const retired = s.alumni?.find((p) => p.id === owner)
  const [priority, setRank] = useState<Priority>(initial.meta?.priority ?? 1)
  const [parentId, setParent] = useState(initial.meta?.parentId ?? '')
  const [confirmation, ask] = useState<'cancel' | 'delete' | null>(null)
  const stale =
    initial.task.version !== task.version ||
    (initial.meta?.priority ?? 1) !== priorityOf(cards, task.id) ||
    initial.meta?.parentId !== cards.get(task.id)?.parentId
  const history = s.runs.filter((r) => r.taskId === task.id)
  const active = task.status === 'active' || history.some(live)
  const blocked = active || stale || !writable || busy
  const edit = task.general
    ? !child && canParent(task.status)
    : child
      ? canParent(task.status)
      : editableStatus(task.status)
  const answered = task.status === 'answered'
  const changed =
    child ||
    title.trim() !== initial.task.title ||
    details.trim() !== initial.task.details ||
    owner !== initial.task.employeeId ||
    priority !== (initial.meta?.priority ?? 1) ||
    parentId !== (initial.meta?.parentId ?? '')
  const children = useMemo(() => childrenOf(s.tasks, cards), [s.tasks, cards])
  const descendants = new Set([task.id])
  for (const id of descendants) for (const t of children.get(id) ?? []) descendants.add(t.id)
  const parents = s.tasks.filter(
    (t) => !t.general && (parentId === t.id || (!descendants.has(t.id) && canParent(t.status))),
  )
  const parent = parents.find((t) => t.id === parentId)
  const orphaned = !!parentId && !parent
  const isDelete = confirmation === 'delete'
  const items = children.get(task.id) ?? []
  function choose(action: typeof confirmation) {
    clear()
    ask(action)
  }
  const save = () =>
    act(async () => {
      if (blocked || !edit || !changed) return
      if (task.general) {
        await client.command(path(task.id, 'priority'), { expectedVersion: initial.task.version, priority })
        exit()
        return
      }
      if (retired || (!child && orphaned)) return
      await client.command(path(task.id, child ? 'children' : 'edit'), {
        expectedVersion: initial.task.version,
        title: title.trim(),
        details: details.trim() || undefined,
        employeeId: owner,
        priority,
        ...(child ? {} : { parent: parent ? { id: parent.id, version: parent.version } : null }),
      })
      exit()
    })
  const confirm = () =>
    act(async () => {
      if (blocked || !confirmation || account) return
      await client.command(path(task.id, confirmation), {
        expectedVersion: initial.task.version,
        confirmed: true,
      })
      exit()
    })
  return (
    <div className="board-edit pad stack">
      <div className="board-context">
        <button className="link" onClick={exit}>
          <ArrowLeftIcon />
          返回看板
        </button>
        <Badge task={task} s={s} />
      </div>
      {child && (
        <p className="board-parent-note">
          <TreeStructureIcon />
          父工单 · {task.title}
        </p>
      )}
      {!viewer && stale && (
        <div className="stack tight">
          <Warning text="工单在其他窗口发生了变化，请重新载入再操作。" />
          <button className="secondary" disabled={!writable || busy} onClick={reload}>
            <ArrowClockwiseIcon />
            重新载入工单
          </button>
        </div>
      )}
      {!viewer && !edit && !confirmation && (
        <p className="hint">
          {task.general
            ? '请在通用任务详情查看分工和验收记录。'
            : account
              ? '目前只能查阅这张工单。'
              : active
                ? '执行期间无法修改。请先在工单详情停止运行并等待交接完成。'
                : '当前版本保留原始任务信息。如需调整，先在详情中退回修改。'}
        </p>
      )}
      {!account && confirmation && (
        <section className="stack tight">
          <h2 className="board-confirm-title">{task.title}</h2>
          <p>
            {isDelete
              ? '删除后，草稿会从工作台移除，审计记录保留。此操作无法撤销。'
              : '取消后，这张工单会移入已结束。运行记录、已有交付物和关联的子任务都会保留。'}
          </p>
          <div className="actions">
            <button className="secondary" disabled={busy} onClick={() => choose(null)}>
              返回
            </button>
            <button className="danger" disabled={blocked} onClick={() => void confirm()}>
              {isDelete ? '确认删除草稿' : '确认取消工单'}
            </button>
          </div>
        </section>
      )}
      {!confirmation && (
        <>
          {task.general ? (
            <>
              <h3>{task.title}</h3>
              {!viewer && edit && (
                <fieldset className="stack" disabled={blocked}>
                  <label>
                    优先级
                    <select value={priority} onChange={(e) => setRank(Number(e.target.value) as Priority)}>
                      {levels.map((level) => (
                        <option key={level} value={level}>
                          {priorityLabel[level]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="primary" disabled={!changed} onClick={save}>
                    保存优先级
                  </button>
                </fieldset>
              )}
            </>
          ) : !viewer ? (
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
            >
              <fieldset disabled={blocked || !edit} className="stack">
                {answered && <p className="hint">已答复工单保留原题目和负责人。如需调整，请新建工单。</p>}
                <label>
                  {child ? '子任务标题' : '任务标题'}
                  <input
                    readOnly={answered}
                    required
                    maxLength={140}
                    value={title}
                    placeholder="简要说明这张工单的目标"
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label>
                  任务说明
                  <textarea
                    readOnly={answered}
                    value={details}
                    rows={4}
                    maxLength={6000}
                    placeholder="交付内容、验收标准和相关说明"
                    onChange={(e) => setDetails(e.target.value)}
                  />
                </label>
                <div className="board-selects">
                  <label>
                    负责人
                    <select disabled={answered} value={owner} onChange={(e) => setOwner(e.target.value)}>
                      {retired && (
                        <option value={retired.id} disabled>
                          {retired.name} · 已离职
                        </option>
                      )}
                      {s.employees.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.role}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    优先级
                    <select value={priority} onChange={(e) => setRank(Number(e.target.value) as Priority)}>
                      {levels.map((level) => (
                        <option key={level} value={level}>
                          {priorityLabel[level]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {!child && (
                  <label>
                    父工单
                    <select value={parentId} onChange={(e) => setParent(e.target.value)}>
                      <option value="">无，作为独立工单</option>
                      {orphaned && (
                        <option disabled value={parentId}>
                          原工单不可用，请重新选择
                        </option>
                      )}
                      {parents.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </fieldset>
              {edit && (
                <button
                  className="primary"
                  disabled={blocked || !!retired || !title.trim() || (!child && orphaned) || !changed}
                >
                  {child ? <PlusIcon /> : <CheckIcon />}
                  {child ? '创建子任务' : '保存修改'}
                </button>
              )}
            </form>
          ) : (
            <h3>{task.title}</h3>
          )}
          {!child && items.length > 0 && (
            <div className="board-children">
              <h3>关联子任务 · {items.length}</h3>
              {items.map((t) => (
                <button key={t.id} onClick={() => open(t.id)}>
                  <span>{t.title}</span>
                  <Badge task={t} s={s} />
                </button>
              ))}
            </div>
          )}
          {!child && (
            <div className="board-bottom">
              <button className="link" onClick={() => open(task.id)}>
                <ClipboardTextIcon />
                工单详情
              </button>
              {!task.general && !account && cancellableStatus(task.status) && (
                <button className="link" disabled={blocked} onClick={() => choose('cancel')}>
                  <XCircleIcon />
                  取消工单
                </button>
              )}
              {!account && task.status === 'draft' && !history.length && (
                <button
                  className="link"
                  disabled={blocked || items.length > 0}
                  title={items.length ? '请先解除子任务关联' : '删除草稿'}
                  onClick={() => choose('delete')}
                >
                  <TrashIcon />
                  删除草稿
                </button>
              )}
            </div>
          )}
        </>
      )}
      <Warning text={error} />
    </div>
  )
}

function Overview({ s, create, writable }: { s: Snapshot; create: () => void; writable: boolean }) {
  const viewer = useStudio().lobby?.account?.role === 'viewer'
  const { done, total, percent } = progress(s.tasks)
  const [expanded, toggle] = useState(false)
  const deliveries = s.tasks.filter((t) => t.status === 'accepted').length
  const cancelled = s.tasks.length - total
  return (
    <>
      <div className="board-header">
        <div className="board-meter">
          <div>
            <strong>{s.workspace.name}</strong>
            <span>
              {done} / {total} 已完成
            </span>
          </div>
          <progress aria-label="项目完成度" title={percent + '%'} value={done} max={total || 1}>
            {percent}%
          </progress>
        </div>
        <button className="secondary" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          <ChartBarIcon />
          成员工作量
        </button>
        {!viewer && (
          <button className="primary" disabled={!writable} onClick={create}>
            <PlusIcon weight="bold" />
            新建工单
          </button>
        )}
      </div>
      {expanded && (
        <div className="board-stats">
          <div className="board-stats-line">
            <span>员工</span>
            <span>待办</span>
            <span>已完成</span>
            <span>运行次数</span>
          </div>
          {roster(s).map((p) => {
            const { done, total } = progress(s.tasks.filter((t) => t.employeeId === p.id))
            return (
              <div className="board-stats-line" key={p.id}>
                <div>
                  {!p.retired && <Avatar p={p} size={24} />}
                  <strong>{p.name}</strong>
                </div>
                <span>{total - done}</span>
                <span>{done}</span>
                <span>{s.runs.filter((r) => r.employeeId === p.id && r.status !== 'queued').length}</span>
              </div>
            )
          })}
          <p>
            已验收 {deliveries} 项 · 已答复 {done - deliveries} 项 · 已取消 {cancelled}{' '}
            项。完成度按全部工单计算，含子任务，不计已取消。
          </p>
        </div>
      )}
    </>
  )
}

type BoardGridProps = Pick<Props, 's' | 'open' | 'create'> & {
  cards: Cards
  writable: boolean
  edit: (v: EditorView) => void
}
function BoardGrid({ s, open, create, writable, cards, edit }: BoardGridProps) {
  const viewer = useStudio().lobby?.account?.role === 'viewer'
  const [query, search] = useState('')
  const [person, assign] = useState('')
  const [status, choose] = useState('')
  const [priority, filter] = useState<Priority | null>(null)
  const [drag, dragCard] = useState<Task>()
  const [target, highlight] = useState<Priority>()
  const { act, busy, error, clear } = useAction()
  const all = new Map(s.tasks.map((t) => [t.id, t]))
  const members = roster(s)
  const employees = new Map(members.map((e) => [e.id, e]))
  const children = childrenOf(s.tasks, cards)
  const needle = query.trim().toLocaleLowerCase()
  const tasks = s.tasks
    .filter(
      (t) =>
        (!person || person === t.employeeId) &&
        (!status || status === t.status) &&
        (priority === null || priorityOf(cards, t.id) === priority) &&
        (!needle || (t.title + ' ' + t.details).toLocaleLowerCase().includes(needle)),
    )
    .sort((a, b) => priorityOf(cards, b.id) - priorityOf(cards, a.id) || b.updatedAt - a.updatedAt)
  function reset() {
    clear()
    search('')
    assign('')
    choose('')
    filter(null)
  }
  function end() {
    dragCard(undefined)
    highlight(undefined)
  }
  function drop(level: Priority) {
    end()
    if (!drag || busy || !writable || level === priorityOf(cards, drag.id)) return
    void act(async () => {
      await client.command(path(drag.id, 'priority'), { expectedVersion: drag.version, priority: level })
      filter(null)
    })
  }
  return (
    <div className="board-grid">
      <Overview s={s} create={create} writable={writable} />
      <div className="board-filters">
        <label>
          <MagnifyingGlassIcon />
          <input
            type="search"
            value={query}
            aria-label="搜索工单"
            placeholder="搜索标题或说明"
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <select aria-label="筛选负责人" value={person} onChange={(e) => assign(e.target.value)}>
          <option value="">全部成员</option>
          {members.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select aria-label="筛选工单状态" value={status} onChange={(e) => choose(e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(statusLabel).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="board-priorities" role="group" aria-label="优先级筛选">
        <button aria-pressed={priority === null} onClick={() => filter(null)}>
          全部
        </button>
        {levels.map((level) => (
          <button
            key={level}
            className={'board-flag rank-' + level}
            aria-pressed={priority === level}
            data-drop={target === level}
            onClick={() => filter(priority === level ? null : level)}
            onDragOver={(e) => {
              if (!drag) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              highlight(level)
            }}
            onDragLeave={() => highlight(undefined)}
            onDrop={(e) => {
              e.preventDefault()
              drop(level)
            }}
          >
            <FlagIcon weight="fill" />
            {priorityLabel[level]}
          </button>
        ))}
        <small>{drag ? '松开鼠标修改优先级' : '可将待处理工单拖到优先级上'}</small>
      </div>
      <Warning text={error} />
      {!tasks.length && (
        <div className="board-empty">
          <ClipboardTextIcon weight="duotone" />
          <strong>{s.tasks.length ? '没有符合条件的工单' : '这个项目还没有工单'}</strong>
          {!!s.tasks.length && (
            <button className="link" onClick={reset}>
              清除筛选
            </button>
          )}
        </div>
      )}
      {!!tasks.length && (
        <div className="board-columns">
          {columns.map(({ name, states, Icon }) => {
            const list = tasks.filter((t) => states.includes(t.status))
            return (
              <section className="board-lane" key={name} aria-label={name}>
                <h3>
                  <Icon weight="duotone" />
                  {name}
                  <span>{list.length}</span>
                </h3>
                {!list.length && <small>暂无工单</small>}
                {list.map((t) => {
                  const p = employees.get(t.employeeId)
                  const meta = cards.get(t.id)
                  const level = meta?.priority ?? 1
                  const parent = meta?.parentId && all.get(meta.parentId)
                  const subs = children.get(t.id) ?? []
                  const { done, total } = progress(subs)
                  const movable = writable && !busy && canParent(t.status)
                  return (
                    <article
                      key={t.id}
                      className="board-card"
                      draggable={movable}
                      data-dragging={drag?.id === t.id}
                      onDragStart={(e) => {
                        if (!movable) return
                        clear()
                        dragCard(t)
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData('application/x-pine-task', t.id)
                      }}
                      onDragEnd={end}
                    >
                      <div className="board-card-top">
                        <span className={'board-flag rank-' + level}>
                          <FlagIcon weight="fill" />
                          {priorityLabel[level]}
                        </span>
                        <Badge s={s} task={t} />
                      </div>
                      {parent && (
                        <button
                          className="board-parent"
                          title={parent.title}
                          onClick={() => open(parent.id)}
                        >
                          <ArrowBendDownRightIcon />
                          <span>{parent.title}</span>
                        </button>
                      )}
                      <button className="board-name" onClick={() => open(t.id)}>
                        {t.title}
                      </button>
                      {!!subs.length && (
                        <button className="board-subtasks" onClick={() => edit({ id: t.id, child: false })}>
                          <TreeStructureIcon />
                          子任务 {done} / {total}
                          {subs.length > total && <span>已取消 {subs.length - total}</span>}
                        </button>
                      )}
                      <div className="board-card-bottom">
                        {p && (
                          <>
                            {!p.retired && <Avatar p={p} size={25} />}
                            <span>{p.name}</span>
                          </>
                        )}
                        {!t.general && !viewer && canParent(t.status) && (
                          <button
                            aria-label={'添加子任务 · ' + t.title}
                            title="添加子任务"
                            disabled={!writable || busy}
                            onClick={() => edit({ id: t.id, child: true })}
                          >
                            <PlusIcon />
                          </button>
                        )}
                        {!viewer && (
                          <button
                            aria-label={'管理工单 · ' + t.title}
                            title="管理工单"
                            disabled={busy}
                            onClick={() => edit({ id: t.id, child: false })}
                          >
                            <PencilSimpleIcon />
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function Board({ s, close, open, create, initialId }: Props) {
  const { network, lobby } = useStudio()
  const viewer = lobby?.account?.role === 'viewer'
  const [view, edit] = useState<EditorView | undefined>(
    !viewer && initialId ? { id: initialId, child: false } : undefined,
  )
  const [revision, reload] = useState(0)
  const [meta, store] = useState<BoardData>()
  const [error, warn] = useState('')
  const [retry, refresh] = useState(0)
  const w = s.workspace.id
  useEffect(() => {
    let active = true
    warn('')
    void client.get<BoardData>('/board').then(
      (result) => {
        if (active) store(result)
      },
      (reason) => {
        if (active) warn(reason instanceof Error ? reason.message : '暂时无法加载看板。')
      },
    )
    return () => {
      active = false
    }
  }, [w, s.cursor, retry, network])
  const cards = useMemo(() => new Map(meta?.entries.map((e) => [e.taskId, e])), [meta])
  const current = meta?.cursor === s.cursor
  const writable =
    !viewer &&
    current &&
    network === 'online' &&
    !lobby?.readOnly &&
    s.workspace.status !== 'archived' &&
    !error
  const task = view && s.tasks.find((t) => t.id === view.id)
  const leave = () => edit(undefined)
  return (
    <Modal
      title={view ? (viewer ? '关联子任务' : view.child ? '添加子任务' : '管理工单') : '工单看板'}
      close={close}
      wide={!view}
      key={view?.id ?? 'grid'}
    >
      {error && (
        <div className="board-offline">
          <Warning text={error} />
          <button className="link" onClick={() => refresh(retry + 1)}>
            重试
          </button>
        </div>
      )}
      {!meta ? (
        !error && <div className="pad">正在读取项目工单…</div>
      ) : view ? (
        task ? (
          <Editor
            key={revision}
            s={s}
            cards={cards}
            open={open}
            task={task}
            child={view.child}
            writable={writable}
            exit={leave}
            reload={() => reload(revision + 1)}
          />
        ) : (
          <div className="pad stack">
            <p>该工单已删除或无法查看。</p>
            <button className="secondary" onClick={leave}>
              返回看板
            </button>
          </div>
        )
      ) : (
        <BoardGrid s={s} cards={cards} writable={writable} open={open} create={create} edit={edit} />
      )}
    </Modal>
  )
}
