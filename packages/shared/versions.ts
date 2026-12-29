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
const workspaceObservation = {
  runId: branch.runId,
  branch: branch.branch,
  expected: versionId,
  branchId: branch.branchId.nullable(),
  observedHead: versionId.nullable(),
  observedTree: observation.observedTree.nullable(),
  directory: observation.observedTree.nullable(),
}
export const closeWorkspace = z.strictObject({
  ...review,
  settled: z.literal(true),
  ...workspaceObservation,
})
export type WorkspaceDecision = z.infer<typeof closeWorkspace>
export type WorkspacePreview = Omit<WorkspaceDecision, keyof typeof review | 'settled'>
export const workspaceReceipt = z
  .strictObject({
    ...workspaceObservation,
    reason: review.reason,
    actor: z.literal('local-owner'),
    decidedAt: z.int().positive(),
  })
  .refine(
    ({ branchId, observedHead, observedTree }) =>
      (branchId === null) === (observedHead === null) && (branchId === null) === (observedTree === null),
  )
export type WorkspaceReceipt = z.infer<typeof workspaceReceipt>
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
export const closeImport = z.strictObject({
  ...review,
  intentId: z.uuid(),
  project: z.string().regex(/^pine\/p[0-9a-f]{32}$/),
  digest: observation.observedTree,
  settled: z.literal(true),
})
export type ImportDecision = z.infer<typeof closeImport>
export type PendingImport = Pick<ImportDecision, 'intentId' | 'project' | 'digest'>
export type VersionState = {
  imports?: PendingImport[]
  exports?: ExportState
  blockedTasks?: string[]
  releases: Release[]
  retained: { runId: string; branch: string; state: string }[]
  recovered?: WorkspaceReceipt[]
  branches?: BranchRecord[]
}

const copyObservation = {
  runId: z.uuid(),
  purpose: z.enum(['read', 'verify']),
  directory: observation.observedTree,
  digest: observation.observedTree,
  entries: z.int().nonnegative(),
  preserved: z.boolean(),
}
export const preserveExport = z.strictObject({ ...review, ...copyObservation, settled: z.literal(true) })
export type ExportDecision = z.infer<typeof preserveExport>
export type ExportPreview = Omit<ExportDecision, keyof typeof review | 'settled'>
export const exportReceipt = z.strictObject({
  ...copyObservation,
  archive: z.uuid(),
  reason: review.reason,
  actor: z.literal('local-owner'),
  decidedAt: z.int().positive(),
})
export type ExportReceipt = z.infer<typeof exportReceipt>
export type ExportState = {
  pending: { runId: string; purpose: 'read' | 'verify'; ready: boolean }[]
  closed: ExportReceipt[]
}
