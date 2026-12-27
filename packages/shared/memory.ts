import { z } from 'zod'

export interface Note {
  id: string
  employeeId: string | null
  version: number
  content: string
  updatedAt: number
}

export const noteLimit = 64
export const noteMaxLength = 500

const content = z
  .string()
  .trim()
  .min(1)
  .max(noteMaxLength)
  .refine((value) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value))
const commandId = z.uuid()
const expectedVersion = z.int().nonnegative()

// The owner must state the scope. Omitting an employee must not silently turn
// an employee-specific decision into one shared with the entire workspace.
export const createNote = z.strictObject({
  commandId,
  employeeId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,90}$/)
    .nullable(),
  content,
})
export const updateNote = z.strictObject({ commandId, expectedVersion, content })
export const deleteNote = z.strictObject({ commandId, expectedVersion })
