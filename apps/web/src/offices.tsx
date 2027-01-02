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
import type { Snapshot, Lobby, Office, Directory, ImportReview } from '../../../packages/shared/index.js'
import { roomNumber } from './buildings.js'
import { lodgeImage } from './lodge/assets.js'
import { roomThemes, type RoomTheme } from '../../../packages/shared/room.js'
import { generalMember } from '../../../packages/shared/staff.js'
import { teamLimit } from '../../../packages/shared/space.js'
import { client, useAction } from './client.js'
import { Avatar, Empty, Modal, Warning } from './ui.js'
import './request.css'
type Props = { s: Snapshot; lobby: Lobby; close: () => void; initial: 'list' | 'manage' | 'hire' | 'new' }
export function OfficesDialog(props: Props) {
  if (props.lobby.account) return null
  return <OfficeSettings {...props} />
}
function OfficeSettings({ s, lobby, close, initial }: Props) {
  const [page, setPage] = useState<'list' | 'new' | 'manage' | 'hire' | 'archive'>(initial)
  const space = s.workspace,
    archived = space.status === 'archived' || lobby.readOnly
  const [name, setName] = useState(''),
    [role, setRole] = useState(''),
    [roots, setRoots] = useState<string[]>([])
  const [theme, setTheme] = useState<RoomTheme>(
    () => (Object.keys(roomThemes) as RoomTheme[])[lobby.workspaces.length % 4],
  )
  const [dynamic, setDynamic] = useState(true)
  const limit = lobby.dynamicEnabled ? teamLimit : 6
  const nextRoom = roomNumber(lobby.workspaces.length)
  const hasThemes = !!lobby.workspaces[0]?.theme
  const [write, setWrite] = useState(false)
  const [remove, setRemove] = useState('')
  const [review, askReview] = useState<ImportReview>()
  const [grant, askGrant] = useState('')
  const [renaming, rename] = useState(false)
  const { act, busy, error, clear } = useAction()
  const change = (p: typeof page) => {
    clear()
    setWrite(false)
    setRemove('')
    askReview(undefined)
    askGrant('')
    rename(false)
    setRoots([])
    setName('')
    setRole('')
    setDynamic(true)
    setPage(p)
  }
  const manage = (status: Office['status']) =>
    act(async () => {
      await client.command('', { status, expectedVersion: space.version }, 'PATCH')
      change('manage')
    })
  const action = (rootId: string, action: 'primary' | 'detach' | 'read' | 'restore') =>
    act(async () => {
      await client.command('/roots/manage', { rootId, action, expectedVersion: space.version })
      setRemove('')
    })
  const pick = (rootId?: string, previous?: ImportReview) =>
    act(async () => {
      const mode = page === 'new' ? 'prepare' : 'register'
      askReview(undefined)
      const result = await client.post<{ id: string; review?: ImportReview }>(
        '/roots/pick',
        {
          commandId: crypto.randomUUID(),
          mode,
          write,
          expectedVersion: space.version,
          rootId,
          review: previous && { ...previous, confirmed: true },
        },
        120_000,
      )
      if (result.review) {
        askReview(result.review)
        return
      }
      await client.refresh()
      if (result.id && mode === 'prepare') setRoots((prev) => [...new Set([...prev, result.id])])
      setWrite(false)
    })
  const picker = lobby.picker && !lobby.readOnly && (
    <div className="stack tight box">
      <label className="check">
        <input
          type="checkbox"
          checked={write}
          onChange={(e) => setWrite(e.target.checked)}
          disabled={busy}
        />
        允许修改独立副本
      </label>
      <p className="sub">
        {lobby.storage === 'layerfs'
          ? '首次导入会复制普通目录，不读取忽略规则。请先移除隐私文件，后续重新授权不会同步外部改动。'
          : '选择本机 Git 仓库根目录。'}
        授权在本次启动期间有效，重新授权时也使用上方选项。
      </p>
      <button disabled={busy} className="secondary" type="button" onClick={() => pick()}>
        <PlusIcon />
        选择本机仓库
      </button>
      {review && (
        <div className="hint stack">
          <strong>检测到未登记的历史版本</strong>
          <p>
            版本 {review.initialId} ·{' '}
            {review.stored === review.current ? '内容与所选目录一致。' : '历史内容与当前目录不同。'}
          </p>
          <p>
            确认后使用已保存的版本，当前文件不会同步。若要导入当前内容，请将文件复制到新的独立目录后选择。
          </p>
          <div className="actions">
            <button type="button" className="link" disabled={busy} onClick={() => askReview(undefined)}>
              取消核对
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => pick(undefined, review)}
            >
              使用历史版本并重新选择原目录
            </button>
          </div>
        </div>
      )}
    </div>
  )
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
          new: initial === 'new' ? '新建项目' : '新建办公室',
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
                    {roomNumber(index).building} · {roomNumber(index).floor}F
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
            className="stack room-create"
            onSubmit={(e) => {
              e.preventDefault()
              void act(async () => {
                const id = await client.command('create', {
                  name: name.trim(),
                  dynamic: lobby.dynamicEnabled && dynamic ? true : undefined,
                  roots,
                  theme: hasThemes ? theme : undefined,
                })
                await client.select(id, 'room')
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
            {lobby.dynamicEnabled && (
              <fieldset className="stack tight" disabled={busy}>
                <legend>项目成员</legend>
                <div className="segmented">
                  <button type="button" aria-pressed={dynamic} onClick={() => setDynamic(true)}>
                    按需组队
                  </button>
                  <button type="button" aria-pressed={!dynamic} onClick={() => setDynamic(false)}>
                    已有团队
                  </button>
                </div>
                <p className="sub">
                  {dynamic
                    ? '先开一间空办公室。写下第一条需求，预览分工后再邀请成员。'
                    : '沿用三人研发团队的初始配置。成员档案和工单独立保存在新项目中。'}
                </p>
              </fieldset>
            )}
            {hasThemes && (
              <fieldset className="room-choices" disabled={busy}>
                <legend>
                  房间风格{' '}
                  <small>
                    {nextRoom.building} 栋 · {nextRoom.floor}F
                  </small>
                </legend>
                {(Object.keys(roomThemes) as RoomTheme[]).map((key) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={theme === key}
                    onClick={() => setTheme(key)}
                  >
                    <img alt="" src={lodgeImage(key, true)} />
                    <span>
                      {roomThemes[key]}
                      {theme === key && <CheckIcon weight="bold" />}
                    </span>
                  </button>
                ))}
              </fieldset>
            )}
            <h3>项目仓库 · 可稍后连接</h3>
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
            {picker ||
              (!lobby.available.length && !lobby.remote && (
                <details className="sub">
                  <summary>如何连接本机仓库</summary>
                  <AttachHint />
                </details>
              ))}
            <button className="primary" disabled={busy || !name.trim()}>
              创建并进入
            </button>
          </form>
        )}
        {page === 'manage' && (
          <>
            {renaming ? (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault()
                  void act(async () => {
                    await client.command('/rename', { expectedVersion: space.version, name: name.trim() })
                    rename(false)
                  })
                }}
              >
                <input
                  aria-label="项目名称"
                  value={name}
                  maxLength={32}
                  required
                  onChange={(e) => setName(e.target.value)}
                />
                <button className="primary" disabled={busy || !name.trim() || name.trim() === space.name}>
                  保存
                </button>
                <button className="link" type="button" onClick={() => rename(false)}>
                  取消
                </button>
              </form>
            ) : (
              <div className="row">
                <h2 className="grow">{space.name}</h2>
                {!archived && (
                  <button
                    className="link"
                    onClick={() => {
                      setName(space.name)
                      rename(true)
                    }}
                  >
                    重命名
                  </button>
                )}
              </div>
            )}
            <div className="stack tight">
              <h3>已登记的仓库</h3>
              {!archived && picker}
              {s.roots.map((d) => (
                <div className="box stack tight" key={d.id}>
                  <div className="row">
                    {directory(d)}
                    {d.isPrimary && <small className="sub">主仓库</small>}
                  </div>
                  {!archived && (
                    <div className="repo-tools">
                      {!d.isPrimary && (
                        <button className="link" disabled={busy} onClick={() => action(d.id, 'primary')}>
                          设为主仓库
                        </button>
                      )}
                      {!d.sample && (
                        <>
                          {d.managed && !lobby.remote && d.available && d.accessMode === 'read' && (
                            <button className="link" disabled={busy} onClick={() => askGrant(d.id)}>
                              授权修改副本
                            </button>
                          )}
                          {!d.managed && lobby.picker && (
                            <button className="link" disabled={busy} onClick={() => pick(d.id)}>
                              重新授权
                            </button>
                          )}
                          {d.available && d.accessMode === 'write' && (
                            <button className="link" disabled={busy} onClick={() => action(d.id, 'read')}>
                              改为只读
                            </button>
                          )}
                          <button className="link" disabled={busy} onClick={() => setRemove(d.id)}>
                            移除仓库
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  {grant === d.id && d.accessMode === 'read' && (
                    <div className="hint stack">
                      <p>允许在「{d.name}」的独立副本上执行修改。此授权在重启后保留，可随时改为只读。</p>
                      <div className="actions">
                        <button className="link" onClick={() => askGrant('')}>
                          取消
                        </button>
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={() =>
                            act(async () => {
                              await client.command('/versions/workspaces/grant-write', {
                                rootId: d.id,
                                expectedVersion: space.version,
                                confirmed: true,
                              })
                              askGrant('')
                            })
                          }
                        >
                          确认授权修改副本
                        </button>
                      </div>
                    </div>
                  )}
                  {remove === d.id && (
                    <div className="stack tight">
                      <p className="hint">
                        将「{d.name}」移出项目，保留历史交付记录和磁盘文件。恢复时默认只读。
                      </p>
                      <div className="actions">
                        <button className="link" onClick={() => setRemove('')}>
                          取消
                        </button>
                        <button className="danger" disabled={busy} onClick={() => action(d.id, 'detach')}>
                          确认移除
                        </button>
                      </div>
                    </div>
                  )}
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
              {!archived &&
                s.detached?.map((d) => (
                  <div key={d.id} className="row">
                    <span className="sub grow">已移除 · {d.name}</span>
                    {d.available ? (
                      <button className="link" disabled={busy} onClick={() => action(d.id, 'restore')}>
                        恢复只读
                      </button>
                    ) : (
                      lobby.picker && (
                        <button disabled={busy} className="link" onClick={() => pick(d.id)}>
                          重新授权
                        </button>
                      )
                    )}
                  </div>
                ))}
              {!lobby.picker && <AttachHint />}
            </div>
            <div className="stack tight">
              <h3>
                办公室成员 · {s.employees.length} / {limit}
              </h3>
              <div className="avatar-row">
                {s.employees.map((p) => (
                  <span key={p.id}>
                    <Avatar p={p} size={38} />
                    {p.name}
                  </span>
                ))}
              </div>
              {!archived && s.employees.length < limit && (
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
                  role: role.trim() || generalMember,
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
                placeholder="选填，默认通用成员"
                maxLength={18}
                value={role}
                onChange={(e) => setRole(e.target.value)}
              />
            </label>
            <p className="sub">
              在员工档案中设置擅长的能力。通用任务按需分工，研发任务仍可指定测试与交付负责人。
            </p>
            <button className="primary" disabled={busy || !name.trim()}>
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
      可以先创建空办公室。登记外部项目时，用 <code>pnpm start --repo &quot;目录&quot;</code> 只读启动。用{' '}
      <code>--write</code> 允许修改独立副本。每次启动都需明确授权。
    </p>
  )
}
