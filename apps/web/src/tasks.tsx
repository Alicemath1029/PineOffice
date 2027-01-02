import { GeneralTask } from './general.js'
import { Speak } from './voice.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRightIcon, ArrowClockwiseIcon, CheckIcon, PauseCircleIcon } from '@phosphor-icons/react'
import { caseLabel, runLabel } from '../../../packages/shared/index.js'
import { client, useAction, useStudio } from './client.js'
import { Avatar, Warning, Badge, Modal, prettyTime, Timeline, forTask, latestChecks, live } from './ui.js'

import { Dispatch, type TaskProps } from './dispatch.js'
import { Running } from './running.js'
import { Delivery } from './delivery.js'
export function TaskDialog(
  props: TaskProps & {
    open: (id: string) => void
    openGoal: (id: string) => void
    monitor: () => void
    handoff?: () => void
    manage: () => void
    integrate?: () => void
    goal?: () => void
    tools?: ReactNode
    initialRevision?: string
    returnLabel?: string
  },
) {
  if (props.t.general) return <GeneralTask {...props} />
  return <DevelopmentTask {...props} />
}

function DevelopmentTask(props: Parameters<typeof TaskDialog>[0]) {
  const { s, t, close } = props
  const [older, setOlder] = useState(props.evidence?.revisionId ?? props.initialRevision ?? '')
  const runs = forTask(s, t),
    running = runs.find((r) => live(r) && r.status !== 'queued') ?? runs.find(live)
  const [dispatch, setDispatch] = useState(t.status === 'draft')
  const { network } = useStudio()
  const [comment, setComment] = useState(''),
    [decision, choose] = useState<'accept' | 'return' | ''>('')
  const { busy, act, error } = useAction()
  const [confirmation, capture] = useState<{ version: number; revision: string } | null>(null)
  const confirm = (kind: 'accept' | 'return') => {
    choose(kind)
    capture({ version: t.version, revision: t.currentRevisionId! })
  }
  const stale = confirmation?.version !== t.version || confirmation?.revision !== t.currentRevisionId
  useEffect(() => {
    if (stale) {
      choose('')
      setComment('')
      capture(null)
    }
  }, [stale])
  const checks = t.currentRevisionId ? latestChecks(s, t.currentRevisionId) : []
  const pass =
    t.requirements.length > 0 &&
    t.requirements.every((name) => checks.some((c) => c.caseId === name && c.status === 'passed'))
  const waiting = !t.goalManaged && t.status === 'in_review'
  const archived = !!props.lobby.account || s.workspace.status === 'archived' || !!props.lobby.readOnly
  const offline = network !== 'online'
  const actions =
    !t.goalManaged && ['draft', 'cancelled', 'changes_requested', 'answered'].includes(t.status)
  const delivery = s.revisions.some((v) => v.taskId === t.id)
  const showDispatch = dispatch && actions && !archived
  const latest = runs[0]
  const reporter = latest && [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === latest.employeeId)
  const report =
    latest?.mode === 'report' &&
    latest.status === 'completed' &&
    latest.revisionId === t.currentRevisionId &&
    checks.length > 0
  const submit = () =>
    act(async () => {
      await client.command('/tasks/' + t.id + '/decision', {
        expectedVersion: confirmation?.version,
        revisionId: confirmation?.revision,
        decision,
        comment: comment.trim() || undefined,
      })
      choose('')
      setComment('')
      if (decision === 'return') setDispatch(true)
    })
  return (
    <Modal
      close={close}
      returnLabel={props.returnLabel}
      tools={props.tools}
      wide={delivery && !showDispatch}
      title={showDispatch ? '派发工单' : '工单详情'}
    >
      <div className={'pad task-body ' + (delivery && !showDispatch ? 'split' : '')}>
        <div className="stack">
          <div className="row task-meta">
            <Badge s={s} task={t} />
            <span className="sub">
              {s.workspace.name} ·{' '}
              {[...s.employees, ...(s.alumni ?? [])].find((p) => p.id === t.employeeId)?.name}
            </span>
            {showDispatch && (
              <button type="button" className="link" onClick={() => setDispatch(false)}>
                工单详情 <ArrowRightIcon />
              </button>
            )}
          </div>
          <h2>{t.title}</h2>
          <div className="repo-tools">
            {props.handoff && (
              <button className="link" onClick={props.handoff}>
                查看工位交接
              </button>
            )}
            {props.goal && (
              <button className="link" onClick={props.goal}>
                查看研发目标
              </button>
            )}
            {props.lobby.account?.role !== 'viewer' && (
              <button className="link" onClick={props.manage}>
                管理工单
              </button>
            )}
            {runs.length > 0 && (
              <button className="link" onClick={props.monitor}>
                工位屏幕
              </button>
            )}
            {!props.lobby.account && t.status === 'accepted' && props.integrate && (
              <button className="link" onClick={props.integrate}>
                {props.lobby.storage === 'layerfs' ? '版本中心' : 'Git 交付'}
              </button>
            )}
          </div>
          {t.goalManaged && (
            <p className="hint">此工单由研发目标安排。请在目标中查看依赖、执行记录与验收进度。</p>
          )}
          {t.details && <p className="description">{t.details}</p>}
          {t.feedback && <div className="hint">退回意见　{t.feedback}</div>}
          {offline && <Warning text="连接中断，等待重新同步后再操作。" />}
          {showDispatch ? (
            <Dispatch
              key={t.version}
              {...props}
              sent={() => {
                setOlder('')
                setDispatch(false)
              }}
            />
          ) : (
            <>
              {running ? (
                archived ? (
                  <p>
                    {props.lobby.account && network === 'online'
                      ? runLabel[running.status]
                      : '运行状态待同步'}
                  </p>
                ) : (
                  <Running key={running.id} s={s} r={running} />
                )
              ) : report && reporter ? (
                <div className={'result report-summary' + (pass ? '' : ' attention')}>
                  <strong className="row">
                    <Avatar p={reporter} size={30} />
                    {reporter.name}的交付说明
                  </strong>
                  <p>{latest.result.split('\n', 1)[0]}</p>
                  {checks.map((c) => (
                    <div className="report-item" key={c.caseId}>
                      <div className="row">
                        <strong>{caseLabel[c.caseId] ?? projectCaseLabel(c.caseId)}</strong>
                        <span className={c.status === 'passed' ? 'success' : 'issue-text'}>
                          {{ passed: '通过', failed: '未通过', error: '环境异常' }[c.status]}
                        </span>
                      </div>
                      <p>{c.summary.replace(/^\d+ × \d+ · /, '')}</p>
                    </div>
                  ))}
                </div>
              ) : (
                latest && (
                  <div className="result">
                    <strong>{latest.mode === 'read' ? '只读分析' : runLabel[latest.status]}</strong>
                    <p>{latest.result}</p>
                    {reporter && latest.result && <Speak seat={reporter.seatKey} text={latest.result} />}
                  </div>
                )
              )}
              {t.status === 'active' && !running && (
                <p className="hint">
                  <PauseCircleIcon /> 交接待处理，恢复派单后继续。
                </p>
              )}
              {actions && !archived && (
                <button
                  className="primary"
                  disabled={offline || s.workspace.status !== 'active'}
                  onClick={() => setDispatch(true)}
                >
                  {t.status === 'draft'
                    ? '派发工单'
                    : t.status === 'changes_requested'
                      ? '重新派发'
                      : '再派一轮'}
                  <ArrowRightIcon />
                </button>
              )}
              {waiting && !archived && (!older || older === t.currentRevisionId) && (
                <div className="stack tight">
                  <h3>
                    验收当前版本{' '}
                    {s.revisions.find((v) => v.id === t.currentRevisionId)?.treeHash.slice(0, 7)}
                  </h3>
                  {!decision || stale ? (
                    <div className="actions">
                      <button className="secondary" disabled={offline} onClick={() => confirm('return')}>
                        <ArrowClockwiseIcon />
                        退回修改
                      </button>
                      <button
                        className="primary"
                        disabled={offline || !pass}
                        onClick={() => confirm('accept')}
                      >
                        <CheckIcon />
                        验收
                      </button>
                    </div>
                  ) : (
                    <>
                      {decision === 'return' ? (
                        <textarea
                          aria-label="退回意见"
                          rows={3}
                          maxLength={800}
                          placeholder="给员工的修改意见"
                          value={comment}
                          onChange={(e) => setComment(e.target.value)}
                        />
                      ) : (
                        <p className="hint">请复核当前版本的变更与证据。验收会保存决定，原仓库保持不变。</p>
                      )}
                      <div className="actions">
                        <button className="secondary" onClick={() => choose('')}>
                          取消
                        </button>
                        <button className="primary" disabled={offline || busy} onClick={submit}>
                          {decision === 'accept' ? '确认验收' : '确认退回'}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
              <Warning text={error} />
              {runs.length > 0 && (
                <details>
                  <summary>运行记录 · {runs.length}</summary>
                  {runs.map((r) => (
                    <div key={r.id} className="run-item">
                      <strong>
                        {prettyTime(r.createdAt)} ·{' '}
                        {[...s.employees, ...(s.alumni ?? [])].find((p) => p.id === r.employeeId)?.name} ·{' '}
                        {runLabel[r.status]}
                      </strong>
                      {r.instruction && <p>{r.instruction}</p>}
                      <p>{r.result || '等待执行结果'}</p>
                    </div>
                  ))}
                </details>
              )}
              <details open={!!running}>
                <summary>近期动态</summary>
                <Timeline s={s} taskId={t.id} />
              </details>
            </>
          )}
        </div>
        {delivery && !showDispatch && (
          <Delivery
            evidence={props.evidence}
            older={older}
            setOlder={(id) => {
              setOlder(id)
              choose('')
            }}
            key={t.currentRevisionId ?? 'base'}
            t={t}
            s={s}
          />
        )}
      </div>
    </Modal>
  )
}
