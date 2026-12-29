import { z } from 'zod'
import { command, identifier } from './index.js'

export const proposeLearning = z.strictObject({ ...command, rootId: identifier })
export const decideLearning = z.strictObject({
  ...command,
  expectedVersion: z.int().nonnegative(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .regex(/^[^\x00-\x1f\x7f]+$/),
})
export const trialLearning = decideLearning.extend({ limit: z.int().min(1).max(3) })
export type LearningAction = 'trial' | 'adopt' | 'rollback' | 'reject'
export type LearningStatus =
  'proposed' | 'blocked' | 'trial' | 'ready' | 'adopted' | 'rolled_back' | 'rejected' | 'completed'
export type LearningEvaluation = {
  training: number
  holdout: number
  reworks: number
  improved: number
  regressed: number
  passed: boolean
  reason: string
}
export type LearningUse = {
  runId: string
  taskId: string
  phase: 'trial' | 'adopted'
  outcome: 'pending' | 'improved' | 'neutral' | 'regressed' | 'invalid'
  at: number
}
export type LearningProposal = {
  id: string
  rootId: string
  version: number
  digest: string
  status: LearningStatus
  evidence: {
    taskId: string
    suiteId: string
    digest: string
    rework: number
    outcome: 'improved' | 'neutral' | 'regressed'
  }[]
  evaluation: LearningEvaluation
  createdAt: number
  expiresAt: number | null
  limit: number
  uses: LearningUse[]
  events: { at: number; message: string }[]
}
export type LearningState = {
  roots: { id: string; label: string; sample: boolean }[]
  proposals: LearningProposal[]
}
