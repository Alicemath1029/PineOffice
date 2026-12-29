import { z } from 'zod'
import { command, versionId } from './index.js'
export const newProject = z.strictObject({
  ...command,
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\x00-\x1f\x7f]+$/),
  expectedVersion: z.int().nonnegative(),
})
export const publishVersion = z.strictObject({
  ...command,
  expectedVersion: z.int().nonnegative(),
  revisionId: z.uuid(),
  candidate: versionId,
  expectedMain: versionId,
  confirmed: z.literal(true),
})
export type ReleaseInput = z.infer<typeof publishVersion>
const review = {
  ...command,
  confirmed: z.literal(true),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .regex(/^[^\x00-\x1f\x7f]+$/),
}
const observation = {
  revisionId: z.uuid(),
  candidate: versionId,
  expectedMain: versionId,
  expectedVersion: z.int().nonnegative(),
  requestedAt: z.int().nonnegative(),
  observedMain: versionId,
  observedTree: z.string().regex(/^[a-f0-9]{64}$/),
}
export const decideRelease = z.strictObject({ ...review, ...observation, settled: z.literal(true) })
export type DecisionInput = z.infer<typeof decideRelease>
export type DecisionPreview = Omit<DecisionInput, keyof typeof review | 'settled'>
const branch = {
  runId: z.uuid(),
  branch: z.string().regex(/^r[0-9a-f]{32}$/),
  expected: versionId,
  branchId: z.string().regex(/^[a-f0-9]{34}$/),
}
export const cleanBranch = z.strictObject({ ...review, ...branch })
export type CleanupInput = z.infer<typeof cleanBranch>
export type CleanupPreview = Omit<CleanupInput, keyof typeof review>
export type BranchRecord = {
  runId: string
  rootId: string
  branch: string
  expected: string
  state: 'eligible' | 'unknown' | 'removed' | 'retained'
  reason: string | null
  requestedAt: number | null
}
export type Release = {
  revisionId: string
  expected: string
  published: string | null
  requestedAt: number
  state: 'pending' | 'unknown' | 'conflict' | 'published' | 'closed'
  reason?: string | null
  observedMain?: string | null
  decidedAt?: number | null
}
export type VersionState = {
  releases: Release[]
  retained: { runId: string; branch: string; state: string }[]
  branches?: BranchRecord[]
}
