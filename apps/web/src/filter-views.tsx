import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { BookmarkSimpleIcon, PencilSimpleIcon, TrashIcon } from '@phosphor-icons/react'
import { client } from './client.js'
import type { SearchFilters } from './task-search.js'
import { Warning } from './ui.js'
import './filter-views.css'

type FilterView = {
  id: string
  name: string
  filters: SearchFilters
  version: number
}
type FilterViewsResponse = {
  items: FilterView[]
  canWrite: boolean
}
type ViewCommand =
  | {
      commandId: string
      op: 'create'
      name: string
      filters: SearchFilters
    }
  | {
      commandId: string
      op: 'rename'
      id: string
      version: number
      name: string
    }
  | {
      commandId: string
      op: 'delete'
      id: string
      version: number
    }
type FilterViewsProps = {
  workspaceId: string
  filters: SearchFilters
  onApply: (filters: SearchFilters) => void
}

function reasonText(reason: unknown, fallback: string) {
  return reason instanceof Error && reason.message ? reason.message : fallback
}
function copyFilters(filters: SearchFilters): SearchFilters {
  return {
    q: filters.q,
    employeeId: filters.employeeId,
    status: filters.status,
    from: filters.from,
    to: filters.to,
  }
}

export function FilterViews({ workspaceId, filters, onApply }: FilterViewsProps) {
  const workspaceRef = useRef(workspaceId)
  workspaceRef.current = workspaceId
  const requestId = useRef(0)
  const [views, setViews] = useState<FilterView[]>([])
  const [canWrite, setCanWrite] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [name, setName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const loadViews = useCallback(async (): Promise<boolean> => {
    const id = ++requestId.current
    const target = workspaceId
    setLoading(true)
    setError('')
    try {
      const response = await client.get<FilterViewsResponse>('/filter-views')
      if (id !== requestId.current || workspaceRef.current !== target) return false
      setViews(response.items)
      setCanWrite(response.canWrite)
      setLoaded(true)
      return true
    } catch (reason) {
      if (id !== requestId.current || workspaceRef.current !== target) return false
      setCanWrite(false)
      setLoaded(false)
      setError(reasonText(reason, '筛选视图加载失败，请稍后重试。'))
      return false
    } finally {
      if (id === requestId.current && workspaceRef.current === target) setLoading(false)
    }
  }, [workspaceId])

  useEffect(() => {
    requestId.current += 1
    setViews([])
    setCanWrite(false)
    setLoaded(false)
    setName('')
    setEditingId(null)
    setEditName('')
    void loadViews()
    return () => {
      requestId.current += 1
    }
  }, [loadViews])

  const write = async (command: ViewCommand) => {
    setSaving(true)
    setError('')
    try {
      await client.post<{ id: string }>('/filter-views', command)
      return await loadViews()
    } catch (reason) {
      setError(reasonText(reason, '保存筛选视图失败，请稍后重试。'))
      return false
    } finally {
      setSaving(false)
    }
  }

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canWrite || saving) return
    const nextName = name.trim()
    if (!nextName) {
      setError('请输入视图名称')
      return
    }
    const ok = await write({
      commandId: crypto.randomUUID(),
      op: 'create',
      name: nextName,
      filters: copyFilters(filters),
    })
    if (ok) setName('')
  }

  const startRename = (view: FilterView) => {
    if (!canWrite || saving) return
    setEditingId(view.id)
    setEditName(view.name)
    setError('')
  }

  const rename = async (event: FormEvent<HTMLFormElement>, view: FilterView) => {
    event.preventDefault()
    if (!canWrite || saving) return
    const nextName = editName.trim()
    if (!nextName) {
      setError('请输入视图名称')
      return
    }
    if (nextName === view.name) {
      setEditingId(null)
      return
    }
    const ok = await write({
      commandId: crypto.randomUUID(),
      op: 'rename',
      id: view.id,
      version: view.version,
      name: nextName,
    })
    if (ok) {
      setEditingId(null)
      setEditName('')
    }
  }

  const remove = async (view: FilterView) => {
    if (!canWrite || saving || !window.confirm(`确定删除“${view.name}”吗？`)) return
    await write({
      commandId: crypto.randomUUID(),
      op: 'delete',
      id: view.id,
      version: view.version,
    })
  }

  const apply = (view: FilterView) => {
    onApply(copyFilters(view.filters))
  }

  return (
    <section className="filter-views" aria-labelledby="my-filter-views-title">
      <div className="filter-views__header">
        <BookmarkSimpleIcon aria-hidden="true" />
        <strong id="my-filter-views-title">我的筛选视图</strong>
        {loading && <small role="status">正在加载…</small>}
        {!loading && loaded && !views.length && <small>暂无筛选视图</small>}
        {!loading && views.length > 0 && <small>{views.length}</small>}
      </div>
      <form className="filter-views__save" onSubmit={(event) => void save(event)}>
        <input
          aria-label="视图名称"
          placeholder="视图名称"
          value={name}
          maxLength={40}
          disabled={!canWrite || saving}
          onChange={(event) => setName(event.target.value)}
        />
        <button className="secondary" type="submit" disabled={!canWrite || saving || !name.trim()}>
          保存视图
        </button>
      </form>
      {loaded && !canWrite && <small>当前账号无权保存或修改筛选视图。</small>}
      <Warning text={error} />
      {views.length > 0 && (
        <ul className="filter-views__list">
          {views.map((view) => (
            <li className="filter-views__item" key={view.id}>
              {editingId !== view.id ? (
                <div className="filter-views__row">
                  <button
                    type="button"
                    className="filter-views__apply"
                    aria-label={view.name}
                    title={view.name}
                    onClick={() => apply(view)}
                  >
                    {view.name}
                  </button>
                  <button
                    type="button"
                    className="filter-views__action"
                    aria-label="重命名"
                    title="重命名"
                    disabled={!canWrite || saving}
                    onClick={() => startRename(view)}
                  >
                    <PencilSimpleIcon aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="filter-views__action filter-views__delete"
                    aria-label="删除"
                    title="删除"
                    disabled={!canWrite || saving}
                    onClick={() => void remove(view)}
                  >
                    <TrashIcon aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <form className="filter-views__edit" onSubmit={(event) => void rename(event, view)}>
                  <input
                    aria-label={`重命名 ${view.name}`}
                    value={editName}
                    maxLength={40}
                    disabled={saving}
                    autoFocus
                    onChange={(event) => setEditName(event.target.value)}
                  />
                  <button className="primary" type="submit" disabled={saving || !editName.trim()}>
                    保存
                  </button>
                  <button
                    className="secondary"
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setEditingId(null)
                      setEditName('')
                    }}
                  >
                    取消
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
