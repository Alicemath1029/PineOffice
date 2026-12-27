import { z } from 'zod'
import { identifier } from './index.js'

// A restricted subset of refs/heads. Refs must also pass Git's check-ref-format.
export const gitBranch = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u)
  .refine(
    (name) =>
      !/^(?:HEAD|refs\/|[0-9a-f]{40}$|[0-9a-f]{64}$)/i.test(name) &&
      !name.includes('..') &&
      name
        .split('/')
        .every(
          (part) =>
            !!part && !part.startsWith('.') && !part.endsWith('.') && !part.toLowerCase().endsWith('.lock'),
        ),
  )
const title = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\x00-\x1f\x7f]+$/)
export const gitIntent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('branch'), source: gitBranch, branch: gitBranch }),
  z.strictObject({
    kind: z.literal('commit'),
    revisionId: identifier,
    taskId: identifier,
    branch: gitBranch,
    title,
  }),
  z.strictObject({
    kind: z.literal('merge'),
    source: gitBranch,
    target: gitBranch,
    branch: gitBranch,
    title,
  }),
  z.strictObject({ kind: z.literal('delete'), branch: gitBranch }),
  z.strictObject({
    kind: z.literal('pull'),
    source: gitBranch,
    target: gitBranch,
    title,
    body: z
      .string()
      .trim()
      .max(4000)
      .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/),
  }),
])
export const gitResolution = z.discriminatedUnion('use', [
  z.strictObject({ index: z.int().nonnegative(), use: z.literal('ours') }),
  z.strictObject({ index: z.int().nonnegative(), use: z.literal('theirs') }),
  z.strictObject({
    index: z.int().nonnegative(),
    use: z.literal('text'),
    text: z
      .string()
      .max(262144)
      .refine((v) => !v.includes('\0') && !/[\uD800-\uDFFF]/u.test(v)),
  }),
])
export const gitApproval = z.strictObject({
  commandId: z.uuid(),
  ticket: z.uuid(),
  confirm: z.literal(true),
  branch: gitBranch,
  resolutions: z.array(gitResolution).max(64),
})
export type GitIntent = z.infer<typeof gitIntent>
export type GitResolution = z.infer<typeof gitResolution>
export type GitApproval = z.infer<typeof gitApproval>
export interface GitBranch {
  name: string
  oid: string
  checkedOut: boolean
  current: boolean
  delivery: boolean
}
export interface GitEntry {
  id: string
  branch: string
  target: string | null
  kind: GitIntent['kind']
  objectId: string | null
  url: string | null
  state: 'unconfirmed' | 'failed' | 'completed'
  createdAt: number
}
export interface GitState {
  branches: GitBranch[]
  base: string
  dirty: boolean
  remote: string | null
  github: boolean
  entries: GitEntry[]
}
export interface GitSide {
  deleted: boolean
  text: string | null
}
export interface GitConflict {
  path: string
  ours: GitSide
  theirs: GitSide
  editable: boolean
}
export interface GitPlan {
  ticket: string
  expires: number
  branch: string
  from: string
  onto: string | null
  changed: string[]
  conflicts: GitConflict[]
  remote: string | null
}
export const actionText = {
  branch: '新建分支',
  commit: '提交交付',
  merge: '合并分支',
  delete: '删除分支',
  pull: '创建 PR',
} as const
