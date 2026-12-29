import type { PlanningOrigin } from './planning.js'
import { z } from 'zod'
import { command, identifier, type RunStatus } from './index.js'
import type { Capability, StaffSettings } from './staff.js'

export const formatLabel = {
  answer: '简短答复',
  document: '文稿',
  report: '分析报告',
  plan: '行动方案',
} as const
const field = (size: number) =>
  z
    .string()
    .trim()
    .max(size)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/)
const requirements = z
  .array(field(200).min(1))
  .min(1)
  .max(8)
  .refine((items) => new Set(items).size === items.length)
export const generalInput = z.strictObject({
  title: field(80).min(1),
  details: field(8000),
  requirements,
  format: z.enum(['answer', 'document', 'report', 'plan']),
  size: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
})
export type GeneralInput = z.infer<typeof generalInput>
export type GeneralStep = {
  employeeId: string
  role: string
  capability: Capability
  reason: string
  instruction: string
  dependsOn: number[]
  provider: StaffSettings['provider']
  model: string
}
export type GeneralPlan = {
  planning?: PlanningOrigin
  input: GeneralInput
  steps: GeneralStep[]
  digest: string
  available: boolean
}
const retry = { taskId: identifier.optional(), expectedVersion: z.int().nonnegative().optional() }
const paired = (x: { taskId?: string; expectedVersion?: number }) =>
  (x.taskId === undefined) === (x.expectedVersion === undefined)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const previewGeneral = generalInput.extend(retry).refine(paired)
export const startGeneral = z
  .strictObject({ ...command, ...retry, input: generalInput, digest: hash, confirm: z.literal(true) })
  .refine(paired)
export const decideGeneral = z.strictObject({
  ...command,
  expectedVersion: z.int().nonnegative(),
  digest: hash,
  decision: z.enum(['accept', 'return']),
  confirmed: z.array(z.int().min(0).max(7)).max(8),
  reason: field(500),
})
export type GeneralDelivery = {
  digest: string
  text: string
  decision: 'pending' | 'accepted' | 'returned'
  reason: string
}
export type GeneralRound = {
  round: number
  plan: GeneralPlan
  steps: { runId: string; status: RunStatus; result: string }[]
  feedback: string
  delivery?: GeneralDelivery
}
export type GeneralDetail = { rounds: GeneralRound[] }
export type GeneralGrowth = { employeeId: string; capability: Capability; count: number }[]
export type GeneralSummary = {
  planning?: PlanningOrigin['kind']
  round: number
  format: GeneralInput['format']
  size: GeneralInput['size']
}
