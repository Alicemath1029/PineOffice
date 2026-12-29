import { z } from 'zod'

const reason = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^\x00-\x1f\x7f]+$/)
const change = z.strictObject({
  commandId: z.uuid(),
  expectedVersion: z.int().nonnegative(),
  confirmed: z.literal(true),
  reason,
})
export const stopEmergency = change.extend({ reason: reason.default('所有者请求紧急停止') })
export const resetEmergency = change.extend({ gitUnconfirmed: z.int().nonnegative().optional() })
export type EmergencyCommand = z.infer<typeof resetEmergency>
export type EmergencyState = {
  stopped: boolean
  version: number
  at: number | null
  reason: string
  pending: number
  unknown: number
  gitUnconfirmed: number
}
