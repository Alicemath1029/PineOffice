import { runLabel, type Snapshot } from '../../../packages/shared/index.js'
import type { GeneralPlan, GeneralRound } from '../../../packages/shared/general.js'
import { capabilityLabel, providerLabel } from '../../../packages/shared/staff.js'
import { Avatar, Warning } from './ui.js'

export function Assignments({
  s,
  plan,
  steps,
}: {
  s: Snapshot
  plan: GeneralPlan
  steps?: GeneralRound['steps']
}) {
  const team = [...s.employees, ...(s.alumni ?? [])]
  return (
    <ol className="general-steps" aria-label={steps && plan.planning ? '执行记录' : '本轮分工'}>
      {plan.steps.map((step, index) => {
        const person = team.find((p) => p.id === step.employeeId)
        const progress = steps?.[index]
        return (
          <li key={index}>
            <div className="row">
              {person && <Avatar p={person} size={36} />}
              <div className="grow">
                <strong>
                  {step.role} · {person?.name ?? '历史成员'}
                </strong>
                <small>
                  {person && '档案岗位 ' + person.role + ' · '}
                  {capabilityLabel[step.capability]}
                </small>
              </div>
              <span className="general-state">
                {progress
                  ? runLabel[progress.status]
                  : index === plan.steps.length - 1 && step.dependsOn.length
                    ? '汇总'
                    : !step.dependsOn.length &&
                        plan.steps.filter((item) => !item.dependsOn.length).length > 1
                      ? '并行'
                      : '第 ' + (index + 1) + ' 步'}
              </span>
            </div>
            <p>{step.instruction}</p>
            <small>
              {step.dependsOn.length > 0 &&
                '接收' + step.dependsOn.map((n) => plan.steps[n].role).join('、') + '的结果 · '}
              {providerLabel[step.provider]} · {step.model || '默认模型'}
            </small>
            <small>{step.reason}</small>
            {progress?.result && progress.status !== 'completed' ? (
              <Warning
                text={
                  plan.planning?.kind === 'work' &&
                  progress.status === 'interrupted' &&
                  progress.result.startsWith('{"request":')
                    ? '已提出调整请求，本轮停止。'
                    : progress.result
                }
              />
            ) : (
              plan.planning?.kind !== 'planner' &&
              progress?.result && (
                <details>
                  <summary>步骤结果</summary>
                  <p className="description">{progress.result}</p>
                </details>
              )
            )}
          </li>
        )
      })}
    </ol>
  )
}
