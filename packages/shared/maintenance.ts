import { z } from 'zod'
export const restoreConfirmation = '恢复全部办公室'
const base = { commandId: z.uuid(), confirm: z.literal(true) }
const id = { id: z.uuid() }
const guard = { token: z.string().regex(/^[a-f0-9]{64}$/) }
export const maintenanceAction = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('create') }),
  z.strictObject({ ...base, ...id, action: z.literal('verify') }),
  z.strictObject({
    ...base,
    ...id,
    ...guard,
    action: z.literal('restore'),
    phrase: z.literal(restoreConfirmation),
  }),
  z.strictObject({ ...base, ...id, action: z.literal('cancel') }),
  z.strictObject({
    ...base,
    ...guard,
    action: z.literal('cleanup'),
    items: z
      .array(z.string().regex(/^(backup|copy):[a-f0-9-]{36}$/))
      .min(1)
      .max(100),
  }),
])
export type MaintenanceInput = z.infer<typeof maintenanceAction>
export type BackupInfo = {
  id: string
  createdAt: number
  version: number
  kind: 'manual' | 'rollback'
  files: number
  bytes: number
  offices: number
}
export type CleanupInfo = {
  id: string
  kind: 'backup' | 'copy'
  bytes: number
  createdAt: number
  label: string
}
export type MaintenanceState = {
  backups: BackupInfo[]
  candidates: CleanupInfo[]
  pending: string | null
  last: string
  unavailable: number
  offices: number
  tasks: number
  evidence: number
  busy: boolean
  token: string
}
