import type { GoalStep } from '../../../packages/shared/goals.js'
import { webCases } from '../../../packages/shared/project.js'
import type { WebPolicy } from '../../../packages/shared/web-checks.js'
import type { Check } from '../../../packages/shared/index.js'
import { ensure } from '../store/index.js'
import { permittedEngineeringPath } from '../checkout/engineering-snapshot.js'

type Failed = Pick<Check, 'caseId' | 'summary'> & { metricsJson: string }

// Use only the operator's declared control, not DOM text, input values,
// console output, request headers, cookies or URLs.
export function controlHint(policy: WebPolicy, stage: number) {
  const step = policy.steps[stage - 1]
  if (!step || step.action === 'reload') return ''
  const name =
    /^[\p{L}\p{N} _-]{1,36}$/u.test(step.name) &&
    !/password|token|secret|credentials?|api[_-]?key|cookie|bearer|密码|密钥|令牌|私钥|[a-z0-9_-]{24}/i.test(
      step.name,
    )
      ? '「' + step.name + '」'
      : ''
  return '第 ' + stage + ' 步 ' + step.action + ' ' + step.role + name
}

// Only called on failed checks returned by Vault. Diagnostics and page text
// are never parsed as commands or used to determine write permissions.
export function webRepair(policy: WebPolicy, failures: Failed[], changed: string[]) {
  const web = failures.filter((f) => webCases.includes(f.caseId))
  if (!web.length) return
  const results = web.map((check) => ({
    check,
    metrics: JSON.parse(check.metricsJson),
  }))
  if (results.some(({ metrics }) => metrics?.failure === 'prerequisite')) {
    ensure(
      web.length === webCases.length &&
        failures.length > web.length &&
        results.every(({ metrics }) => metrics?.failure === 'prerequisite'),
      '浏览器检查与前置结果不符，请核对验收记录。',
    )
    return
  }
  const reasons = new Set<string>()
  const controls = new Set<string>()
  const fingerprints = results.map(({ check, metrics }) => {
    const { failure, stage, httpStatus, path } = metrics ?? {}
    ensure(
      ['ui', 'api', 'test'].includes(failure) && Number.isSafeInteger(stage) && stage >= 0,
      '浏览器失败缺少可核对的分类和步骤，请人工复核。',
    )
    if (failure === 'test')
      ensure(
        policy.probe && path === policy.probe.path && changed.includes(path),
        '定位用例不在本轮新增测试范围，不能自动修改。',
      )
    else controls.add(controlHint(policy, stage))
    reasons.add(failure)
    return JSON.stringify([check.caseId, failure, stage, httpStatus, path])
  })
  const test = reasons.has('test')
  ensure(
    failures.length === web.length && (!test || reasons.size === 1),
    '检查结果涉及多种返工范围，请核对后分别处理。',
  )
  return {
    fingerprints,
    scope: test ? ('tests' as const) : ('source' as const),
    paths: test ? [policy.probe!.path] : undefined,
    subject: test
      ? '定位用例'
      : reasons.size > 1
        ? '接口与界面'
        : reasons.has('api')
          ? '接口响应'
          : '界面交互',
    kind: reasons.size > 1 ? 'mixed' : reasons.values().next().value,
    controls: [...controls].filter(Boolean).join('、'),
  }
}

export function repairAdvice(
  nodes: GoalStep[],
  step: GoalStep,
  repair: NonNullable<ReturnType<typeof webRepair>>,
) {
  const { scope, kind, paths } = repair
  const eligible = (n: GoalStep) =>
    n.mode === 'write' &&
    (!n.writeScope || n.writeScope === scope) &&
    (!n.writePaths ||
      n.writePaths.some((p) => permittedEngineeringPath(p, scope) && (!paths || paths.includes(p))))
  if (eligible(step)) return
  const writers = nodes.filter(eligible)
  const hint =
    kind === 'api'
      ? /接口|后端|服务端|\bapi\b|\bserver\b/i
      : kind === 'ui'
        ? /界面|前端|\bui\b|\bweb\b/i
        : undefined
  const matches = hint && writers.filter((n) => hint.test(n.key + ' ' + n.title))
  const owners = (matches?.length ? matches : writers).map((n) => n.key).join('、')
  const target = scope === 'tests' ? '测试' : '源码'
  return (
    '浏览器检查需要修改' +
    target +
    '，超出当前步骤权限。请核对' +
    (owners ? '并选择' + target + '步骤 ' + owners + ' 返工。' : '计划并重新授权。')
  )
}
