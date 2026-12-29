import { useState } from 'react'
import type { ExportPreview, ExportState, PendingImport } from '../../../packages/shared/versions.js'
import { client, useAction } from './client.js'
import { Warning, prettyTime } from './ui.js'

const path = '/versions/workspaces/exports/'
const label = { read: '只读', verify: '验证' }
function PendingExport({ row, refresh }: { row: ExportState['pending'][number]; refresh: () => void }) {
  const [preview, show] = useState<ExportPreview>()
  const [reason, explain] = useState('')
  const [settled, confirm] = useState(false)
  const { act, busy, error } = useAction()
  const reset = () => {
    show(undefined)
    explain('')
    confirm(false)
  }
  const preserve = () =>
    act(async () => {
      try {
        await client.post(
          path + 'preserve',
          { ...preview, reason, settled, confirmed: true, commandId: crypto.randomUUID() },
          300000,
        )
      } finally {
        reset()
        refresh()
      }
    })
  return (
    <section className="hint stack">
      <strong>
        {label[row.purpose]}导出副本待核对 · {row.runId}
      </strong>
      <Warning text={error} />
      {!row.ready ? (
        <p>请先核对运行状态并确认执行进程已结束。</p>
      ) : !preview ? (
        <button
          className="link"
          disabled={busy}
          onClick={() =>
            void act(async () =>
              show(await client.post<ExportPreview>(path + row.runId + '/preview', {}, 300000)),
            )
          }
        >
          核对导出副本
        </button>
      ) : (
        <>
          <p>
            {preview.entries} 项 · 内容摘要 {preview.digest}
          </p>
          <p>
            {preview.preserved
              ? '副本已转存，核对后补记回执。'
              : '原目录将整体移入工作室的 preserved 目录，随离线备份保存。'}
            不会修改项目或生成交付。
          </p>
          <label className="check">
            <input type="checkbox" checked={settled} onChange={(event) => confirm(event.target.checked)} />
            我已核实进程结束，并确认保全此副本
          </label>
          <input
            aria-label="副本核对依据"
            placeholder="副本核对依据"
            value={reason}
            maxLength={500}
            onChange={(event) => explain(event.target.value)}
          />
          <div className="actions">
            <button className="link" disabled={busy} onClick={reset}>
              取消
            </button>
            <button className="primary" disabled={busy || !settled || !reason.trim()} onClick={preserve}>
              {preview.preserved ? '确认补记回执' : '确认隔离转存'}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
export function ExportRecovery({ state, refresh }: { state: ExportState; refresh: () => void }) {
  return (
    <>
      {state.pending.map((row) => (
        <PendingExport key={row.runId} row={row} refresh={refresh} />
      ))}
      {!!state.closed.length && (
        <details>
          <summary>已保全的导出副本 · {state.closed.length}</summary>
          {state.closed.map((row) => (
            <p className="hint" key={row.runId}>
              {label[row.purpose]} · {prettyTime(row.decidedAt)} · {row.reason}
              <br />
              preserved/{row.archive}/{row.runId}
            </p>
          ))}
        </details>
      )}
    </>
  )
}

export function ImportRecovery({ row, refresh }: { row: PendingImport; refresh: () => void }) {
  const [settled, confirm] = useState(false)
  const [reason, explain] = useState('')
  const { act, busy, error } = useAction()
  return (
    <section className="hint stack">
      <strong>未完成的导入 · {row.project}</strong>
      <p>内容摘要 {row.digest}</p>
      <p>
        已创建项目时，请在办公室设置重新选择原目录核对。仅在导入进程已停止且未创建项目时关闭。关闭不会重试导入。
      </p>
      <Warning text={error} />
      <label className="check">
        <input type="checkbox" checked={settled} onChange={(e) => confirm(e.target.checked)} />
        我已核实导入进程停止，确认未创建项目
      </label>
      <input
        aria-label="导入核对依据"
        placeholder="导入核对依据"
        value={reason}
        maxLength={500}
        onChange={(e) => explain(e.target.value)}
      />
      <button
        className="secondary"
        disabled={busy || !settled || !reason.trim()}
        onClick={() =>
          void act(async () => {
            await client.post('/versions/workspaces/imports/close', {
              ...row,
              commandId: crypto.randomUUID(),
              confirmed: true,
              reason,
              settled,
            })
            refresh()
          })
        }
      >
        核对并关闭未完成的导入
      </button>
    </section>
  )
}
