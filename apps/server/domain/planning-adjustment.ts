import { z } from 'zod'
import { proposedStep } from '../../../packages/shared/planning.js'
import { capabilities } from '../../../packages/shared/staff.js'
import { ensure } from '../store/index.js'
import { outputDigest, type RoundRecord } from './general-record.js'

const adjustment = z.strictObject({
  request: z.enum(['clarify', 'replan']),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\x00-\x1f\x7f]*$/),
  steps: z.array(proposedStep).min(1).max(3).optional(),
})
export const adjustmentHint = [
  '只做本轮已授权的文字工作。不得自行改变人员、预算、工具或目标。遇到阻断才请求调整，reason 至多 200 字。',
  '缺少必要信息时只输出 {"request":"clarify","reason":"需要补充什么"}。',
  '需核查或改变分工时只输出 {"request":"replan","reason":"调整原因"}。可以附加 steps 数组建议替换整轮文字分工。',
  'capability 仅可选 ' + capabilities.join('、') + '。',
  '每项仅含 role、instruction、capability 和 dependsOn（零起始的前序索引），共 1 到 3 项。最后一项接收所有前序结果。其余情况直接输出文字成果。',
].join('\n')

// Only a dedicated control reply can pause a planned round. It has no
// authority to launch work, and no partially completed material is reused.
export function parseAdjustment(text: string) {
  const raw = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
  if (!raw.startsWith('{')) return
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    ensure(!/"request"\s*:\s*"(?:clarify|replan)"/.test(raw), '调整请求格式无效。')
    return
  }
  if (value?.request !== 'clarify' && value?.request !== 'replan') return
  const parsed = adjustment.safeParse(value)
  ensure(parsed.success, '调整请求格式无效，不能执行。')
  return parsed.data
}

export function pendingAdjustment(r: RoundRecord) {
  const index = r.steps.findIndex((step) => step.status === 'interrupted' && step.outputDigest)
  if (index < 0) return
  const step = r.steps[index]
  ensure(step.outputDigest === outputDigest(r, index), '调整请求发生变化。')
  const change = parseAdjustment(step.result)
  ensure(change, '调整请求缺失。')
  return change
}
