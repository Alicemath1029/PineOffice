import { z } from 'zod'
import { command, identifier, type Employee } from './index.js'
import type { StaffProfile } from './staff.js'

// A team's size is independent of meeting size, plan size and scheduler concurrency.
export const teamLimit = 16
export const areaSize = 4
export const deskRetentionMs = 10 * 60 * 1000
export type SpaceSlot = {
  employeeId: string
  /** Zero based. When away without a held desk, these are preferences only. */
  area: number
  index: number
  present: boolean
  presentUntil?: number
  heldUntil: number | null
}
export type ProjectSpace = {
  dynamic: boolean
  version: number
  slots: SpaceSlot[]
}

// An expanded legacy office keeps its six-seat layout until the last
// occupant of the secondary areas leaves the roster.
export function primarySeats(space: ProjectSpace | undefined, count: number) {
  if (space) return space.dynamic ? areaSize : 6
  return Math.min(6, count)
}

export const clearDesks = z.strictObject({ ...command, expectedVersion: z.int().nonnegative() })
export const saveRequest = clearDesks.extend({
  request: z
    .string()
    .trim()
    .min(1)
    .max(6000)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/),
})
const line = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .regex(/^[^\x00-\x1f\x7f]*$/)
const member = z.strictObject({ name: line(12), role: line(18) })
export const assembleTeam = saveRequest.extend({
  members: z.array(member).max(teamLimit),
  employeeId: identifier.optional(),
  planning: z.boolean().optional(),
})
export type TeamAssembly = z.infer<typeof assembleTeam>
export type TeamProposal = {
  steps: { work: string; capability: string; after?: number }[]
  members: z.infer<typeof member>[]
  employeeId?: string
  planning: boolean
}

// This is a local draft for the owner. Neither the suggested job title nor
// matching a skill grants a tool, reserves a run or authorizes a model call.
type Candidate = Employee & Partial<Pick<StaffProfile, 'abilities' | 'skills' | 'retiredAt'>>
function firstStep(request: string) {
  if (/翻译|译成|译为|\btranslate\b/i.test(request))
    return {
      role: '译者',
      capability: '翻译',
      work: '核对原文、目标语言与术语，完成翻译',
      match: /翻译|译者|translation/i,
    }
  if (/调研|研究|统计|数据分析|比较|报告|\b(?:research|analysis|survey)\b/i.test(request))
    return {
      role: '研究员',
      capability: '资料调研',
      work: '整理材料、核对依据并给出结论',
      match: /研究|分析|调研|research|analysis/i,
    }
  if (/文稿|文章|游记|写一篇|邮件|编辑|文案|润色|\b(?:edit|draft|email)\b/i.test(request))
    return {
      role: '内容编辑',
      capability: '内容写作',
      work: '梳理素材并完成初稿',
      match: /编辑|写作|撰稿|文案|writing|editing|docs/i,
    }
  if (
    /开发|代码|仓库|程序|组件|页面|[\u4e00-\u9fff]页|网站|界面|手机端|前端|后端|接口|按钮|登录|缺陷|报错|修复|重构|\b(?:bug|fix|repo|api|app|code|ui|web|css|html)\b/i.test(
      request,
    )
  )
    return {
      coding: true,
      role: '需求规划师',
      capability: '需求分析',
      work: '梳理需求、变更范围及验收条件',
      match: /开发|规划|产品|分析|planning|frontend|typescript/i,
    }
  return {
    role: '任务规划师',
    capability: '方案策划',
    work: '梳理目标、材料和交付要求',
    match: /策划|规划|通用|planning/i,
  }
}

export function suggestTeam(request: string, team: Candidate[]): TeamProposal {
  const { role, capability, work, match, coding } = firstStep(request)
  const current = team.filter((e) => e.retiredAt == null)
  const existing =
    current.find((e) =>
      [e.role, ...(e.abilities ?? []), ...(e.skills ?? [])].some((value) => match.test(value)),
    ) ?? (current.length >= teamLimit ? current[0] : undefined)
  const names = new Set(current.map((p) => p.name))
  let name = '陶陶'
  for (let n = 2; names.has(name); n++) name = '陶陶' + n
  return {
    planning: !coding,
    steps: [
      { work, capability },
      ...(coding
        ? [
            { work: '按确认范围实现变更', capability: '代码开发', after: 1 },
            { work: '独立复核并执行验收', capability: '测试与审查', after: 2 },
          ]
        : []),
    ],
    members: existing ? [] : [{ name, role }],
    employeeId: existing?.id,
  }
}
