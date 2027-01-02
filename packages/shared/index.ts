import { approval, inputRevisions } from './integrations.js'
import { roomTheme, type RoomTheme } from './room.js'
import type { Note } from './memory.js'
export * from './memory.js'
import { z } from 'zod'

export const versionId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{66})$/)
export const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,90}$/)
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))
const version = z.int().nonnegative()
export const spaceStatus = z.enum(['active', 'paused', 'archived'])
export const method = z.enum(['sample', 'read', 'write'])
export type Method = z.infer<typeof method>
export const command = { commandId: z.uuid() }
const guarded = { ...command, expectedVersion: version }
export const createOffice = z.strictObject({
  theme: roomTheme.optional(),
  dynamic: z.boolean().optional(),
  ...command,
  name: text(32),
  roots: z.array(identifier).max(12).default([]),
})
export const updateOffice = z.strictObject({ ...guarded, status: spaceStatus })
export const mountRoot = z.strictObject({ ...guarded, rootId: identifier })
export const rootAction = z.strictObject({
  ...guarded,
  rootId: identifier,
  action: z.enum(['primary', 'detach', 'read', 'restore']),
})
const importReview = z.strictObject({
  project: z.string().regex(/^pine\/p[0-9a-f]{32}$/),
  initialId: versionId,
  stored: z.string().regex(/^[a-f0-9]{64}$/),
  current: z.string().regex(/^[a-f0-9]{64}$/),
})
export type ImportReview = z.infer<typeof importReview>
export const selectRoot = z.strictObject({
  ...guarded,
  write: z.boolean(),
  mode: z.enum(['register', 'prepare']),
  review: importReview.extend({ confirmed: z.literal(true) }).optional(),
  rootId: identifier.optional(),
})
export const renameOffice = z.strictObject({ ...guarded, name: text(32) })
export const hire = z.strictObject({ ...guarded, name: text(12), role: text(18) })
export const newTask = z.strictObject({
  ...command,
  title: text(140),
  details: text(6000).optional(),
  employeeId: identifier,
})
export const dispatch = z.strictObject({
  inputRevisionIds: inputRevisions.optional(),
  integration: approval.optional(),
  ...guarded,
  employeeId: identifier,
  mode: method,
  rootId: identifier,
  notes: z
    .array(z.strictObject({ id: identifier, version }))
    .max(8)
    .optional(),
  profileVersion: version.optional(),
  inherit: z.boolean().optional(),
  resume: z.boolean().optional(),
  recall: z.boolean().optional(),
  projectVersion: z.int().positive().optional(),
  expectedBase: versionId,
  instruction: text(6000).optional(),
  confirmWrite: z.boolean().default(false),
  confirmModel: z.boolean().default(false),
  sampleFix: z.boolean().optional(),
})
export const feedback = z.strictObject({
  ...guarded,
  revisionId: identifier,
  decision: z.enum(['accept', 'return']),
  comment: text(800).optional(),
})
export const steer = z.strictObject({ ...command, text: text(2400) })
export const resolveUnknown = z.strictObject({
  ...command,
  action: z.enum(['check', 'release']),
  confirmed: z.boolean().optional(),
})
export const interrupt = z.strictObject(command)
export const decide = z.strictObject({
  ...command,
  runId: identifier,
  decision: z.enum(['approve', 'decline']),
})
export const eventSchema = z.object({
  seq: version,
  type: z.string(),
  workspaceId: identifier,
  taskId: identifier.nullable(),
  runId: identifier.nullable(),
  version: version.nullable(),
  message: z.string(),
  createdAt: version,
})
export type OfficeEvent = z.infer<typeof eventSchema>
export interface Office {
  id: string
  name: string
  status: z.infer<typeof spaceStatus>
  version: number
  createdAt: number
}
export interface Directory {
  managed?: boolean
  id: string
  name: string
  accessMode: 'read' | 'write'
  sample: boolean
  available: boolean
  isPrimary: boolean
}
export interface Lobby {
  dynamicEnabled?: boolean
  generalEnabled?: boolean
  planningEnabled?: boolean
  learningEnabled?: boolean
  storage?: 'git' | 'layerfs'
  account?: import('./access.js').Access
  remote?: boolean
  readOnly?: boolean
  picker?: boolean
  workspaces: (Office & {
    theme?: RoomTheme
    open: number
    pending: number
    showcase?: import('./showcase.js').ShowcaseSummary
  })[]
  available: Directory[]
  providers?: import('./staff.js').StaffSettings['provider'][]
  codex: boolean
}
export interface Employee {
  id: string
  name: string
  role: string
  seatKey: string
}
export type TaskStatus =
  'draft' | 'active' | 'changes_requested' | 'in_review' | 'accepted' | 'cancelled' | 'answered'
export interface Task {
  general?: import('./general.js').GeneralSummary
  goalId?: string
  goalManaged?: boolean
  id: string
  title: string
  details: string
  employeeId: string
  version: number
  status: TaskStatus
  currentRevisionId: string | null
  createdAt: number
  updatedAt: number
  requirements: string[]
  feedback: string
  acceptedBy: string | null
}
export type RunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'waiting_approval'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'unknown'
export const unfinished: readonly RunStatus[] = [
  'queued',
  'starting',
  'running',
  'waiting_approval',
  'cancelling',
  'unknown',
]
export interface MonitorStep {
  at: number
  kind: 'phase' | 'tool' | 'change' | 'check' | 'result'
  text: string
}
export interface ScreenFrame {
  code: string
  terminal: string
  steps?: MonitorStep[]
}
export interface Run {
  inputRevisionIds?: string[]
  provider?: import('./staff.js').StaffSettings['provider'] | null
  id: string
  taskId: string
  employeeId: string
  rootId: string | null
  kind: 'implementation' | 'review' | 'verification'
  attempt: number
  status: RunStatus
  role?: string
  mode: Method | 'verify' | 'report' | 'general'
  revisionId: string | null
  createdAt: number
  endedAt: number | null
  result: string
  instruction: string
}
export interface Revision {
  fileCount?: number
  id: string
  taskId: string
  sourceRunId: string | null
  checkpointId?: string
  baseCommit: string
  treeHash: string
  files: string[]
  createdAt: number
}
export interface Evidence {
  id: string
  revisionId: string
  runId: string | null
  kind: string
}
export interface Check {
  revisionId: string
  runId: string
  caseId: string
  status: 'passed' | 'failed' | 'error'
  summary: string
}
export interface Approval {
  id: string
  runId: string
  kind: string
  summary: string
  expiresAt: number
}
export interface Snapshot {
  space?: import('./space.js').ProjectSpace
  initialRequest?: string
  notes: Note[]
  workspace: Office
  cursor: number
  employees: Employee[]
  alumni?: Employee[]
  meeting?: string[]
  room?: import('./room.js').Room
  staff?: import('./staff.js').StaffProfile[]
  roots: Directory[]
  detached?: Directory[]
  tasks: Task[]
  runs: Run[]
  revisions: Revision[]
  artifacts: Evidence[]
  checks: Check[]
  approvals: Approval[]
  events: OfficeEvent[]
}
export const sampleTitle = '修复商品页在手机端的标题截断'
export const sampleDetails =
  '让「松林周末徒步路线指南」的商品标题在 390 像素宽的手机上完整换行。桌面端保持单行，不要遮挡购买按钮。只修改页面样式，保留现有内容。'
export const starterTeam = [
  { name: '小屿', role: '开发工程师' },
  { name: '阿青', role: '测试工程师' },
  { name: '小麦', role: '交付专员' },
] as const
export const statusLabel: Record<TaskStatus, string> = {
  draft: '草稿',
  active: '处理中',
  changes_requested: '待修改',
  in_review: '待验收',
  accepted: '已验收',
  cancelled: '已取消',
  answered: '已答复',
}
export const runLabel: Record<RunStatus, string> = {
  queued: '排队中',
  starting: '准备中',
  running: '执行中',
  waiting_approval: '等待审批',
  cancelling: '正在停止',
  completed: '已结束',
  failed: '执行失败',
  interrupted: '已停止',
  unknown: '待核对',
}
export const caseLabel: Record<string, string> = {
  mobile: '手机端 · 390 × 844',
  desktop: '桌面端 · 1440 × 900',
  rebuild: '补丁重建',
  snapshot: '版本完整性',
}
