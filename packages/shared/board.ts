import { z } from 'zod'
import { command, identifier, newTask, type Task } from './index.js'

const priority = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
export type Priority = z.infer<typeof priority>
export const levels = [3, 2, 1, 0] as const
export const priorityLabel = ['低', '普通', '高', '紧急'] as const

const guarded = { ...command, expectedVersion: z.int().nonnegative() }
const content = { ...newTask.shape, priority }
export const addChild = z.strictObject({ ...guarded, ...content })
export const editItem = z.strictObject({
  ...guarded,
  ...content,
  parent: z.strictObject({ id: identifier, version: z.int().nonnegative() }).nullable(),
})
export const setPriority = z.strictObject({ ...guarded, priority })
export const confirmAction = z.strictObject({ ...guarded, confirmed: z.literal(true) })
export type BoardEntry = { taskId: string; parentId: string | null; priority: Priority }
export type BoardData = { cursor: number; entries: BoardEntry[] }
export const editableStatus = (status: Task['status']) =>
  status === 'draft' || status === 'changes_requested' || status === 'cancelled' || status === 'answered'
export const cancellableStatus = (status: Task['status']) =>
  status === 'draft' || status === 'changes_requested' || status === 'in_review'
export const completedStatus = (status: Task['status']) => status === 'answered' || status === 'accepted'
export const canParent = (status: Task['status']) => status === 'draft' || status === 'changes_requested'
