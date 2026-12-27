import { useEffect, useState } from 'react'
import {
  ArchiveIcon,
  ArrowClockwiseIcon,
  CheckCircleIcon,
  ClockCounterClockwiseIcon,
  DatabaseIcon,
  ShieldCheckIcon,
  TrashIcon,
} from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import {
  restoreConfirmation,
  type MaintenanceState,
  type MaintenanceInput,
  type BackupInfo,
} from '../../../packages/shared/maintenance.js'
import { client, useAction } from './client.js'
import { Modal, Empty, Warning } from './ui.js'
import './maintenance.css'

const time = (timestamp: number) => new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
const size = (bytes: number) =>
  bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.ceil(bytes / 1024)) + ' KB'
type Confirm = 'create' | 'cancel' | 'cleanup' | BackupInfo
export function Maintenance({ s, close }: { s: Snapshot; close: () => void }) {
  const [data, show] = useState<MaintenanceState>(),
    [tick, load] = useState(0),
    [error, fail] = useState('')
  const [selected, select] = useState<string[]>([]),
    [dialog, ask] = useState<Confirm>(),
    [typed, type] = useState('')
  const [message, success] = useState('')
  const action = useAction()
  useEffect(() => {
    let current = true
    show(undefined)
    fail('')
    void client.get<MaintenanceState>('/maintenance').then(
      (value) => {
        if (current) show(value)
      },
      (e: Error) => {
        if (current) fail(e.message)
      },
    )
    return () => {
      current = false
    }
  }, [tick, s.workspace.id])
  const reload = () => {
    ask(undefined)
    type('')
    select([])
    action.clear()
    load((t) => t + 1)
  }
  const request = (choice?: Confirm) => {
    ask(choice)
    type('')
    success('')
    action.clear()
  }
  function send(input: MaintenanceInput) {
    void action.act(async () => {
      success('')
      const result = await client.post<{ message: string }>('/maintenance', input, 240000)
      success(result.message)
      if (input.action !== 'verify') reload()
    })
  }
  const chosen = data?.candidates.filter((item) => selected.includes(item.id)) ?? []
  const guard = () => ({ commandId: crypto.randomUUID(), confirm: true as const })
  function confirm() {
    if (!dialog || !data) return
    if (dialog === 'create') send({ ...guard(), action: 'create' })
    else if (dialog === 'cleanup')
      send({ ...guard(), action: 'cleanup', token: data.token, items: selected })
    else if (dialog === 'cancel' && data.pending) send({ ...guard(), action: 'cancel', id: data.pending })
    else if (typeof dialog !== 'string' && typed === restoreConfirmation)
      send({ ...guard(), action: 'restore', token: data.token, id: dialog.id, phrase: restoreConfirmation })
  }
  const disabled = action.busy || data?.busy || !!data?.pending
  return (
    <Modal
      title="数据管理"
      wide
      close={() => {
        if (!action.busy) close()
      }}
    >
      <div className="mt-pad pad stack">
        <div className="mt-line">
          <div className="mt-heading">
            <DatabaseIcon weight="duotone" />
            <div>
              <h2>本机工作室</h2>
              <p className="sub">操作范围包含这台设备上的全部办公室</p>
            </div>
          </div>
          <button
            className="icon"
            disabled={action.busy}
            aria-label="刷新数据概览"
            onClick={() => {
              success('')
              reload()
            }}
          >
            <ArrowClockwiseIcon />
          </button>
        </div>
        <Warning text={error || action.error} />
        {message && (
          <p className="mt-result" role="status">
            <CheckCircleIcon weight="fill" />
            {message}
          </p>
        )}
        {!data ? (
          !error && <p className="sub">正在读取本机记录…</p>
        ) : dialog ? (
          <section className="mt-confirm stack">
            {dialog === 'create' ? (
              <>
                <h3>创建全部办公室的快照</h3>
                <p>
                  将在当前工作室的数据目录中保存 SQLite
                  快照、交付补丁、报告和预览截图。快照与工作室在同一设备上，不包含 Git
                  仓库、模型登录信息或临时副本。
                </p>
              </>
            ) : dialog === 'cancel' ? (
              <>
                <h3>取消下次启动恢复</h3>
                <p>启动工作室时将继续使用当前数据。原快照仍保留在本机。</p>
              </>
            ) : dialog === 'cleanup' ? (
              <>
                <h3>
                  永久清理 {chosen.length} 项 ·{' '}
                  {size(chosen.reduce((total, item) => total + item.bytes, 0))}
                </h3>
                <p>清理后无法撤销。当前工作室的交付证据、有效运行和原始仓库都会保留。</p>
                <ul>
                  {chosen.map((item) => (
                    <li key={item.id}>
                      {item.label} · {time(item.createdAt)} · {size(item.bytes)}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <h3>下次启动时恢复到 {time(dialog.createdAt)}</h3>
                <p>
                  快照 <code>{dialog.id.slice(0, 8)}</code> 内有 {dialog.offices} 间办公室和 {dialog.files}{' '}
                  份证据及截图。恢复将覆盖工作室当前记录，并停用旧访问凭据和计划任务。
                </p>
                <p>
                  启动时会先保存回滚快照。恢复不会更改本机仓库、Git
                  分支或远程平台。若有运行中的任务或新增活动，恢复会自动取消。
                </p>
                <label>
                  输入“{restoreConfirmation}”以确认
                  <input
                    value={typed}
                    onChange={(e) => type(e.target.value)}
                    autoComplete="off"
                    disabled={action.busy}
                  />
                </label>
              </>
            )}
            <div className="mt-line">
              <button className="secondary" disabled={action.busy} onClick={() => request()}>
                返回
              </button>
              <button
                className={dialog === 'create' || dialog === 'cancel' ? 'primary' : 'danger'}
                disabled={action.busy || (typeof dialog === 'object' && typed !== restoreConfirmation)}
                onClick={confirm}
              >
                {action.busy
                  ? '正在处理…'
                  : dialog === 'create'
                    ? '确认创建快照'
                    : dialog === 'cleanup'
                      ? '确认永久清理'
                      : dialog === 'cancel'
                        ? '确认取消恢复'
                        : '安排恢复'}
              </button>
            </div>
          </section>
        ) : (
          <>
            <div className="mt-stats">
              {[
                ['办公室', data.offices],
                ['工单', data.tasks],
                ['交付证据', data.evidence],
                ['本机快照', data.backups.length],
              ].map(([key, value]) => (
                <div key={key}>
                  <small>{key}</small>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
            {data.busy && <Warning text="工作室仍有任务、预览或仓库操作。完成后请刷新。" />}
            {data.pending ? (
              <div className="mt-line mt-pending">
                <div>
                  <h3>已安排恢复 · {data.pending.slice(0, 8)}</h3>
                  <p>关闭并重新启动工作室后生效。请避免新增活动。</p>
                </div>
                <button className="secondary" disabled={action.busy} onClick={() => request('cancel')}>
                  取消恢复
                </button>
              </div>
            ) : (
              data.last && <p className="sub">{data.last}</p>
            )}
            <div className="mt-line">
              <div>
                <h3>备份与恢复</h3>
                <p className="sub">仅接受本机创建且完整的快照，不备份原始仓库。</p>
              </div>
              <button className="primary" disabled={disabled} onClick={() => request('create')}>
                <ArchiveIcon />
                创建快照
              </button>
            </div>
            {data.unavailable > 0 && (
              <Warning text={data.unavailable + ' 份快照清单无法验证，已保留原文件。'} />
            )}
            {!data.backups.length ? (
              <Empty>尚无本机快照。可在重要改动前保存当前状态。</Empty>
            ) : (
              <div className="mt-list">
                {data.backups.map((item) => (
                  <div className="mt-line" key={item.id}>
                    <div>
                      <strong>{time(item.createdAt)}</strong>{' '}
                      <small>
                        {item.kind === 'manual' ? '手动' : '回滚'} · {item.id.slice(0, 8)}
                      </small>
                      <p>
                        {item.offices} 间办公室 · {item.files} 份证据与截图 · {size(item.bytes)}
                      </p>
                    </div>
                    <div className="mt-controls">
                      <button
                        className="link"
                        disabled={action.busy}
                        onClick={() => send({ ...guard(), action: 'verify', id: item.id })}
                      >
                        <ShieldCheckIcon />
                        校验
                      </button>
                      <button className="link" disabled={disabled} onClick={() => request(item)}>
                        <ClockCounterClockwiseIcon />
                        恢复
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <section className="mt-clean stack tight">
              <div className="mt-line">
                <h3>可清理项目 · {data.candidates.length}</h3>
                <button
                  className="secondary"
                  disabled={disabled || !selected.length}
                  onClick={() => request('cleanup')}
                >
                  <TrashIcon />
                  清理所选{selected.length ? ' · ' + selected.length : ''}
                </button>
              </div>
              <p className="sub">
                保留最近 3 份快照及最新回滚点。仅列出当前办公室超过 24 小时、可核实且无运行关联的临时副本。
              </p>
              {data.candidates.map((item) => (
                <label key={item.id} className="check">
                  <input
                    type="checkbox"
                    disabled={disabled || (!selected.includes(item.id) && selected.length >= 100)}
                    checked={selected.includes(item.id)}
                    onChange={(e) =>
                      select(
                        e.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span>
                    {item.label} · {time(item.createdAt)} · {size(item.bytes)}
                  </span>
                </label>
              ))}
            </section>
          </>
        )}
      </div>
    </Modal>
  )
}
