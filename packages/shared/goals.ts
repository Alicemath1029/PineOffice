import { z } from 'zod'
import { command, identifier, versionId } from './index.js'

const text = (limit: number) =>
  z
    .string()
    .trim()
    .max(limit)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/)
const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/)
export const limitsSchema = z.strictObject({
  attempts: z.int().min(1).max(24),
  reworks: z.int().min(0).max(3),
  minutes: z.int().min(1).max(120),
  parallel: z.int().min(1).max(3),
  tokens: z.int().min(1).max(2_000_000),
  dollars: z.number().nonnegative().max(1000),
})
export type GoalLimits = z.infer<typeof limitsSchema>
export const defaultLimits = (): GoalLimits => ({
  attempts: 6,
  reworks: 1,
  minutes: 30,
  parallel: 2,
  tokens: 60000,
  dollars: 0,
})
export const stepPaths = z
  .array(
    z
      .string()
      .min(1)
      .max(150)
      .regex(/^[\p{L}\p{N}_@-][\p{L}\p{N}_@. -]*(?:\/[\p{L}\p{N}_@-][\p{L}\p{N}_@. -]*)*$/u)
      .refine((s) => s.split('/').every((x) => !x.endsWith('.') && x === x.trim())),
  )
  .min(1)
  .max(8)
  .refine((xs) => new Set(xs).size === xs.length)
const step = z.strictObject({
  key,
  title: text(140).min(1),
  employeeId: identifier,
  mode: z.enum(['sample', 'read', 'write']),
  dependsOn: z.array(key).max(4),
  sampleFix: z.boolean().optional(),
  review: z.literal(true).optional(),
  writeScope: z.enum(['source', 'tests']).optional(),
  writePaths: stepPaths.optional(),
})
const reference = z.strictObject({
  key,
  taskId: identifier,
  runId: identifier,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  revisionId: identifier.nullable(),
})
const continuation = z.strictObject({
  kind: z.enum(['repair', 'extend']),
  generation: z.int().positive(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  key: key.optional(),
  note: text(1000).min(1),
  retained: z.array(reference).max(12),
  seeds: z.array(reference).max(12),
})
export type GoalReference = z.infer<typeof reference>
export type GoalContinuation = z.infer<typeof continuation>
export const goalPlan = z.strictObject({
  title: text(100).min(1),
  requirement: text(2400).min(1),
  criteria: text(1200).min(1),
  constraints: text(800),
  rootId: identifier,
  repository: z
    .strictObject({
      rootId: identifier,
      base: versionId,
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      summary: text(1500).min(1),
    })
    .optional(),
  limits: limitsSchema,
  continuation: continuation.optional(),
  nodes: z.array(step).min(1).max(12),
})
export type GoalStep = z.infer<typeof step>
export type GoalPlan = z.infer<typeof goalPlan>
export const createGoal = z.strictObject({ ...command, plan: goalPlan })
export const changeGoal = z.strictObject({ ...command, expectedVersion: z.int().nonnegative() })
export const replanGoal = changeGoal.extend({ plan: goalPlan })
export const completeGoal = changeGoal.extend({ confirmed: z.literal(true) })
export const approveGoal = completeGoal.extend({ digest: z.string().regex(/^[a-f0-9]{64}$/) })
export const previewContinuation = continuation.pick({ kind: true, key: true, note: true }).extend({
  expectedVersion: z.int().nonnegative(),
})
export const continueGoal = previewContinuation.extend({
  ...command,
  confirmed: z.literal(true),
  digest: continuation.shape.digest,
})
export type ContinuationPreview = { plan: GoalPlan; digest: string }
export type GoalStatus = 'draft' | 'running' | 'blocked' | 'review' | 'cancelled' | 'completed'
export type GoalNode = GoalStep & {
  status: 'waiting' | 'ready' | 'running' | 'passed' | 'blocked' | 'cancelled'
  attempts: number
  taskId: string | null
  runId: string | null
  revisionId: string | null
  outputDigest: string | null
  reason: string
  delivery: boolean
}
export type GoalGeneration = {
  metrics?: {
    members: number
    approvals: number
    elapsedMs: number
    firstPass: number
    writes: number
    reworks: number
    recovered: number
  }
  engineering?: import('./project.js').EngineeringConfig
  generation: number
  plan: GoalPlan
  nodes: GoalNode[]
  base: string
  digest: string
  checks: string[]
  approvedAt: number | null
  expiresAt: number | null
  usage: { attempts: number; calls: number; tokens: number; dollars: number; unknown: number }
}
export type Goal = GoalGeneration & {
  id: string
  version: number
  status: GoalStatus
  reason: string
  createdAt: number
  updatedAt: number
  history: GoalGeneration[]
  events: { at: number; generation: number; message: string }[]
}
