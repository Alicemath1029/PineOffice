import { useState } from 'react'
import type { Snapshot } from '../../../packages/shared/index.js'
import type {
  BranchRecord,
  CleanupPreview,
  DecisionPreview,
  WorkspacePreview,
} from '../../../packages/shared/versions.js'
import { client, useAction } from './client.js'
import { prettyTime, Warning } from './ui.js'

type Review = { mode: 'release' | 'branch' | 'workspace'; id: string; refresh: () => void }
type Preview = DecisionPreview | CleanupPreview | WorkspacePreview
export function VersionReview({ mode, id, refresh }: Review) {
  const [preview, show] = useState<Preview>()
  const [reason, explain] = useState('')
  const [settled, confirm] = useState(false)
  const { act, busy, error } = useAction()
  const release = mode === 'release'
  const workspace = mode === 'workspace'
  const reset = () => {
    show(undefined)
    explain('')
    confirm(false)
  }
  const inspect = () =>
    act(async () => {
      const url = release
        ? '/versions/' + id + '/decision-preview'
        : (workspace ? '/versions/workspaces/' : '/versions/branches/') + id + '/preview'
      show(await client.post<Preview>(url, {}, 300000))
    })
  const approve = () =>
    act(async () => {
      if (!preview) return
      try {
        await client.post(
          release
            ? '/versions/decide'
            : workspace
              ? '/versions/workspaces/close'
              : '/versions/branches/clean',
          {
            ...preview,
            reason,
            confirmed: true,
            commandId: crypto.randomUUID(),
            ...(release || workspace ? { settled } : {}),
          },
          600000,
        )
      } finally {
        reset()
        refresh()
      }
    })
  return (
    <div className="stack">
      <Warning text={error} />
      {!preview ? (
        <div className="row">
          <button className="link" disabled={busy} onClick={() => void inspect()}>
            {release ? '预览异常发布裁决' : workspace ? '核对保留工作区' : '预览清理'}
          </button>
        </div>
      ) : (
        <>
          {'observedMain' in preview ? (
            <>
              <p title={preview.observedMain}>
                当前主版本 {preview.observedMain.slice(0, 12)} ·
                {preview.observedMain === preview.expectedMain ? '仍为发布前版本' : '与候选内容不同'}
              </p>
              <p>关闭后可发布其他候选。此次结果仍无法确认，系统会保留记录，不会更改主分支或重发此候选。</p>
              <label className="check">
                <input type="checkbox" checked={settled} onChange={(e) => confirm(e.target.checked)} />
                我已核实发布进程已结束，没有在途写入
              </label>
            </>
          ) : 'observedHead' in preview ? (
            <>
              <p title={preview.expected}>
                起始版本 {preview.expected.slice(0, 12)} ·{' '}
                {preview.directory ? '原目录为空' : '原目录已不存在'} · 项目无挂载
              </p>
              {preview.observedHead ? (
                <p>
                  分支头 {preview.observedHead} · 内容摘要 {preview.observedTree}
                </p>
              ) : (
                <Warning text="未找到分支，请确认派生结果及本地文件均已核对。" />
              )}
              <p>仅关闭本次租约。保留分支和原始记录，不自动重试或生成交付。</p>
              <label className="check">
                <input type="checkbox" checked={settled} onChange={(e) => confirm(e.target.checked)} />
                我已确认执行器和写入进程已结束，工作区已卸载且文件已保全
              </label>
            </>
          ) : (
            <p title={preview.expected}>
              该分支已正常卸载，仍停在起始版本 {preview.expected.slice(0, 12)}，没有检查点或集成版本。
              确认后将移除这个临时分支。
            </p>
          )}
          <input
            aria-label={release ? '裁决理由' : workspace ? '工作区核对依据' : '清理理由'}
            placeholder="填写核对依据和理由"
            maxLength={500}
            value={reason}
            onChange={(e) => explain(e.target.value)}
          />
          <div className="repo-tools">
            <button
              disabled={busy || !reason.trim() || ((release || workspace) && !settled)}
              onClick={() => void approve()}
            >
              {release ? '确认关闭异常发布' : workspace ? '确认关闭租约' : '确认移除空分支'}
            </button>
            <button className="link" disabled={busy} onClick={reset}>
              取消
            </button>
          </div>
        </>
      )}
    </div>
  )
}

const labels = { eligible: '可预览', unknown: '清理待核对', removed: '已移除', retained: '已保留' }
export function BranchHistory({
  s,
  rows,
  refresh,
  local,
}: {
  s: Snapshot
  rows: BranchRecord[]
  refresh: () => void
  local: boolean
}) {
  const { act, busy, error } = useAction()
  return (
    <details open={rows.some((r) => r.state === 'unknown')}>
      <summary>临时分支与清理记录 · {rows.length}</summary>
      <div className="stack">
        <p className="sub">只清理已关闭且未保存过版本的临时分支。始终保留交付和集成分支。</p>
        <Warning text={error} />
        {rows.map((row) => {
          const root = s.roots.find((r) => r.id === row.rootId)
          const allowed = s.workspace.status === 'active' && root?.available && root.accessMode === 'write'
          return (
            <section className="stack hint" key={row.runId}>
              <strong title={row.branch}>
                {root?.name} · {row.branch.slice(0, 12)} · {labels[row.state]}
              </strong>
              {row.requestedAt && (
                <p>
                  所有者于 {prettyTime(row.requestedAt)} 批准 · {row.reason}
                </p>
              )}
              {allowed && row.state === 'eligible' && (
                <VersionReview mode="branch" id={row.runId} refresh={refresh} />
              )}
              {local && row.state === 'unknown' && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await client.post(
                        '/versions/branches/' + row.runId + '/reconcile',
                        { settled: true },
                        300000,
                      )
                      refresh()
                    })
                  }
                >
                  已确认清理进程结束，仅核对结果
                </button>
              )}
            </section>
          )
        })}
      </div>
    </details>
  )
}
