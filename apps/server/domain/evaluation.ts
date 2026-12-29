import type { IsolationPolicy } from '../../../packages/shared/isolation.js'
import type { Result } from './evidence.js'
import { ensure } from '../store/index.js'

export type EvaluationContext = {
  cwd: string
  output: string
  isolation: IsolationPolicy
  mobileFirst?: boolean
  signal?: AbortSignal
  progress?: (name: string, status?: Result['status']) => void
}

// The trusted host selects a runner and freezes its requirements before launch.
// An executor reports outcomes. It cannot remove, add or duplicate checks.
export interface Evaluator<Policy> {
  requirements(policy: Policy): readonly string[]
  run(context: EvaluationContext, policy: Policy): Promise<Result[]>
}
export async function evaluate<P>(
  executor: Evaluator<P>,
  context: EvaluationContext,
  policy: P,
  expected?: readonly string[],
) {
  const required = [...executor.requirements(policy)]
  const names = new Set(required)
  ensure(
    required.length > 0 &&
      names.size === required.length &&
      (!expected ||
        (expected.length === required.length && expected.every((key, i) => key === required[i]))),
    '验收清单与已授权方案不符。',
  )
  context.signal?.throwIfAborted()
  const results = await executor.run(context, policy)
  context.signal?.throwIfAborted()
  for (const item of results)
    ensure(
      names.delete(item.name) &&
        ['passed', 'failed', 'error'].includes(item.status) &&
        (item.cause === undefined ||
          (item.status === 'error' && ['environment', 'unavailable', 'timeout'].includes(item.cause))),
      '验收结果重复、越权或无效。',
    )
  ensure(names.size === 0, '验收结果缺项，禁止通过。')
  return results
}
