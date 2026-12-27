import { z } from 'zod'
import { identifier, command } from './index.js'
const text = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$/)
const guarded = { ...command, expectedVersion: z.int().nonnegative() }
export const agenda = z.strictObject({
  ...command,
  topic: text(140),
  members: z
    .array(identifier)
    .min(1)
    .max(6)
    .refine((x) => new Set(x).size === x.length),
  taskId: identifier.optional(),
})
export const card = z.strictObject({
  title: text(48),
  detail: text(660),
  kind: z.enum(['architecture', 'design', 'option']),
  imageId: identifier.optional(),
})
export const meetingChange = z.discriminatedUnion('action', [
  z.strictObject({ ...guarded, action: z.literal('say'), message: text(2400) }),
  z.strictObject({ ...guarded, action: z.literal('skip') }),
  z.strictObject({ ...guarded, action: z.literal('card'), card }),
  z.strictObject({ ...guarded, action: z.literal('remove'), index: z.int().min(0).max(11) }),
  z.strictObject({ ...guarded, action: z.literal('draft'), decision: text(2000), employeeId: identifier }),
  z.strictObject({ ...guarded, action: z.literal('finish') }),
])
export const requestSpeech = z.strictObject({
  ...guarded,
  confirmed: z.literal(true),
  profileVersion: z.int().nonnegative(),
  rootId: identifier,
})
export type BoardCard = z.infer<typeof card>
export type Meeting = {
  id: string
  workspaceId: string
  topic: string
  taskId: string | null
  members: string[]
  createdAt: number
  endedAt: number | null
  version: number
  turn: number
  cards: BoardCard[]
  draftId: string | null
  entries: {
    employeeId: string | null
    message: string
    kind: 'manual' | 'model' | 'skip' | 'decision'
    at: number
  }[]
}
