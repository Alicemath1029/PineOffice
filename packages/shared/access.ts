import { z } from 'zod'
export const accountRoles = { viewer: '访客', editor: '协作者' } as const
export const issueAccount = z.strictObject({
  commandId: z.uuid(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[^\x00-\x1f]+$/),
  role: z.enum(['viewer', 'editor']),
  days: z.int().min(1).max(365),
})
export const disableAccount = z.strictObject({ commandId: z.uuid() })
export type Access = {
  id: string
  workspaceId: string
  name: string
  role: keyof typeof accountRoles
  expiresAt: number
}
