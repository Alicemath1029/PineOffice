import { useEffect, useState } from 'react'
import type { Snapshot } from '../../../packages/shared/index.js'
import type {
  Approval,
  IntegrationPreview,
  IntegrationRecord,
} from '../../../packages/shared/integrations.js'
import { client, useAction } from './client.js'
import { prettyTime, Warning } from './ui.js'

function sourceName(preview: IntegrationPreview, source: number) {
  return source === 0
    ? '主版本 ' + preview.target.slice(0, 12)
    : '输入 ' + source + ' · ' + preview.inputs[source - 1]?.commit.slice(0, 12)
}
export function IntegrationChooser({
  rootId,
  parents,
  rebase,
  target,
  change,
}: {
  rootId: string
  parents: string[]
  rebase: boolean
  target: string
  change: (approval?: Approval) => void
}) {
  const { busy, error, act } = useAction()
  const [preview, show] = useState<IntegrationPreview>()
  const [picks, choose] = useState<number[]>([])
  const [reason, explain] = useState('')
  const ready = !!preview && picks.every((id) => id >= 0) && (!picks.length || !!reason.trim())
  return (
    <fieldset className="stack">
      <legend>集成预览</legend>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void act(async () => {
            show(undefined)
            change()
            const result = await client.post<IntegrationPreview>(
              '/integrations/preview',
              { rootId, inputRevisionIds: parents, rebase },
              120000,
            )
            if (result.target !== target) throw new Error('正式版本已变化，请重新打开工单。')
            show(result)
            choose(result.conflicts.map(() => -1))
            explain('')
          })
        }
      >
        {busy ? '正在核对文件…' : '核对集成输入'}
      </button>
      <Warning text={error} />
      {preview && (
        <>
          <p className="sub">
            目标基线 {preview.target.slice(0, 12)} ·{' '}
            {preview.conflicts.length
              ? preview.conflicts.length + ' 处冲突。选择目录将保留该来源下的全部子项。'
              : '没有文件冲突。'}
          </p>
          {preview.conflicts.map(({ path, options }, i) => (
            <label key={path} style={{ overflowWrap: 'anywhere' }}>
              {path}
              <select
                value={picks[i]}
                onChange={(e) => {
                  change()
                  choose(picks.map((v, j) => (i === j ? Number(e.target.value) : v)))
                }}
              >
                <option value={-1}>选择保留的版本</option>
                {options.map(({ source, mode, hash }) => (
                  <option value={source} key={source}>
                    {sourceName(preview, source)} ·{' '}
                    {mode === undefined ? '删除' : mode === 0 ? '目录' : mode + ' · ' + hash?.slice(0, 10)}
                  </option>
                ))}
              </select>
            </label>
          ))}
          {!!preview.conflicts.length && (
            <label>
              解决原因
              <input
                value={reason}
                maxLength={500}
                onChange={(e) => {
                  change()
                  explain(e.target.value)
                }}
              />
            </label>
          )}
          <label className="check">
            <input
              key={JSON.stringify([picks, reason])}
              type="checkbox"
              disabled={!ready}
              onChange={(e) =>
                change(
                  e.target.checked
                    ? { preview: preview.preview, picks, rebase, reason: reason.trim() }
                    : undefined,
                )
              }
            />
            确认以上集成方案，封存后再执行并重新验收
          </label>
        </>
      )}
    </fieldset>
  )
}

export function IntegrationHistory({ s }: { s: Snapshot }) {
  const [rows, setRows] = useState<IntegrationRecord[]>([])
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    void client.get<IntegrationRecord[]>('/integrations').then(
      (data) => {
        if (active) {
          setRows(data)
          fail('')
        }
      },
      (e) => {
        if (active) fail(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [s])
  if (error) return <Warning text={error} />
  if (!rows.length) return null
  return (
    <details className="hint">
      <summary>集成记录 · {rows.length}</summary>
      {rows.map(({ runId, taskId, review, approval, reviewedAt, commitId, digest, candidate }) => (
        <section className="stack" style={{ overflowWrap: 'anywhere' }} key={runId}>
          <strong>
            {s.tasks.find((t) => t.id === taskId)?.title} · {commitId ? '已封存' : '未封存'}
          </strong>
          <div className="sub">
            {prettyTime(reviewedAt)} · 基线 {review.base.slice(0, 12)}
            {review.base !== review.target ? ' → ' + review.target.slice(0, 12) : ''}
          </div>
          <div>
            {review.inputs.map((item, i) => (
              <div key={item.id} title={item.digest}>
                {sourceName(review, i + 1)}
              </div>
            ))}
          </div>
          {commitId && (
            <div title={digest ?? ''}>
              集成 {commitId.slice(0, 12)} · {candidate ? '候选 ' + candidate.slice(0, 12) : '尚无交付'}
            </div>
          )}
          {review.conflicts.map(({ path, options }, index) => {
            const choice = approval?.preview === review.preview ? approval.picks[index] : undefined
            return (
              <div key={path}>
                {path} ·{' '}
                {choice !== undefined && options.some((o) => o.source === choice)
                  ? sourceName(review, choice)
                  : '未解决'}
              </div>
            )
          })}
          {approval?.reason && <p className="sub">所有者说明 · {approval.reason}</p>}
        </section>
      ))}
    </details>
  )
}
