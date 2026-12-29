import { z } from 'zod'

export const inputRevisions = z
  .array(z.uuid())
  .min(1)
  .max(4)
  .refine((ids) => new Set(ids).size === ids.length)
export const reviewIntegration = z.strictObject({
  inputRevisionIds: inputRevisions,
  rootId: z.string().regex(/^[a-zA-Z0-9_-]{1,90}$/),
  rebase: z.boolean(),
})
// Choices refer to the ordered conflict list bound by the preview digest.
// 0 = current main, 1..4 = position in the ordered input list.
export const approval = z.strictObject({
  preview: z.string().regex(/^[0-9a-f]{64}$/),
  rebase: z.boolean(),
  picks: z.array(z.int().min(0).max(4)).max(1000),
  reason: z
    .string()
    .trim()
    .max(500)
    .regex(/^[^\x00-\x1f\x7f]*$/),
})
export type Approval = z.infer<typeof approval>
export type IntegrationPreview = {
  base: string
  target: string
  inputs: { id: string; commit: string; digest: string }[]
  conflicts: { path: string; options: { source: number; mode?: number; hash?: string }[] }[]
  preview: string
}
export type IntegrationRecord = {
  runId: string
  taskId: string
  review: IntegrationPreview
  approval: Approval | null
  reviewedAt: number
  commitId: string | null
  digest: string | null
  candidate: string | null
}
