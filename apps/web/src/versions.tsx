import { ExportRecovery, ImportRecovery } from './export-recovery.js'
import { IntegrationHistory } from './integrations.js'
import { useEffect, useState } from 'react'
import type { Snapshot, Lobby } from '../../../packages/shared/index.js'
import type { VersionState } from '../../../packages/shared/versions.js'
import { client, pathFor, useAction } from './client.js'
import { Modal, Warning, prettyTime } from './ui.js'
import { BranchHistory, VersionReview } from './version-review.js'

const labels = {
  pending: '发布中',
  unknown: '结果待核对',
  conflict: '正式版本已改变',
  published: '已发布',
  closed: '异常发布已关闭',
}
export function Versions({ s, close, lobby }: { s: Snapshot; close: () => void; lobby: Lobby }) {
  const local = !lobby.remote
  const [state, setState] = useState<VersionState>()
  const [name, setName] = useState(''),
    [confirm, ask] = useState(''),
    [tick, reload] = useState(0),
    [error, fail] = useState('')
  const { act, busy, error: problem } = useAction()
  const w = s.workspace.id
  useEffect(() => {
    let current = true
    void client.get<VersionState>('/versions').then(
      (data) => {
        if (current) {
          setState(data)
          fail('')
        }
      },
      (e) => {
        if (current) fail(e.message)
      },
    )
    return () => {
      current = false
    }
  }, [w, tick, s])
  const refresh = () => reload((n) => n + 1)
  const candidates = s.revisions.filter((r) => r.checkpointId)
  const active = s.workspace.status === 'active'
  return (
    <Modal title="版本中心" close={close}>
      <div className="pad stack">
        <p className="sub">
          工作区使用 LayerFS。验收会保留候选版本，发布才会更新项目主分支。原目录保持不变。
        </p>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            void act(async () => {
              await client.command('/versions/create', {
                name: name.trim(),
                expectedVersion: s.workspace.version,
              })
              setName('')
            })
          }}
        >
          <input
            maxLength={80}
            placeholder="新项目名称"
            aria-label="新项目名称"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="primary" disabled={!active || busy || !name.trim()}>
            创建项目
          </button>
        </form>
        <Warning text={error || problem} />
        {local &&
          state?.imports?.map((row) => <ImportRecovery key={row.intentId} row={row} refresh={refresh} />)}
        {local && state?.exports && <ExportRecovery state={state.exports} refresh={refresh} />}
        <IntegrationHistory s={s} />
        {state?.branches && <BranchHistory s={s} rows={state.branches} refresh={refresh} local={local} />}
        <div className="row">
          <h3>交付记录</h3>
          <button className="link" disabled={busy} onClick={refresh}>
            刷新
          </button>
        </div>
        {state?.retained.map((r) => (
          <section className="hint stack" key={r.runId}>
            <strong>工作区待核对 · {r.branch}</strong>
            <p>
              请先核对未知运行，确认执行器已停止，保全未提交文件并正常卸载。完成核对后才能恢复项目写入或解除紧急停止。
            </p>
            {local ? (
              <VersionReview mode="workspace" id={r.runId} refresh={refresh} />
            ) : (
              <p>请在本机版本中心核对。</p>
            )}
          </section>
        ))}
        {!!state?.recovered?.length && (
          <details>
            <summary>工作区核对记录 · {state.recovered.length}</summary>
            {state.recovered.map((r) => (
              <p key={r.runId} className="hint" title={r.observedTree ?? ''}>
                {r.branch} · {r.observedHead?.slice(0, 12) ?? '分支不存在'} · 所有者于{' '}
                {prettyTime(r.decidedAt)} 关闭租约 · {r.reason}
              </p>
            ))}
          </details>
        )}
        {!candidates.length && <p className="hint">从工单派发写入任务后，可以在这里查看交付版本。</p>}
        {candidates.map((r) => {
          const task = s.tasks.find((t) => t.id === r.taskId)
          if (!task) return null
          const root = s.roots.find((p) => p.id === s.runs.find((run) => run.id === r.sourceRunId)?.rootId)
          const release = state?.releases.find((l) => l.revisionId === r.id)
          const accepted = task.status === 'accepted' && task.currentRevisionId === r.id
          const candidate = r.checkpointId!
          const reconcile = release?.state === 'unknown'
          const goalBlocked = !release && state?.blockedTasks?.includes(task.id)
          return (
            <section className="hint stack" key={r.id}>
              <strong>
                {task.title} · {release ? labels[release.state] : accepted ? '已验收' : '未验收'}
              </strong>
              <div className="sub">
                {root?.name} · {prettyTime(r.createdAt)} · {r.fileCount ?? r.files.length} 项变更
              </div>
              <div>
                <span title={r.baseCommit}>基线 {r.baseCommit.slice(0, 12)}</span> →{' '}
                <span title={candidate}>候选 {candidate.slice(0, 12)}</span>
              </div>
              {release?.published && (
                <span title={release.published}>正式版本 {release.published.slice(0, 12)}</span>
              )}
              {release?.state === 'closed' && (
                <p className="sub" title={release.observedMain ?? ''}>
                  所有者于 {prettyTime(release.decidedAt!)} 关闭 · 当时主版本{' '}
                  {release.observedMain?.slice(0, 12)} · {release.reason}
                </p>
              )}
              {accepted && goalBlocked && (
                <p className="sub">请先在研发目标中确认完成，再发布。旧计划的候选须另建工单重新验收。</p>
              )}
              {accepted && (
                <div className="repo-tools">
                  <a className="link" download href={pathFor(w) + '/versions/' + r.id + '/download'}>
                    下载源码包
                  </a>
                  {state &&
                    ((local && reconcile) ||
                      (!release &&
                        !goalBlocked &&
                        active &&
                        root?.available &&
                        !root.sample &&
                        root.accessMode === 'write')) &&
                    (confirm !== r.id ? (
                      <button className="link" disabled={busy} onClick={() => ask(r.id)}>
                        {reconcile ? '核对正式版本' : '发布到主分支'}
                      </button>
                    ) : (
                      <div className="stack">
                        <p>
                          {reconcile
                            ? '将比较主分支和候选版本的全部文件，内容一致才标记为已发布。'
                            : '确认更新该项目的主分支？基线有变化时将停止发布。'}
                          {task.requirements.some((n) => n === 'test' || n === 'build') &&
                            ' npm 检查来自候选项目，请复核脚本和测试范围。'}
                          {task.requirements.length === 1 && ' 本次只核对了文件完整性，业务功能未经测试。'}
                        </p>
                        <div className="repo-tools">
                          <button
                            className="primary"
                            disabled={busy}
                            onClick={() =>
                              void act(async () => {
                                try {
                                  if (reconcile)
                                    await client.post('/versions/' + r.id + '/reconcile', {}, 300000)
                                  else
                                    await client.post(
                                      '/versions/publish',
                                      {
                                        commandId: crypto.randomUUID(),
                                        expectedVersion: task.version,
                                        revisionId: r.id,
                                        candidate,
                                        expectedMain: r.baseCommit,
                                        confirmed: true,
                                      },
                                      600000,
                                    )
                                } finally {
                                  ask('')
                                  refresh()
                                  await client.refresh()
                                }
                              })
                            }
                          >
                            {reconcile ? '确认核对' : '确认发布'}
                          </button>
                          <button className="link" disabled={busy} onClick={() => ask('')}>
                            取消
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              )}
              {accepted &&
                reconcile &&
                (local ? (
                  <VersionReview mode="release" id={r.id} refresh={refresh} />
                ) : (
                  <p>请在本机版本中心核对。</p>
                ))}
            </section>
          )
        })}
      </div>
    </Modal>
  )
}
