import { projectCaseLabel } from '../../../packages/shared/project.js'
import { useState } from 'react'
import {
  CheckCircleIcon,
  XCircleIcon,
  DownloadSimpleIcon,
  FileTextIcon,
  GitBranchIcon,
  MagnifyingGlassPlusIcon,
  DesktopIcon,
  DeviceMobileIcon,
} from '@phosphor-icons/react'
import { type Snapshot, type Task, type Evidence, caseLabel } from '../../../packages/shared/index.js'
import { fileUrl } from './client.js'
import { Warning, prettyTime, latestChecks } from './ui.js'
import type { SceneDefect } from './scene/bugs.js'

function Proof({ s, item, label }: { s: Snapshot; item: Evidence; label: string }) {
  const [error, setError] = useState(false),
    [zoom, set] = useState(false)
  const url = fileUrl(s.workspace.id, item.id)
  return (
    <div className="proof">
      <strong>{label}</strong>
      {error ? (
        <Warning text="截图无法读取，请核对文件。" />
      ) : (
        <button
          className={zoom ? 'zoom' : ''}
          aria-label={zoom ? '缩小截图' : '放大' + label}
          aria-pressed={zoom}
          onClick={() => set(!zoom)}
        >
          <img src={url} alt={label} onError={() => setError(true)} />
          <MagnifyingGlassPlusIcon />
        </button>
      )}
    </div>
  )
}
function Patch({ item, s }: { s: Snapshot; item: Evidence }) {
  const [text, set] = useState('')
  const url = fileUrl(s.workspace.id, item.id)
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !text)
          void fetch(url, { cache: 'no-store' })
            .then(async (r) => {
              if (!r.ok) throw new Error()
              const result = await r.text()
              set(result.slice(0, 96000) + (result.length > 96000 ? '\n… 请下载查看完整变更。' : ''))
            })
            .catch(() => set('文件不可用，请检查文件。'))
      }}
    >
      <summary>{item.kind === 'changes' ? '查看文件变更' : '查看补丁内容'}</summary>
      <pre className="diff">{text || '正在读取…'}</pre>
    </details>
  )
}
export function Delivery({
  t,
  s,
  older,
  setOlder,
  evidence,
}: {
  t: Task
  s: Snapshot
  evidence?: SceneDefect
  older: string
  setOlder: (id: string) => void
}) {
  const revisions = s.revisions.filter((v) => v.taskId === t.id)
  const v = revisions.find((x) => x.id === (older || t.currentRevisionId)) ?? revisions[0]
  const baseline = revisions.find(
    (x) => !x.sourceRunId && x.baseCommit === v?.baseCommit && x.createdAt <= v.createdAt,
  )
  const checks =
    evidence && evidence.revisionId === older
      ? s.checks.filter((c) => c.revisionId === older && c.runId === evidence.runId)
      : v
        ? latestChecks(s, v.id)
        : []
  const [selected, select] = useState(evidence?.caseId ?? 'mobile')
  const current = checks.find((c) => c.caseId === selected) ?? checks[0]
  if (!v) return null
  const run = s.runs.find((r) => r.id === v.sourceRunId)
  const proof = s.artifacts.filter((a) => a.revisionId === v.id)
  const patch = proof.find((a) => a.kind === 'patch' || a.kind === 'changes'),
    report = proof.find((a) => a.kind === 'report')
  const shot = 'screenshot.' + current?.caseId
  const before =
    !!baseline &&
    v !== baseline &&
    s.artifacts.find(
      (a) =>
        a.kind === shot &&
        a.revisionId === baseline.id &&
        a.runId === latestChecks(s, baseline.id)[0]?.runId,
    )
  const after = proof.find((a) => a.kind === shot && a.runId === current?.runId)
  return (
    <section className="stack evidence">
      <div className="row">
        <h3 className="grow">交付证据</h3>
        <select
          aria-label="交付版本"
          className="version"
          value={v.id}
          onChange={(e) => setOlder(e.target.value)}
        >
          {revisions.map((x) => (
            <option key={x.id} value={x.id}>
              {x.sourceRunId ? '版本 ' + x.treeHash.slice(0, 7) : '原始基线'}
              {x.id === t.currentRevisionId ? ' · 当前' : ''}
            </option>
          ))}
        </select>
      </div>
      {older && older !== t.currentRevisionId && (
        <p className="hint">正在查看历史证据。返回当前版本后才能决定是否接收。</p>
      )}
      {run && (
        <div className="sub">
          {run.mode === 'sample'
            ? '本地演练'
            : (run.provider === 'claude'
                ? 'Claude Code'
                : run.provider === 'gemini'
                  ? 'Gemini CLI'
                  : 'Codex') + ' 修改'}{' '}
          · 基线 {v.baseCommit.slice(0, 9)} · {prettyTime(v.createdAt)}
        </div>
      )}
      {checks.length > 0 && (
        <div className="stack tight">
          <div className="check-tabs">
            {checks.map((c) => (
              <button
                key={c.caseId}
                className={'case ' + c.status}
                onClick={() => select(c.caseId)}
                aria-pressed={current.caseId === c.caseId}
              >
                {c.caseId.endsWith('desktop') ? (
                  <DesktopIcon />
                ) : c.caseId.endsWith('mobile') ? (
                  <DeviceMobileIcon />
                ) : (
                  <GitBranchIcon />
                )}
                {caseLabel[c.caseId] ?? projectCaseLabel(c.caseId)}
                {c.status === 'passed' ? <CheckCircleIcon weight="fill" /> : <XCircleIcon weight="fill" />}
              </button>
            ))}
          </div>
          <p className={current.status === 'passed' ? 'sub' : 'issue-text'}>
            {current.status === 'passed' ? '通过' : current.status === 'failed' ? '未通过' : '环境异常'} ·{' '}
            {current.summary}
          </p>
        </div>
      )}
      {(before || after) && (
        <div className={'compare ' + current.caseId.split('.').at(-1)}>
          {before && <Proof key={before.id} item={before} label="修改前" s={s} />}
          {after && (
            <Proof key={after.id} item={after} label={baseline === v ? '基线' : '本次结果'} s={s} />
          )}
        </div>
      )}
      {v.files.length > 0 && (
        <details>
          <summary>变更文件 · {v.files.length}</summary>
          <pre>{v.files.join('\n')}</pre>
        </details>
      )}
      {patch && <Patch key={patch.id} item={patch} s={s} />}
      {(report || patch) && (
        <div className="downloads">
          {patch && (
            <a className="link" href={fileUrl(s.workspace.id, patch.id)} download>
              <DownloadSimpleIcon />
              {patch.kind === 'changes' ? '下载变更记录' : '下载补丁'}
            </a>
          )}
          {report && (
            <a className="link" href={fileUrl(s.workspace.id, report.id)} download>
              <FileTextIcon />
              下载验证报告
            </a>
          )}
        </div>
      )}
    </section>
  )
}
