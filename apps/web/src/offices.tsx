import { useState } from 'react'
import {
  CheckIcon,
  PlusIcon,
  GitBranchIcon,
  ArchiveIcon,
  PauseIcon,
  PlayIcon,
  ArrowCounterClockwiseIcon,
  ElevatorIcon,
  UserPlusIcon,
  ArrowLeftIcon,
} from '@phosphor-icons/react'
import type { Snapshot, Lobby, Office, Directory } from '../../../packages/shared/index.js'
import { client, useAction } from './client.js'
import { Avatar, Empty, Modal, Warning } from './ui.js'
type Props = { s: Snapshot; lobby: Lobby; close: () => void; initial: 'list' | 'manage' | 'hire' }
export function OfficesDialog({ s, lobby, close, initial }: Props) {
  const [page, setPage] = useState<'list' | 'new' | 'manage' | 'hire' | 'archive'>(initial)
  const space = s.workspace,
    archived = space.status === 'archived' || lobby.readOnly
  const [name, setName] = useState(''),
    [role, setRole] = useState(''),
    [roots, setRoots] = useState<string[]>([])
  const { act, busy, error, clear } = useAction()
  const change = (p: typeof page) => {
    clear()
    setName('')
    setRole('')
    setPage(p)
  }
  const manage = (status: Office['status']) =>
    act(async () => {
      await client.command('', { status, expectedVersion: space.version }, 'PATCH')
      change('manage')
    })
  const directory = (d: Directory) => (
    <span className="repo">
      <GitBranchIcon />
      <strong>{d.name}</strong>
      <span className="sub">
        {!d.available ? '未连接' : d.accessMode === 'write' ? '可写副本' : '只读'}
      </span>
    </span>
  )
  return (
    <Modal
      close={close}
      title={
        {
          list: '切换办公室',
          new: '新建办公室',
          manage: '办公室设置',
          hire: '添加员工',
          archive: '归档办公室',
        }[page]
      }
    >
      <div className="pad stack">
        {page !== 'list' && (
          <button
            className="link"
            onClick={() => change(page === 'new' || page === 'manage' ? 'list' : 'manage')}
          >
            <ArrowLeftIcon />
            {page === 'new' || page === 'manage' ? '全部办公室' : space.name}
          </button>
        )}
        {page === 'list' && (
          <>
            <div className="office-list">
              {lobby.workspaces.map((item, index) => (
                <button
                  key={item.id}
                  className={'choice ' + (item.id === space.id ? 'selected' : '')}
                  onClick={() => {
                    if (item.id !== space.id) void client.select(item.id)
                    close()
                  }}
                >
                  <span className="floor">
                    <ElevatorIcon size={19} />
                    {index + 1}F
                  </span>
                  <span className="grow">
                    <strong>{item.name}</strong>
                    <small>
                      {{ active: '正常派单', paused: '暂停派单', archived: '已归档' }[item.status]} ·{' '}
                      {item.open} 张未结工单{item.pending ? ' · ' + item.pending + ' 项审批' : ''}
                    </small>
                  </span>
                  {item.id === space.id && <CheckIcon />}
                </button>
              ))}
            </div>
            <div className="actions">
              <button className="secondary" onClick={() => change('manage')}>
                管理当前办公室
              </button>
              <button className="primary" onClick={() => change('new')}>
                <PlusIcon />
                新建办公室
              </button>
            </div>
          </>
        )}
        {page === 'new' && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void act(async () => {
                const id = await client.command('create', { name: name.trim(), roots })
                await client.select(id)
                close()
              })
            }}
          >
            <label>
              项目名称
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如 记账应用"
                maxLength={32}
                required
              />
            </label>
            <div>
              <h3>项目仓库</h3>
              <p className="sub">每间办公室都有独立的团队、对话、工单和交付历史。</p>
            </div>
            {lobby.available.map((d) => (
              <label className="check" key={d.id}>
                <input
                  type="checkbox"
                  checked={roots.includes(d.id)}
                  onChange={() =>
                    setRoots(roots.includes(d.id) ? roots.filter((x) => x !== d.id) : [...roots, d.id])
                  }
                />
                {directory(d)}
              </label>
            ))}
            {!lobby.available.length && <AttachHint />}
            <button className="primary" disabled={busy || !name.trim()}>
              创建并进入
            </button>
          </form>
        )}
        {page === 'manage' && (
          <>
            <h2>{space.name}</h2>
            <div className="stack tight">
              <h3>已登记的仓库</h3>
              {s.roots.map((d) => (
                <div className="box" key={d.id}>
                  {directory(d)}
                </div>
              ))}
              {!s.roots.length && <Empty>还没有登记仓库</Empty>}
              {!archived &&
                lobby.available.map((d) => (
                  <button
                    className="choice"
                    key={d.id}
                    onClick={() =>
                      act(async () => {
                        await client.command('/roots', { expectedVersion: space.version, rootId: d.id })
                      })
                    }
                    disabled={busy}
                  >
                    {directory(d)}
                    <PlusIcon />
                  </button>
                ))}
              <AttachHint />
            </div>
            <div className="stack tight">
              <h3>办公室成员 · {s.employees.length} / 6</h3>
              <div className="avatar-row">
                {s.employees.map((p) => (
                  <span key={p.id}>
                    <Avatar p={p} size={38} />
                    {p.name}
                  </span>
                ))}
              </div>
              {!archived && s.employees.length < 6 && (
                <button className="secondary" onClick={() => change('hire')}>
                  <UserPlusIcon />
                  添加员工
                </button>
              )}
            </div>
            <p className="sub">
              暂停期间，正在执行的任务可以收尾，新任务和队列会等待恢复。归档会保留员工和全部交付记录。
            </p>
            <div className="actions">
              {archived ? (
                <button disabled={busy} className="primary" onClick={() => manage('paused')}>
                  <ArrowCounterClockwiseIcon />
                  恢复到暂停状态
                </button>
              ) : (
                <>
                  <button disabled={busy} className="secondary" onClick={() => change('archive')}>
                    <ArchiveIcon />
                    归档
                  </button>
                  <button
                    disabled={busy}
                    className="primary"
                    onClick={() => manage(space.status === 'active' ? 'paused' : 'active')}
                  >
                    {space.status === 'active' ? (
                      <>
                        <PauseIcon />
                        暂停派单
                      </>
                    ) : (
                      <>
                        <PlayIcon />
                        恢复派单
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </>
        )}
        {page === 'archive' && (
          <>
            <p>归档「{space.name}」后将禁止派单。你仍能查看历史，也可以恢复到暂停状态。</p>
            <button className="danger" disabled={busy} onClick={() => manage('archived')}>
              确认归档
            </button>
          </>
        )}
        {page === 'hire' && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void act(async () => {
                await client.command('/employees', {
                  name: name.trim(),
                  role: role.trim(),
                  expectedVersion: space.version,
                })
                close()
              })
            }}
          >
            <label>
              姓名
              <input maxLength={12} value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label>
              岗位
              <input
                placeholder="例如 交互设计师"
                maxLength={18}
                value={role}
                onChange={(e) => setRole(e.target.value)}
                required
              />
            </label>
            <p className="sub">
              新成员将拥有独立工位，可以接受只读分析或实现任务。默认验证和交付由阿青和小麦负责。
            </p>
            <button className="primary" disabled={busy || !name.trim() || !role.trim()}>
              加入办公室
            </button>
          </form>
        )}
        <Warning text={error} />
      </div>
    </Modal>
  )
}
export function AttachHint() {
  return (
    <p className="hint">
      可以先创建空办公室。登记本机 Git 仓库时，用 <code>pnpm start --repo &quot;目录&quot;</code>{' '}
      只读启动。用 <code>--write</code> 允许修改独立副本。每次启动都需明确授权。
    </p>
  )
}
