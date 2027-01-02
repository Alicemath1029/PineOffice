import { DesktopIcon, DeviceMobileIcon } from '@phosphor-icons/react'
import { caseLabel, type Revision, type Snapshot } from '../../../packages/shared/index.js'
import type { GoalGeneration, GoalNode } from '../../../packages/shared/goals.js'
import { projectCaseLabel, viewports, webCases } from '../../../packages/shared/project.js'
import { Proof } from './delivery.js'

// Follow only this step's rework inputs, never another integration branch,
// an old generation or a newer revision that now belongs to the task.
function attempts(s: Snapshot, node: GoalNode) {
  const revisions = s.revisions.filter((v) => v.taskId === node.taskId && v.sourceRunId)
  const prior: Revision[] = []
  let run = s.runs.find((r) => r.id === node.runId && r.taskId === node.taskId && r.mode === 'write')
  const current = revisions.find(
    (v) =>
      run?.status === 'completed' &&
      v.sourceRunId === run.id &&
      (!node.revisionId || v.id === node.revisionId) &&
      (!node.outputDigest || node.outputDigest === v.treeHash),
  )
  for (let n = 1; n < node.attempts && run?.inputRevisionIds?.length === 1; n++) {
    const id = run.inputRevisionIds[0]
    const input = revisions.find((v) => v.id === id)
    if (!input || input === current || prior.includes(input)) break
    prior.unshift(input)
    run = s.runs.find((r) => r.id === input.sourceRunId && r.taskId === node.taskId)
  }
  return { current, prior }
}

function suite(s: Snapshot, v: Revision) {
  const run = s.runs
    .filter(
      (r) =>
        r.taskId === v.taskId && r.revisionId === v.id && r.kind === 'verification' && r.mode === 'verify',
    )
    .sort((a, b) => b.attempt - a.attempt)[0]
  if (run?.status !== 'completed') return []
  return s.checks.filter((c) => c.revisionId === v.id && c.runId === run.id)
}

export function GoalReport({ s, g }: { s: Snapshot; g: GoalGeneration }) {
  const delivery = g.nodes.find((n) => n.delivery && n.mode === 'write')
  if (!delivery?.runId || !g.engineering?.web) return null
  const { current, prior } = attempts(s, delivery)
  const checks = current ? suite(s, current) : []
  const reviews = g.nodes.filter((n) => n.review && n.dependsOn.includes(delivery.key))
  const passed = reviews.filter((n) => n.status === 'passed').length
  const retries = Math.max(0, delivery.attempts - 1)
  return (
    <section className="goal-step stack tight goal-report" aria-label="浏览器验收报告">
      <div className="goal-heading">
        <h3 className="grow">浏览器验收报告</h3>
        <span className="sub">
          {current ? '候选 ' + current.treeHash.slice(0, 12) : '尚无本次候选记录'}
        </span>
      </div>
      <div className="goal-devices">
        {viewports.map(({ name: device }, i) => {
          const name = webCases[i]
          const Icon = device === 'mobile' ? DeviceMobileIcon : DesktopIcon
          const label = device === 'mobile' ? '手机截图' : '桌面截图'
          const check = checks.find((c) => c.caseId === name)
          const shot =
            check &&
            s.artifacts.find(
              (a) =>
                a.kind === 'screenshot.' + name && a.revisionId === current?.id && a.runId === check.runId,
            )
          const missing = check?.status === 'passed' && !shot
          const status = !check
            ? '暂无结果'
            : missing
              ? '待核对'
              : { passed: '通过', failed: '未通过', error: '环境异常' }[check.status]
          return (
            <div key={name}>
              <div className="goal-heading">
                <Icon size={18} />
                <strong className="grow">{caseLabel[device]}</strong>
                <span
                  className={
                    'goal-status ' +
                    (!check ? '' : check.status === 'passed' && shot ? 'passed' : 'blocked')
                  }
                >
                  {status}
                </span>
              </div>
              {check && (
                <p className={check.status === 'passed' && !missing ? 'sub' : 'goal-reason'}>
                  {missing ? '缺少匹配本轮验证的截图。' : check.summary.replace(/^(手机端|桌面端) · /, '')}
                </p>
              )}
              {shot && (
                <details className="sub" key={shot.id}>
                  <summary>查看{label}</summary>
                  <Proof s={s} item={shot} label={label} />
                </details>
              )}
            </div>
          )
        })}
      </div>
      <p className="sub goal-totals">
        <span>交付步骤自动返工 {retries} 次</span>
        <span>
          独立审查通过 {passed} / {reviews.length}
        </span>
        <span>
          本版已报 {g.usage.tokens.toLocaleString('zh-CN')} Token
          {g.usage.unknown > 0 && '（部分用量待核对）'}
        </span>
      </p>
      {retries > 0 && (
        <details className="sub">
          <summary>查看返工前的检查结果</summary>
          {prior.length !== retries && <p>部分来源记录暂不可用。</p>}
          {prior.map((v) => {
            const failures = suite(s, v).filter((c) => c.status !== 'passed')
            return (
              <div key={v.id} className="goal-prior">
                <strong>候选 {v.treeHash.slice(0, 12)}</strong>
                {!failures.length && <p>暂无失败记录。</p>}
                {failures.map((c) => (
                  <p key={c.caseId} className="goal-reason">
                    {projectCaseLabel(c.caseId)} · {c.summary}
                  </p>
                ))}
              </div>
            )
          })}
        </details>
      )}
    </section>
  )
}
