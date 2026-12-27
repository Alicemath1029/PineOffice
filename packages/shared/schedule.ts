import { z } from 'zod'
import { command, identifier, newTask } from './index.js'
export const scheduleSchema = z
  .strictObject({
    title: newTask.shape.title,
    details: newTask.shape.details,
    employeeId: identifier,
    rootId: identifier,
    mode: z.enum(['read', 'write', 'sample']),
    policyVersion: z.int().nonnegative().optional(),
    profileVersion: z.int().nonnegative(),
    projectVersion: z.int().positive().optional(),
    expectedBase: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    at: z.int().positive().max(8_640_000_000_000_000),
    every: z.int().min(0).max(525600),
    limit: z.int().min(1).max(366),
  })
  .refine(
    (x) => x.every >= 5 || (x.every === 0 && x.limit === 1),
    '周期至少 5 分钟，单次计划仅可执行一次。',
  )
export const addSchedule = z.strictObject({ ...command, job: scheduleSchema, confirmed: z.literal(true) })
export const cancelSchedule = z.strictObject({ ...command, expectedVersion: z.int().nonnegative() })
export type Schedule = z.infer<typeof scheduleSchema>
export type TimerRow = {
  id: string
  job: Schedule
  nextAt: number
  count: number
  state: 'active' | 'failed' | 'finished' | 'cancelled'
  reason: string
  version: number
  lastTask: string | null
}
