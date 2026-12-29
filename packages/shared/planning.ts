import { z } from 'zod'
import { command, identifier } from './index.js'
import { capabilities, type Capability } from './staff.js'
import type { GeneralPlan } from './general.js'
import type { RepositoryIndex } from './repository.js'
import type { GoalPlan } from './goals.js'

const field = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/)
const unique = (items: unknown[]) => new Set(items).size === items.length
const routes = ['text', 'read', 'write', 'mixed'] as const
export type PlanRoute = (typeof routes)[number]
const requirement = field(160).min(1)
export const briefSchema = z.strictObject({
  request: field(1600).min(1),
  context: field(4000),
  requirements: z.array(requirement).max(6).refine(unique),
  route: z.enum(['auto', ...routes]),
  size: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  rootId: identifier.optional(),
})
export type PlanningBrief = z.infer<typeof briefSchema>
const dependencies = z.array(z.int().min(0).max(5)).max(4).refine(unique)
export const proposedStep = z.strictObject({
  role: field(22).min(1),
  instruction: field(400).min(1),
  capability: z.enum(capabilities as [Capability, ...Capability[]]),
  dependsOn: dependencies,
})
export type ProposedStep = z.infer<typeof proposedStep>
// Untrusted model replies have no authority over people, tools, credentials,
// roots, costs, approval flags or release state.
export const proposalSchema = z.strictObject({
  route: z.enum(routes),
  title: field(70).min(1),
  summary: field(500).min(1),
  format: z.enum(['answer', 'document', 'report', 'plan']),
  requirements: z.array(requirement).min(1).max(6).refine(unique),
  questions: z.array(field(200).min(1)).max(4).refine(unique),
  steps: z.array(proposedStep).max(3),
  development: z
    .array(
      z.strictObject({
        title: field(120).min(1),
        mode: z.enum(['read', 'write']),
        dependsOn: dependencies,
      }),
    )
    .max(6),
})
export type Proposal = z.infer<typeof proposalSchema>
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const source = {
  brief: briefSchema,
  sourceId: identifier.optional(),
  sourceDigest: digest.optional(),
  sourceVersion: z.int().nonnegative().optional(),
  supplement: field(1500).optional(),
  useModel: z.boolean().optional(),
  inspectRepository: z.boolean().optional(),
}
export const planningQuery = z.strictObject(source)
export type PlanningQuery = z.infer<typeof planningQuery>
export const planningStart = z.strictObject({ ...source, ...command, digest, confirm: z.literal(true) })
export type PlanningStart = z.infer<typeof planningStart>
export type PlanningOrigin = {
  kind: 'planner' | 'work'
  repository?: { base: string; digest: string; summary: string }
  brief: PlanningBrief
  proposal?: Proposal
  sourceId?: string
  sourceDigest?: string
  supplement?: string
}
export type PlanningPreview = {
  engineering?: import('./project.js').EngineeringConfig
  repository?: RepositoryIndex
  repositoryBase?: string
  digest: string
  proposal: Proposal
  action: 'ask' | 'text' | 'goal' | 'model'
  text?: GeneralPlan
  linked?: PlanningResult
  goal?: GoalPlan
  block?: string
  calls: number
  estimate?: { tokens: number; dollars?: number; samples: number }
  source: 'local' | 'model' | 'handoff' | 'revision'
}
export type PlanningResult = { id: string; kind: 'task' | 'goal' }
