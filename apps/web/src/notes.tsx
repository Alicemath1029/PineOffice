import { useState } from 'react'
import { NotebookIcon, PencilSimpleIcon, TrashIcon, PlusIcon, ArrowLeftIcon } from '@phosphor-icons/react'
import type { Note, Snapshot } from '../../../packages/shared/index.js'
import { client, useAction, useStudio } from './client.js'
import { Modal, Empty, Warning } from './ui.js'

export type Reference = Pick<Note, 'id' | 'version'>
export function MemoryPicker({
  s,
  employee,
  refs,
  select,
}: {
  s: Snapshot
  employee: string
  refs: Reference[]
  select: (refs: Reference[]) => void
}) {
  const choices = s.notes.filter((n) => !n.employeeId || n.employeeId === employee)
  if (!choices.length) return null
  return (
    <details className="memory-picker">
      <summary>附上项目记忆 · 已选 {refs.length} / 8</summary>
      <p className="sub">仅把本次勾选的内容发给模型。</p>
      {choices.map((n) => {
        const picked = refs.some((ref) => ref.id === n.id && ref.version === n.version)
        return (
          <label className="check" key={n.id}>
            <input
              type="checkbox"
              checked={picked}
              disabled={!picked && refs.length >= 8}
              onChange={() =>
                select(
                  picked
                    ? refs.filter((ref) => ref.id !== n.id)
                    : [...refs, { id: n.id, version: n.version }],
                )
              }
            />
            <span>{n.content}</span>
          </label>
        )
      })}
    </details>
  )
}
export function Notes({ s, close, selected }: { s: Snapshot; close: () => void; selected?: string }) {
  const [owner, select] = useState(selected ?? '')
  const [content, setText] = useState(''),
    [editing, setEditing] = useState<Note | 'create' | null>(null)
  const [deleting, remove] = useState(false)
  const { act, busy, error, clear } = useAction()
  const { lobby, network } = useStudio()
  const editable =
    lobby?.account?.role !== 'viewer' &&
    s.workspace.status !== 'archived' &&
    !lobby?.readOnly &&
    network === 'online'
  const edit = (n: Note | 'create' | null) => {
    setEditing(n)
    clear()
    remove(false)
    setText(n && n !== 'create' ? n.content : '')
    if (n && n !== 'create') select(n.employeeId ?? '')
  }
  const save = () =>
    act(async () => {
      if (!editable || !editing || (lobby?.account && editing !== 'create')) return
      if (editing === 'create')
        await client.command('/notes', { employeeId: owner || null, content: content.trim() })
      else
        await client.command('/notes/' + editing.id + (deleting ? '/delete' : '/update'), {
          content: deleting ? undefined : content.trim(),
          expectedVersion: editing.version,
        })
      edit(null)
    })
  const name = (id: string | null) =>
    [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === id)?.name ?? '全体成员'
  return (
    <Modal close={close} title="项目记忆">
      <div className="pad stack">
        {editing && (!lobby?.account || (lobby.account.role === 'editor' && editing === 'create')) ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <button type="button" className="link" onClick={() => edit(null)}>
              <ArrowLeftIcon />
              全部记录
            </button>
            <label>
              记忆归属
              <select
                value={owner}
                disabled={editing !== 'create'}
                onChange={(e) => select(e.target.value)}
              >
                <option value="">全体成员</option>
                {s.employees.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              已确认的项目决定
              <textarea
                value={content}
                onChange={(e) => setText(e.target.value)}
                rows={5}
                maxLength={500}
                disabled={deleting}
                placeholder="例如，商品标题在手机端最多两行，桌面端保持单行。请勿记录密码或密钥。"
              />
            </label>
            <Warning text={error} />
            {deleting && <p>删除后，后续任务不能再引用这条记录。已发送的模型请求和既有备份仍会保留。</p>}
            <div className="actions">
              {editing !== 'create' && (
                <button
                  type="button"
                  disabled={busy || !editable}
                  className="secondary"
                  onClick={() => remove(!deleting)}
                >
                  {deleting ? (
                    '取消'
                  ) : (
                    <>
                      <TrashIcon />
                      删除
                    </>
                  )}
                </button>
              )}
              <button
                className={deleting ? 'danger' : 'primary'}
                disabled={!editable || busy || (!deleting && !content.trim())}
              >
                {deleting ? '确认删除' : '确认保存'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <p className="hint">
              手动保存「{s.workspace.name}」的决定。派单时可以逐条选择，其他办公室不会看到这些记录。
            </p>
            {editable && (
              <button className="primary" onClick={() => edit('create')} disabled={s.notes.length >= 64}>
                <PlusIcon />
                添加记忆
              </button>
            )}
            {s.notes.length === 0 && (
              <Empty>
                <NotebookIcon />
                暂时没有记录
              </Empty>
            )}
            {s.notes.map((n) => (
              <article key={n.id} className="note">
                <div className="row">
                  <strong>{name(n.employeeId)}</strong>
                  <small className="grow">{new Date(n.updatedAt).toLocaleDateString('zh-CN')}</small>
                  {editable && !lobby?.account && (
                    <button className="link" onClick={() => edit(n)}>
                      <PencilSimpleIcon />
                      编辑
                    </button>
                  )}
                </div>
                <p>{n.content}</p>
              </article>
            ))}
          </>
        )}
      </div>
    </Modal>
  )
}
