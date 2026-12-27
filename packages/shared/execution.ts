import { z } from 'zod'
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
