import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeftIcon,
  CheckCircleIcon,
  WarningCircleIcon,
  XCircleIcon,
  ArrowsOutSimpleIcon,
} from '@phosphor-icons/react'
import {
  caseLabel,
  runLabel,
  statusLabel,
  type Evidence,
  type Snapshot,
} from '../../../packages/shared/index.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'
import { fileUrl, useStudio } from './client.js'
import { comparison, selectedCheck } from './scene/review.js'

export interface ReviewTarget {
  taskId: string
  revisionId: string
  verifyId?: string
}

function PreviewImage({ s, item, label }: { s: Snapshot; item: Evidence; label: string }) {
  const [failed, fail] = useState(false)
  return failed ? (
    <span role="status">截图无法读取</span>
  ) : (
    <img src={fileUrl(s.workspace.id, item.id)} alt={label} onError={() => fail(true)} />
  )
}

export function Review({
  s,
  target,
  zoom,
  showImage,
  back,
  openCurrent,
}: {
  s: Snapshot
  target: ReviewTarget
  zoom?: string
  showImage: (id?: string) => void
  back: () => void
  openCurrent: () => void
}) {
  const { network } = useStudio()
  const [chosen, choose] = useState<string>()
  const content = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    if (!zoom)
      (trigger.current ?? content.current?.querySelector<HTMLElement>('.review-body'))?.focus({
        preventScroll: true,
      })
    else
      content.current
        ?.querySelector<HTMLButtonElement>('.review-full button')
        ?.focus({ preventScroll: true })
  }, [zoom])
  const task = s.tasks.find((t) => t.id === target.taskId)
  const v = s.revisions.find((r) => r.id === target.revisionId && r.taskId === target.taskId)
  if (!task || !v)
    return (
      <div className="agent-nothing">
        这份修订已不可用。
        <button className="review-return" onClick={back}>
          返回电脑
        </button>
      </div>
    )
  const verify = s.runs.find(
    (r) => r.id === target.verifyId && r.taskId === task.id && r.revisionId === v.id && r.mode === 'verify',
  )
  const checks = verify ? s.checks.filter((c) => c.runId === verify.id && c.revisionId === v.id) : []
  const current = selectedCheck(checks, chosen)
  const { before, after, baseline } = comparison(s, v, current)
  const members = [...s.employees, ...(s.alumni ?? [])]
  const name = (id?: string) => members.find((p) => p.id === id)?.name
  const maker = s.runs.find((r) => r.id === v.sourceRunId && r.taskId === task.id)
  const latest = s.runs.find((r) => r.mode === 'verify' && r.taskId === task.id && r.revisionId === v.id)
  const history = task.currentRevisionId !== v.id
  const images = [
    { item: before, label: '修改前' },
    { item: after, label: baseline === v ? '基线' : '本次结果' },
  ]
  const enlarged = images.find((p) => p.item && p.item.id === zoom)
  return (
    <div className="review-reader" data-revision={v.id} data-verify={verify?.id} ref={content}>
      <div className="agent-subject">
        <h2>{task.title}</h2>
        <span className="agent-status">{history ? '历史修订' : statusLabel[task.status]}</span>
      </div>
      <div className="review-body" hidden={!!enlarged} tabIndex={0}>
        <div className="review-notes">
          <h3>{v.sourceRunId ? '修订 ' + v.id.slice(0, 7) : '原始基线'}</h3>
          <p>
            {maker && <>实现 · {name(maker.employeeId) ?? '成员已离开'}　</>}
            {verify && (
              <>
                {v.sourceRunId ? '复验' : '检查'} · {name(verify.employeeId) ?? '成员已离开'} ·{' '}
                {runLabel[verify.status]}
              </>
            )}
          </p>
          {network !== 'online' && <p className="review-warning">同步中断，显示上次记录。</p>}
          {(history || verify?.id !== latest?.id) && (
            <p className="review-warning">这不是最新记录。请在工单中核对当前版本。</p>
          )}
          {!verify ? (
            <p role="status">{target.verifyId ? '这次复验已不可用。' : '暂无本次复验记录。'}</p>
          ) : !checks.length ? (
            <p role="status">本轮暂无检查结果。</p>
          ) : null}
          <div className="review-cases" role="group" aria-label="查看检查结果">
            {checks.map((c) => {
              const Icon =
                c.status === 'passed'
                  ? CheckCircleIcon
                  : c.status === 'failed'
                    ? XCircleIcon
                    : WarningCircleIcon
              return (
                <button
                  key={c.caseId}
                  data-status={c.status}
                  aria-pressed={current === c}
                  onClick={() => choose(c.caseId)}
                >
                  <Icon />
                  <strong>{caseLabel[c.caseId] ?? projectCaseLabel(c.caseId)}</strong>
                  <span>{{ passed: '通过', failed: '未通过', error: '环境异常' }[c.status]}</span>
                </button>
              )
            })}
          </div>
          {current && <p>{current.summary}</p>}
        </div>
        {(before || after) && (
          <div className="review-images">
            {images.map(
              ({ item, label }) =>
                item && (
                  <button
                    key={item.id}
                    onClick={(e) => {
                      trigger.current = e.currentTarget
                      showImage(item.id)
                    }}
                    aria-label={'放大' + label}
                  >
                    <PreviewImage s={s} item={item} label={label} />
                    <span>
                      {label}
                      <ArrowsOutSimpleIcon />
                    </span>
                  </button>
                ),
            )}
          </div>
        )}
      </div>
      {enlarged?.item && (
        <div className="review-full">
          <button aria-label="缩小截图" onClick={back}>
            <PreviewImage key={enlarged.item.id} s={s} item={enlarged.item} label={enlarged.label} />
          </button>
        </div>
      )}
      <div className="review-foot">
        {!zoom && (history || verify?.id !== latest?.id) && task.currentRevisionId ? (
          <button className="link" onClick={openCurrent}>
            查看当前版本
          </button>
        ) : (
          <span>{enlarged?.label ?? (history ? '只读历史记录' : '只读复验记录')}</span>
        )}
        <button className="review-return" onClick={back}>
          <ArrowLeftIcon />
          {zoom ? '返回复验' : '返回电脑'}
        </button>
      </div>
    </div>
  )
}
