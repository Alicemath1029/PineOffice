import { z } from 'zod'
import { versionId, command, identifier, newTask, type Task } from './index.js'
import { skillLabel, type StaffProfile } from './staff.js'

export type Reason = (
  w: string,
  input: {
    employeeId: string
    taskId: string
    prompt: string
    commandId: string
    rootId?: string
    profileVersion?: number
    reviewRevisionId?: string
  },
  onRun?: (runId: string) => void,
) => Promise<string>
const version = z.int().nonnegative()
const guarded = { ...command, expectedVersion: version }
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/)
const part = z.strictObject({
  title: newTask.shape.title,
  details: newTask.shape.details,
  employeeId: identifier,
  rootId: identifier.nullable(),
})
export const proposal = z
  .array(z.object({ title: part.shape.title, details: part.shape.details }))
  .min(2)
  .max(6)
export const createPlan = z.strictObject({
  ...guarded,
  kind: z.enum(['split', 'compare']),
  parts: z.array(part).min(2).max(6),
})
export const comment = z.strictObject({ ...command, content: text(1600) })
export const delegate = z.strictObject({
  ...guarded,
  employeeId: identifier,
  content: text(800).optional(),
})
export const askMember = z.strictObject({
  ...guarded,
  confirmed: z.literal(true),
  rootId: identifier,
  employeeId: identifier,
  profileVersion: version,
  kind: z.enum(['discussion', 'plan', 'review']),
  content: text(1600),
})
export const approvePart = z.strictObject({
  ...guarded,
  confirmed: z.literal(true),
  employeeId: identifier,
  rootId: identifier,
  profileVersion: version,
  expectedBase: versionId,
  projectVersion: z.int().positive().optional(),
  sampleFix: z.boolean().optional(),
  confirmModel: z.boolean(),
  draft: z.strictObject({ id: identifier, version }).optional(),
})
export const pickWinner = z.strictObject({
  ...command,
  confirmed: z.literal(true),
  winnerId: identifier,
  rationale: text(600),
  versions: z
    .array(z.strictObject({ id: identifier, version, revisionId: identifier }))
    .min(2)
    .max(6),
})
export type PlanInput = z.infer<typeof createPlan>
export type ApprovalInput = z.infer<typeof approvePart>
export interface CollaborationPlan {
  id: string
  taskId: string
  leaderId: string
  kind: PlanInput['kind']
  winnerId: string | null
  chosenRevisionId: string | null
  rationale: string | null
  createdAt: number
}
export interface Part {
  planId: string
  taskId: string
  rootId: string | null
  base: string | null
  projectVersion: number | null
}
export interface Discussion {
  id: string
  taskId: string
  employeeId: string | null
  kind: 'discussion' | 'question' | 'plan' | 'review' | 'error' | 'delegation'
  content: string
  createdAt: number
  runId?: string
  revisionId?: string
  stale?: boolean
}
export interface Review {
  taskId: string
  runId: string
  revisionId: string | null
  state: 'passed' | 'attention' | 'failed'
  notes: string[]
  draftId: string | null
  createdAt: number
}
export interface Collaboration {
  plans: CollaborationPlan[]
  parts: Part[]
  messages: Discussion[]
  reviews: Review[]
  retries: number
  models: boolean
}
export function recommend(text: string, people: StaffProfile[], tasks: Task[]) {
  const source = text.toLowerCase()
  const count = (id: string) =>
    tasks.filter(
      (t) =>
        t.employeeId === id && ['draft', 'active', 'changes_requested', 'in_review'].includes(t.status),
    ).length
  const scored = people
    .filter((p) => p.retiredAt === null)
    .map((p) => {
      const tags = new Set([
        p.role,
        ...p.abilities,
        ...p.skills,
        ...p.skills.map((k) => skillLabel[k]),
        p.role.replace(/工程师|专员|设计师|经理|写作者/g, ''),
      ])
      const matches = [...tags].filter((t) => t.length > 0 && source.includes(t.toLowerCase()))
      return { person: p, matches, load: count(p.id) }
    })
  return scored.sort((a, b) => b.matches.length - a.matches.length || a.load - b.load)
}
