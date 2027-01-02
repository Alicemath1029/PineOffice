import { z } from 'zod'
import type { Employee } from './index.js'

const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\x00-\x1f\x7f]*$/)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
export const appearance = z.strictObject({
  hair: z.enum(['short', 'bob', 'bun', 'curl']),
  outfit: z.enum(['shirt', 'hoodie', 'jacket']),
  hairColor: color,
  clothesColor: color,
})
export type Appearance = z.infer<typeof appearance>
const unique = (values: string[]) => new Set(values).size === values.length
// These labels can be selected alongside custom ability tags on a profile.
// The stable keys identify assignments and accepted work, never tool grants.
export const capabilityLabel = {
  reasoning: '综合答疑',
  writing: '内容写作',
  editing: '编辑润色',
  translation: '翻译',
  research: '资料调研',
  analysis: '数据分析',
  planning: '方案策划',
  checking: '事实核查',
  synthesis: '归纳总结',
  creative: '创意构思',
} as const
export type Capability = keyof typeof capabilityLabel
export const capabilities = Object.keys(capabilityLabel) as Capability[]
export const generalMember = '通用成员'

export const skillLabel = {
  typescript: 'TypeScript',
  frontend: '前端设计',
  testing: '测试',
  review: '代码审查',
  planning: '任务规划',
  docs: '文档',
} as const
export const mcpLabel = {
  project_status: '项目状态',
  task_history: '工单历史',
  delivery_checks: '交付检查',
} as const
export const providerLabel = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI' } as const
export const toolLabel = { read: '读取项目', write: '写入副本', shell: '终端命令' } as const
export const staffSettings = z.strictObject({
  abilities: z.array(line(38).min(1)).max(12).refine(unique),
  personality: line(160),
  tone: line(120),
  prompt: z
    .string()
    .trim()
    .max(2400)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/),
  skills: z
    .array(z.enum(['typescript', 'frontend', 'testing', 'review', 'planning', 'docs']))
    .max(6)
    .refine(unique),
  provider: z.enum(['codex', 'claude', 'gemini']),
  model: line(120).regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9_.-]*)?$/),
  tools: z
    .array(z.enum(['read', 'write', 'shell']))
    .max(3)
    .refine(unique)
    .refine((values) => values.includes('read')),
  mcp: z
    .array(z.enum(['project_status', 'task_history', 'delivery_checks']))
    .max(3)
    .refine(unique),
  appearance,
})
export type StaffSettings = z.infer<typeof staffSettings>
export type Duty = 'test' | 'delivery'
export interface StaffProfile extends Employee, StaffSettings {
  version: number
  retiredAt: number | null
  duties: Duty[]
}
export const hairColors = ['#59302c', '#292438', '#b45a32', '#423843', '#6a342b', '#bf7b48']
export const outfitColors = ['#ee6344', '#377bc6', '#f4ab25', '#248974', '#8368be', '#d05973']
export function defaultAppearance(seatKey: string): Appearance {
  const i = Math.max(0, (Number(seatKey) || 1) - 1) % hairColors.length
  return {
    hair: (['bun', 'curl', 'bob', 'short', 'curl', 'bob'] as const)[i],
    outfit: (['jacket', 'hoodie', 'shirt'] as const)[i % 3],
    hairColor: hairColors[i],
    clothesColor: outfitColors[i],
  }
}
export function defaults(seatKey: string): StaffSettings {
  return {
    abilities: [],
    personality: '',
    tone: '',
    prompt: '',
    skills: [],
    provider: 'codex',
    model: '',
    tools: ['read', 'write', 'shell'],
    mcp: [],
    appearance: defaultAppearance(seatKey),
  }
}
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,90}$/)
const version = z.int().nonnegative()
const header = { commandId: z.uuid(), workspaceVersion: version }
const info = { name: line(12).min(1), role: line(18).min(1), settings: staffSettings }
export const hireStaff = z.strictObject({ ...header, ...info, role: info.role.default(generalMember) })
export const changeStaff = z.strictObject({ ...header, ...info, expectedVersion: version })
export const retireStaff = z.strictObject({
  ...header,
  expectedVersion: version,
  successorId: id,
  confirmed: z.literal(true),
})
export const changeDuties = z.strictObject({ ...header, testId: id, deliveryId: id })
export interface StaffList {
  workspaceVersion: number
  profiles: StaffProfile[]
}
