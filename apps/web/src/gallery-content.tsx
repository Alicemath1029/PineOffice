import { useEffect, useState } from 'react'
import {
  ArrowsOutSimpleIcon,
  CheckCircleIcon,
  DesktopIcon,
  DeviceMobileIcon,
  WarningCircleIcon,
  XCircleIcon,
} from '@phosphor-icons/react'
import type { Check, Snapshot } from '../../../packages/shared/index.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'
import type { ShowcaseItem } from '../../../packages/shared/showcase.js'
import { fileUrl, pathFor } from './client.js'
import { useCompact } from './task-list.js'
import { comparison } from './scene/review.js'

export const galleryDate = (time: number) =>
  new Date(time).toLocaleString('zh-CN', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

export function downloadFor(workspace: string, item: ShowcaseItem) {
  if (item.generalDigest)
    return (
      pathFor(workspace) +
      '/general/' +
      encodeURIComponent(item.taskId) +
      '/' +
      encodeURIComponent(item.generalDigest) +
      '/download'
    )
  if (item.artifactId && (item.kind === 'report' || item.kind === 'code'))
    return fileUrl(workspace, item.artifactId)
}

// Read only the sealed attachment. Never inject returned HTML, run code or load
// a project-provided URL. Downloads use the same access-controlled endpoint.
function TextFile({ url, code }: { url: string; code: boolean }) {
  const [text, setText] = useState<string>()
  const [error, failed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const read = async () => {
      try {
        const response = await fetch(url, {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        })
        if (!response.ok || !response.headers.get('Content-Type')?.startsWith('text/plain'))
          throw new Error()
        const data = await response.text()
        if (!controller.signal.aborted)
          setText(data.length > 96000 ? data.slice(0, 96000) + '\n… 请下载查看完整内容。' : data)
      } catch {
        if (!controller.signal.aborted) failed(true)
      }
    }
    void read()
    return () => controller.abort()
  }, [url, attempt])
  if (error)
    return (
      <div className="gallery-empty" role="alert">
        无法读取这份产物，请核对文件。
        <button
          onClick={() => {
            failed(false)
            retry(attempt + 1)
          }}
        >
          重试
        </button>
      </div>
    )
  if (text === undefined)
    return (
      <div className="gallery-empty" role="status">
        正在读取…
      </div>
    )
  return <pre className={code ? 'gallery-code' : 'gallery-copy'}>{text}</pre>
}

function Checks({ checks }: { checks: Check[] }) {
  if (!checks.length) return <div className="gallery-empty">本轮暂无检查记录。</div>
  const passed = checks.filter((c) => c.status === 'passed').length
  return (
    <div className="gallery-checks">
      <h3>
        {passed} / {checks.length} 项检查通过
      </h3>
      {checks.map((c) => {
        const Icon =
          c.status === 'passed' ? CheckCircleIcon : c.status === 'failed' ? XCircleIcon : WarningCircleIcon
        return (
          <div className="gallery-check" key={c.caseId} data-status={c.status}>
            <Icon weight="duotone" />
            <strong>{projectCaseLabel(c.caseId)}</strong>
            <span>{{ passed: '通过', failed: '未通过', error: '环境异常' }[c.status]}</span>
            {c.summary && <small>{c.summary}</small>}
          </div>
        )
      })}
    </div>
  )
}

function PreviewImage({
  url,
  label,
  check,
  enlarge,
}: {
  url: string
  label: string
  check: Check
  enlarge: () => void
}) {
  const [error, fail] = useState(false)
  return error ? (
    <div role="alert" className="gallery-empty">
      截图不可用，请核对交付记录。
    </div>
  ) : (
    <button className="gallery-image" onClick={enlarge} aria-label={'放大截图 · ' + label}>
      <span className="gallery-picture">
        <img alt={label} src={url} onError={() => fail(true)} />
      </span>
      <span className="gallery-caption" data-status={check.status}>
        {projectCaseLabel(check.caseId)} ·{' '}
        {{ passed: '通过', failed: '未通过', error: '环境异常' }[check.status]}
        <span className="gallery-enlarge">
          <ArrowsOutSimpleIcon /> 放大
        </span>
      </span>
    </button>
  )
}

function checksFor(s: Snapshot, item: ShowcaseItem) {
  return s.checks.filter((c) => c.runId === item.runId && c.revisionId === item.revisionId)
}

function screenshots(s: Snapshot, item: ShowcaseItem) {
  const v = s.revisions.find((r) => r.id === item.revisionId && r.taskId === item.taskId)
  if (!v) return []
  // Resolve the exact verification run even after a retry of this revision.
  return checksFor(s, item).flatMap((check) => {
    const image = comparison(s, v, check).after
    return image ? [{ check, image }] : []
  })
}

type Shot = { url: string; label: string }

function Screenshots({
  s,
  items,
  enlarge,
}: {
  s: Snapshot
  items: ShowcaseItem[]
  enlarge: (shot: Shot) => void
}) {
  const [view, choose] = useState<string>()
  const compact = useCompact()
  const shots = items.map((i) => screenshots(s, i))
  const available = [...new Set(shots.flatMap((list) => list.map((row) => row.check.caseId)))]
  const common = available.filter((id) =>
    shots.every((list) => list.some((row) => row.check.caseId === id)),
  )
  const preferred = common.length ? common : available
  const current =
    view && available.includes(view)
      ? view
      : (preferred.find((id) => id.endsWith(compact ? 'mobile' : 'desktop')) ?? preferred[0])
  if (!current) return <div className="gallery-empty">该次验证没有可查看的截图。</div>
  return (
    <>
      <div className="gallery-views" role="group" aria-label="截图视口">
        {available.map((id) => {
          const Icon = id.endsWith('mobile') ? DeviceMobileIcon : DesktopIcon
          return (
            <button key={id} aria-pressed={id === current} onClick={() => choose(id)}>
              <Icon />
              {projectCaseLabel(id)
                .replace('真实浏览器 · ', '')
                .replace(/( · )?\s*\d+ × \d+$/, '')}
            </button>
          )
        })}
      </div>
      <div className="gallery-panes" data-pair={items.length === 2} data-phone={current.endsWith('mobile')}>
        {items.map((item, index) => {
          const match = shots[index].find((row) => row.check.caseId === current)
          const label = item.version + ' · ' + projectCaseLabel(current)
          return (
            <div key={item.id} className="gallery-pane">
              {items.length > 1 && <Caption item={item} />}
              {match ? (
                <PreviewImage
                  key={match.image.id}
                  url={fileUrl(s.workspace.id, match.image.id)}
                  label={label}
                  check={match.check}
                  enlarge={() => enlarge({ url: fileUrl(s.workspace.id, match.image.id), label })}
                />
              ) : (
                <div className="gallery-empty">这个版本没有相同检查项的截图。</div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

function Caption({ item }: { item: ShowcaseItem }) {
  return (
    <div className="gallery-caption">
      <strong>{item.version}</strong>
      <span>{galleryDate(item.createdAt)}</span>
    </div>
  )
}

function Document({ s, item }: { s: Snapshot; item: ShowcaseItem }) {
  if (item.kind === 'checks') return <Checks checks={checksFor(s, item)} />
  const href = downloadFor(s.workspace.id, item)
  if (href)
    return (
      <>
        {item.kind === 'code' && <Files s={s} item={item} />}
        <TextFile key={href} url={href} code={item.kind === 'code'} />
      </>
    )
  if (item.kind === 'answer') {
    const answer = s.runs.find((r) => r.id === item.runId && r.taskId === item.taskId && r.mode === 'read')
    if (answer?.result) return <pre className="gallery-copy">{answer.result}</pre>
  }
  return (
    <div role="status" className="gallery-empty">
      这份产物暂时无法读取。
    </div>
  )
}

function Files({ s, item }: { s: Snapshot; item: ShowcaseItem }) {
  const revision = s.revisions.find(
    (r) => r.id === item.revisionId && r.taskId === item.taskId && r.sourceRunId === item.runId,
  )
  if (!revision?.files.length) return null
  return (
    <details className="gallery-files">
      <summary>变更文件 · {revision.files.length}</summary>
      <pre>{revision.files.join('\n')}</pre>
    </details>
  )
}

export function GalleryContent({
  s,
  item,
  other,
  enlarge,
}: {
  s: Snapshot
  item: ShowcaseItem
  other?: ShowcaseItem
  enlarge: (shot: Shot) => void
}) {
  const items = other ? [other, item] : [item]
  if (item.kind === 'preview') return <Screenshots s={s} items={items} enlarge={enlarge} />
  return (
    <div className="gallery-panes" data-pair={!!other}>
      {items.map((v) => (
        <div key={v.id} className="gallery-pane">
          {other && <Caption item={v} />}
          <Document s={s} item={v} />
        </div>
      ))}
    </div>
  )
}
