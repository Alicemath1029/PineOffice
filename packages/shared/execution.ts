import { z } from 'zod'
import { command, identifier } from './index.js'
import type { StaffSettings } from './staff.js'
const limit = z.int().nonnegative().max(1_000_000_000)
const rate = z.number().nonnegative().max(1_000_000)
export const budgetSchema = z.strictObject({
  version: limit,
  calls: limit,
  tokens: limit,
  dollars: rate,
  perRunTokens: limit,
  retries: z.int().min(0).max(5),
  inputRate: rate,
  outputRate: rate,
  cachedRate: rate,
})
export const budgetChange = z.strictObject({ commandId: z.uuid(), budget: budgetSchema })
export type Budget = z.infer<typeof budgetSchema>
export const defaultBudget = (): Budget => ({
  version: 0,
  calls: 0,
  tokens: 0,
  dollars: 0,
  perRunTokens: 0,
  retries: 0,
  inputRate: 0,
  outputRate: 0,
  cachedRate: 0,
})
export type Usage = { input: number; output: number; cached: number; costUsd?: number }
export const reconcileUsage = z
  .strictObject({
    ...command,
    runId: identifier,
    confirmed: z.literal(true),
    input: z.int().nonnegative(),
    output: z.int().nonnegative(),
    cached: z.int().nonnegative(),
    costUsd: z.number().nonnegative(),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .regex(/^[^\x00-\x1f\x7f]+$/),
  })
  .refine(({ input, output, cached }) => cached <= input && Number.isSafeInteger(input + output))
export type UsageDecision = z.infer<typeof reconcileUsage>
export type UsageReceipt = Omit<UsageDecision, 'confirmed' | 'commandId'> & {
  actor: 'local-owner'
  decidedAt: number
}
export type Meter = Usage & {
  runId: string
  taskId: string
  employeeId: string
  provider: StaffSettings['provider']
  model: string
  beganAt: number | null
  reported: number
  costUsd?: number
  estimate: number
  status: string
  reconciliation?: UsageReceipt
}
export type UsageReport = {
  budget: Budget
  rows: Meter[]
  totals: {
    calls: number
    tokens: number
    dollars: number
    unknownUsage: number
    unknownCosts: number
    pending: number
  }
}
export type Experience = {
  id: string
  employeeId: string
  taskId: string
  summary: string
  createdAt: number
  score?: number
}
export const forget = z.strictObject({ commandId: z.uuid() })
