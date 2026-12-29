import type { GeneralInput, GeneralStep } from '../../../packages/shared/general.js'
import {
  capabilityLabel,
  skillLabel,
  type Capability,
  type StaffProfile,
  type StaffSettings,
} from '../../../packages/shared/staff.js'
import { ensure } from '../store/index.js'

export type GeneralCandidate = {
  profile: StaffProfile
  load: number
  experience: Partial<Record<Capability, number>>
}

type Specialty = {
  role: string
  instruction: string
  matches: RegExp
  skills: StaffSettings['skills']
  team: [Capability, Capability, Capability]
}

// A role describes the work for this step only. Neither these rules nor employee
// preferences choose tools, grant project access or relax the acceptance criteria.
const specialties: Record<Capability, Specialty> = {
  translation: {
    role: '译者',
    instruction: '按目标语言译出完整内容，保留专有名词、数字和语气。对歧义给出说明。',
    matches: /翻译|译成|译为|英译|中译|译文|\btranslat(?:e|ing|ion)\b/i,
    skills: [],
    team: ['synthesis', 'checking', 'translation'],
  },
  editing: {
    role: '文字编辑',
    instruction: '保留原意和事实，调整结构、用词与语气，提供可以直接使用的成稿。',
    matches: /润色|编辑|改写|校对|校订|修订|\b(?:polish|proofread|rewrite|edit)\b/i,
    skills: ['docs'],
    team: ['synthesis', 'checking', 'editing'],
  },
  synthesis: {
    role: '内容整理人',
    instruction: '合并要点，去除重复，区分共识、分歧与待确认事项，保留关键依据。',
    matches: /总结|摘要|梳理|归纳|提炼|纪要|汇总|\b(?:summari[sz]e|summary|minutes|synthesis)\b/i,
    skills: ['docs'],
    team: ['research', 'checking', 'synthesis'],
  },
  checking: {
    role: '核查员',
    instruction: '逐项对照原始材料和要求，标明矛盾、缺口及无法验证的说法。',
    matches: /核查|核实|核对|复核|审校|查证|\b(?:verify|fact[- ]?check|verification)\b/i,
    skills: ['review', 'testing'],
    team: ['research', 'analysis', 'checking'],
  },
  creative: {
    role: '创意策划人',
    instruction: '给出切合受众和限制条件的不同思路，解释适用场景及取舍。',
    matches: /创意|头脑风暴|起名|取名|构思|口号|标语|\b(?:brainstorm|ideas|slogan|creative)\b/i,
    skills: ['frontend'],
    team: ['research', 'analysis', 'creative'],
  },
  planning: {
    role: '方案策划人',
    instruction: '明确目标、参与者与资源，列出可执行的步骤、时间安排和备选方案。',
    matches: /团建|策划|规划|行程|计划|方案|\b(?:plan|planning|itinerary|team[- ]building)\b/i,
    skills: ['planning'],
    team: ['planning', 'analysis', 'synthesis'],
  },
  research: {
    role: '资料研究员',
    instruction: '从提供的材料中提取相关事实及出处，列出资料缺口，不虚构来源或声称已联网。',
    matches: /研究|调研|调查|趋势|行业|市场|竞品|\b(?:research|survey|industry|market|trends?)\b/i,
    skills: [],
    team: ['research', 'analysis', 'writing'],
  },
  analysis: {
    role: '分析员',
    instruction: '分析依据、差异与影响，说明计算、假设和结论的局限。',
    matches:
      /分析|对比|比较|评估|测算|预算|统计|可行性|\b(?:analy[sz]e|analysis|compare|budget|statistics)\b/i,
    skills: [],
    team: ['research', 'checking', 'analysis'],
  },
  writing: {
    role: '撰稿人',
    instruction: '面向目标读者撰写完整文稿，按要求控制体裁、语气与篇幅。',
    matches:
      /写作|写一|撰写|文案|邮件|通知|文章|致辞|报告|文稿|\b(?:write|draft|writing|e-?mail|article|report)\b/i,
    skills: ['docs'],
    team: ['synthesis', 'creative', 'writing'],
  },
  reasoning: {
    role: '答疑人',
    instruction: '直接回答问题，说明必要的依据和假设，遇到信息不足时明确指出。',
    matches: /答疑|解答|推理|解释|什么是|如何|\b(?:explain|answer|reasoning|what is)\b/i,
    skills: [],
    team: ['research', 'checking', 'reasoning'],
  },
}

export function intentFor(input: GeneralInput): Capability {
  if (input.format === 'plan') return 'planning'
  if (input.format === 'report') return 'research'
  // Prefer the title over long reference text. Editing or translating an
  // industry report is normally one task, even though the source is complex.
  for (const text of [input.title, input.details]) {
    if (
      /^(?:请(?:问)?\s*)?(?:什么是|解释一下|解释什么是|简单解释|用一句话|what (?:is|are)\b|define\b)/i.test(
        text,
      )
    )
      return 'reasoning'
    for (const key of Object.keys(specialties) as Capability[]) {
      if (specialties[key].matches.test(text)) return key
    }
  }
  return input.format === 'document' ? 'writing' : 'reasoning'
}

export function rolesFor(input: GeneralInput, available: number, intent = intentFor(input)) {
  const automatic =
    intent === 'research' || intent === 'planning'
      ? 3
      : intent === 'analysis' ||
          intent === 'checking' ||
          (intent === 'writing' && input.format === 'document')
        ? 2
        : 1
  const size = input.size || Math.min(available, automatic)
  ensure(size <= available, '可用成员不足，请减少人数或选择自动分工。')
  const [first, second, last] = specialties[intent].team
  const keys = size === 1 ? [intent] : size === 2 ? [first, last] : [first, second, last]
  return keys.map((capability, i) => {
    const final = i === keys.length - 1
    let { role, instruction } = specialties[capability]
    if (intent === 'planning' && capability === 'analysis') {
      role = '可行性分析员'
      instruction = '独立估算时间与经费，核对可行性和潜在风险，缺失的单价或条件请标注为假设。'
    }
    if (final) {
      if (intent === 'research') {
        if (size > 1) role = '研究报告撰稿人'
        instruction += '分析依据和结论之间的关系，注明信息缺口与不确定性。'
      }
      if (intent === 'planning' && size > 1) {
        role = '方案整合人'
        instruction += '兼顾可行性和执行成本，给出可落地的行动方案。'
      }
      if (size > 1) instruction += '复核前序材料，处理分歧，按全部验收要求完成最终交付。'
    }
    return { role, instruction, capability, dependsOn: final ? keys.slice(0, i).map((_, k) => k) : [] }
  })
}

function match({ profile, load, experience }: GeneralCandidate, key: Capability, text: string) {
  const spec = specialties[key]
  const tag = profile.abilities.find(
    (a) => a.toLowerCase() === key || a === capabilityLabel[key] || spec.matches.test(a),
  )
  const skill = profile.skills.find((k) => spec.skills.includes(k))
  const topic = profile.abilities.find((a) => a.length > 1 && text.includes(a.toLowerCase()))
  const accepted = experience[key] ?? 0
  // Bound historical advantage so a prolific generalist cannot crowd out a
  // dedicated specialist. Busy staff remain eligible for the existing queue.
  const score =
    (tag ? 12 : 0) +
    (skill ? 4 : 0) +
    (topic ? 3 : 0) +
    2 * Math.min(accepted, 4) -
    (load ? 5 + Math.min(load, 8) : 0)
  const reason = [
    tag ? '擅长' + tag : skill ? '具备' + skillLabel[skill] + '技能' : topic ? '熟悉' + topic : '通用分工',
    accepted ? capabilityLabel[key] + '已验收 ' + accepted + ' 次' : '',
    load ? '在途 ' + load + ' 项' : '当前空闲',
  ]
    .filter(Boolean)
    .join(' · ')
  return { score, reason }
}

export function activeCandidates(candidates: GeneralCandidate[]) {
  const team = candidates
    .filter((c) => c.profile.retiredAt === null)
    .sort(
      (a, b) =>
        a.profile.seatKey.localeCompare(b.profile.seatKey) || a.profile.id.localeCompare(b.profile.id),
    )
  ensure(team.length, '没有可用的在职成员。')
  ensure(new Set(team.map((c) => c.profile.id)).size === team.length, '候选成员重复。')
  return team
}

type Role = Pick<GeneralStep, 'role' | 'instruction' | 'capability' | 'dependsOn'>

export function assignRoles(roles: Role[], team: GeneralCandidate[], topic?: string): GeneralStep[] {
  ensure(roles.length >= 1 && roles.length <= 3, '文字任务需要一到三个步骤。')
  const fits = roles.map((step) => {
    const text = (topic ?? step.role + '\n' + step.instruction).toLowerCase()
    return team.map((c) => match(c, step.capability, text))
  })

  // A fixed graph may have more steps than available employees. Fill as many
  // seats as possible, preferring different people for parallel steps.
  let bestScore = -Infinity
  let leastOverlap = Infinity
  let best: number[] = []
  function assign(indices: number[], score: number, overlap: number) {
    const row = fits[indices.length]
    if (!row) {
      if (new Set(indices).size < Math.min(roles.length, team.length)) return
      if (overlap < leastOverlap || (overlap === leastOverlap && score > bestScore)) {
        best = indices
        bestScore = score
        leastOverlap = overlap
      }
      return
    }
    for (const [i, fit] of row.entries()) {
      if (team.length >= roles.length && indices.includes(i)) continue
      const parallel = indices.some(
        (index, j) => i === index && !roles[indices.length].dependsOn.includes(j),
      )
      assign([...indices, i], score + fit.score, overlap + Number(parallel))
    }
  }
  assign([], 0, 0)
  return roles.map((step, i) => {
    const index = best[i]
    const { id, provider, model } = team[index].profile
    return { ...step, employeeId: id, provider, model, reason: fits[i][index].reason }
  })
}

export function planGeneral(input: GeneralInput, candidates: GeneralCandidate[]): GeneralStep[] {
  const team = activeCandidates(candidates)
  return assignRoles(rolesFor(input, team.length), team, input.title + '\n' + input.details)
}
