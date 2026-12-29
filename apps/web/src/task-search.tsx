import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { MagnifyingGlassIcon } from '@phosphor-icons/react'
import {
  statusLabel,
  type Employee,
  type Snapshot,
  type TaskStatus,
} from '../../../packages/shared/index.js'
import { client } from './client.js'
import { Empty, Modal, Warning } from './ui.js'

type SearchFilters = {
  q: string
  employeeId: string
  status: TaskStatus | ''
  from: string
  to: string
}
type SearchItem = {
  id: string
  title: string
  details: string
  employeeId: string
  status: TaskStatus
  updatedAt: number
}
type SearchResponse = {
  items: SearchItem[]
  before: number | null
}

const freshFilters = (): SearchFilters => ({
  q: '',
  employeeId: '',
  status: '',
  from: '',
  to: '',
})
const statuses = Object.entries(statusLabel) as Array<[TaskStatus, string]>

function localDay(value: string, end = false) {
  const [year, month, day] = value.split('-').map(Number)
  if (![year, month, day].every(Number.isFinite)) return undefined
  return new Date(year, month - 1, day + (end ? 1 : 0)).getTime()
}
function normalize(filters: SearchFilters): SearchFilters {
  return { ...filters, q: filters.q.trim().slice(0, 200) }
}
function requestPath(filters: SearchFilters, before?: number) {
  const params = new URLSearchParams()
  params.set('view', 'search')
  if (filters.q) params.set('q', filters.q.trim().slice(0, 200))
  if (filters.employeeId) params.set('employeeId', filters.employeeId)
  if (filters.status) params.set('status', filters.status)
  const from = localDay(filters.from)
  const to = localDay(filters.to, true)
  if (from !== undefined) params.set('from', String(from))
  if (to !== undefined) params.set('to', String(to))
  if (before !== undefined) params.set('before', String(before))
  return '/board?' + params.toString()
}

export function GlobalSearch({ s, open }: { s: Snapshot; open: (id: string) => void }) {
  const workspaceId = s.workspace.id
  const workspaceRef = useRef(workspaceId)
  workspaceRef.current = workspaceId
  const requestId = useRef(0)
  const [visible, setVisible] = useState(false)
  const [draft, setDraft] = useState(freshFilters)
  const [active, setActive] = useState<SearchFilters>()
  const [items, setItems] = useState<SearchItem[]>([])
  const [before, setBefore] = useState<number | null>(null)
  const [searched, setSearched] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const employees = useMemo(() => {
    const unique = new Map<string, Employee>()
    for (const employee of s.employees) unique.set(employee.id, employee)
    for (const employee of s.alumni ?? []) {
      if (!unique.has(employee.id)) unique.set(employee.id, employee)
    }
    return [...unique.values()]
  }, [s.employees, s.alumni])
  const invalidate = useCallback(() => {
    requestId.current += 1
  }, [])

  useEffect(() => {
    invalidate()
    setVisible(false)
    setDraft(freshFilters())
    setActive(undefined)
    setItems([])
    setBefore(null)
    setSearched(false)
    setLoading(false)
    setError('')
  }, [workspaceId, invalidate])
  useEffect(() => () => invalidate(), [invalidate])

  const load = async (filters: SearchFilters, cursor: number | undefined, append: boolean) => {
    invalidate()
    const id = requestId.current
    const target = workspaceId
    if (!append) {
      setItems([])
      setBefore(null)
      setSearched(true)
    }
    setError('')
    setLoading(true)
    const from = localDay(filters.from)
    const to = localDay(filters.to, true)
    if (from !== undefined && to !== undefined && from >= to) {
      setLoading(false)
      setError('开始日期不能晚于结束日期')
      return
    }
    try {
      const response = await client.get<SearchResponse>(requestPath(filters, cursor))
      if (id !== requestId.current || workspaceRef.current !== target) return
      setItems((current) => (append ? [...current, ...response.items] : response.items))
      setBefore(response.before)
      setError('')
    } catch (reason) {
      if (id !== requestId.current || workspaceRef.current !== target) return
      setError(reason instanceof Error && reason.message ? reason.message : '搜索失败，请稍后重试。')
    } finally {
      if (id === requestId.current && workspaceRef.current === target) setLoading(false)
    }
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const next = normalize(draft)
    setActive(next)
    void load(next, undefined, false)
  }
  const reset = () => {
    const next = freshFilters()
    setDraft(next)
    setActive(next)
    void load(next, undefined, false)
  }
  const loadMore = () => {
    if (!active || before === null || loading) return
    void load(active, before, true)
  }
  const closeSearch = () => {
    invalidate()
    setVisible(false)
    setLoading(false)
  }
  const selectResult = (id: string) => {
    closeSearch()
    open(id)
  }

  return (
    <>
      <button
        type="button"
        className="icon global-search"
        aria-label="全局搜索"
        title="全局搜索"
        onClick={() => setVisible(true)}
      >
        <MagnifyingGlassIcon />
      </button>
      {visible && (
        <Modal title="全局搜索" wide close={closeSearch}>
          <div className="pad stack" style={{ minWidth: 0 }}>
            <form className="stack" onSubmit={submit}>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '0.75rem',
                  minWidth: 0,
                }}
              >
                <label style={{ flex: '1 1 12rem', minWidth: 0 }}>
                  关键词
                  <input
                    value={draft.q}
                    maxLength={200}
                    onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))}
                    style={{ width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}
                  />
                </label>
                <label style={{ flex: '1 1 12rem', minWidth: 0 }}>
                  负责人
                  <select
                    value={draft.employeeId}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, employeeId: event.target.value }))
                    }
                    style={{ width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}
                  >
                    <option value="">全部负责人</option>
                    {employees.map((employee) => (
                      <option key={employee.id} value={employee.id}>
                        {employee.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ flex: '1 1 12rem', minWidth: 0 }}>
                  状态
                  <select
                    value={draft.status}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        status: event.target.value as TaskStatus | '',
                      }))
                    }
                    style={{ width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}
                  >
                    <option value="">全部状态</option>
                    {statuses.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ flex: '1 1 12rem', minWidth: 0 }}>
                  开始日期
                  <input
                    type="date"
                    value={draft.from}
                    onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))}
                    style={{ width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}
                  />
                </label>
                <label style={{ flex: '1 1 12rem', minWidth: 0 }}>
                  结束日期
                  <input
                    type="date"
                    value={draft.to}
                    onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
                    style={{ width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}
                  />
                </label>
              </div>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button className="primary" type="submit" disabled={loading}>
                  查询
                </button>
                <button className="link" type="button" onClick={reset}>
                  重置
                </button>
              </div>
            </form>
            {loading && (
              <div className="pad" role="status">
                正在搜索…
              </div>
            )}
            {error && <Warning text={error} />}
            <div className="stack" style={{ minWidth: 0 }}>
              {items.map((item) => {
                const owner =
                  employees.find((employee) => employee.id === item.employeeId)?.name ?? '未分配'
                return (
                  <button
                    type="button"
                    className="choice"
                    key={item.id}
                    title={item.title}
                    onClick={() => selectResult(item.id)}
                    style={{
                      display: 'block',
                      width: '100%',
                      minWidth: 0,
                      maxWidth: '100%',
                      textAlign: 'left',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    <strong style={{ display: 'block', overflowWrap: 'anywhere' }}>{item.title}</strong>
                    {item.details && (
                      <span style={{ display: 'block', overflowWrap: 'anywhere' }}>{item.details}</span>
                    )}
                    <small style={{ display: 'block', overflowWrap: 'anywhere' }}>
                      {owner} · {statusLabel[item.status]} ·{' '}
                      {new Date(item.updatedAt).toLocaleString('zh-CN')}
                    </small>
                  </button>
                )
              })}
            </div>
            {!loading && searched && !error && !items.length && <Empty>没有匹配的工单</Empty>}
            {searched && before !== null && (
              <button type="button" className="link" disabled={loading} onClick={loadMore}>
                加载更多
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}
