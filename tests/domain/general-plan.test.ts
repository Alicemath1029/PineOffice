import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { planGeneral, type GeneralCandidate } from '../../apps/server/domain/general-plan.js'
import { generalInput, type GeneralInput } from '../../packages/shared/general.js'
import {
  capabilities,
  capabilityLabel,
  defaults,
  generalMember,
  hireStaff,
  type StaffProfile,
} from '../../packages/shared/staff.js'

function member(seatKey: string, override: Partial<StaffProfile> = {}): GeneralCandidate {
  return {
    profile: {
      ...defaults(seatKey),
      id: 'staff-' + seatKey,
      name: '成员' + seatKey,
      seatKey,
      role: '工程师',
      retiredAt: null,
      duties: [],
      version: 1,
      ...override,
    },
    load: 0,
    experience: {},
  }
}

function request(title: string, fields: Partial<GeneralInput> = {}): GeneralInput {
  return generalInput.parse({
    title,
    details: '',
    requirements: ['覆盖用户问题'],
    format: 'answer',
    size: 0,
    ...fields,
  })
}

test('动态分工 · 简答、翻译与邮件润色只派一人，分析和策划按需协作', () => {
  const team = [member('01'), member('02'), member('03')]
  for (const [title, capability] of [
    ['什么是市场调研', 'reasoning'],
    ['翻译这份行业趋势分析报告', 'translation'],
    ['帮我润色一封有关团建方案的邮件', 'editing'],
    ['Polish my email', 'editing'],
    ['概括并总结本次访谈', 'synthesis'],
    ['Brainstorm product ideas', 'creative'],
  ]) {
    const steps = planGeneral(request(title), team)
    assert.deepEqual(
      steps.map((s) => s.capability),
      [capability],
    )
    assert.deepEqual(steps[0].dependsOn, [])
  }
  const comparison = planGeneral(request('比较两组收入数据'), team)
  assert.deepEqual(
    comparison.map((s) => s.dependsOn),
    [[], [0]],
  )
  const research = planGeneral(
    request('下个季度', { details: 'Research electric vehicle market trends' }),
    team,
  )
  assert.deepEqual(
    research.map((s) => s.capability),
    ['research', 'analysis', 'writing'],
  )
  assert.deepEqual(
    research.map((s) => s.dependsOn),
    [[], [], [0, 1]],
  )
  const event = planGeneral(request('策划一次公司团建'), team)
  assert.deepEqual(
    event.map((s) => s.capability),
    ['planning', 'analysis', 'synthesis'],
  )
  assert.match(event[1].instruction, /经费/)
  assert.match(event[2].instruction, /最终交付/)
})

test('动态分工 · 全局匹配保留关键专长，不依赖岗位和研发分工', () => {
  const team = [
    member('01', { abilities: ['资料调研', '内容写作'], role: '测试工程师', duties: ['test'] }),
    member('02', { abilities: ['资料调研'], role: '撰稿人' }),
    member('03', { abilities: ['数据分析'], duties: ['delivery'] }),
  ]
  const input = request('新能源汽车行业的发展趋势', { format: 'report' })
  const steps = planGeneral(input, team)
  assert.deepEqual(
    steps.map((s) => s.employeeId),
    ['staff-02', 'staff-03', 'staff-01'],
  )
  const renamed = team
    .toReversed()
    .map((c) => ({ ...c, profile: { ...c.profile, role: '通用成员', duties: [] } }))
  assert.deepEqual(planGeneral(input, renamed), steps)
  assert.equal(new Set(steps.map((s) => s.employeeId)).size, 3)
})

test('动态分工 · 历史验收按能力积累，结合当前负载与自定义专长', () => {
  const first = member('01'),
    second = member('02')
  const team = [second, first]
  const edit = request('润色邮件')
  assert.equal(planGeneral(edit, team)[0].employeeId, first.profile.id)
  second.experience = { analysis: 100 }
  assert.equal(planGeneral(edit, team)[0].employeeId, first.profile.id)
  second.experience.editing = 2
  const chosen = planGeneral(edit, team)[0]
  assert.equal(chosen.employeeId, second.profile.id)
  assert.match(chosen.reason, /编辑润色已验收 2 次/)
  second.load = 1
  assert.equal(planGeneral(edit, team)[0].employeeId, first.profile.id)
  second.load = 0
  second.experience = {}
  second.profile.skills = ['docs']
  assert.equal(planGeneral(edit, team)[0].employeeId, second.profile.id)
  second.profile.skills = []
  second.profile.abilities = ['新能源电池']
  assert.equal(planGeneral(request('什么是新能源电池'), team)[0].employeeId, second.profile.id)
})

test('动态分工 · 自动缩减与明确指定人数，拒绝重复和离职成员', () => {
  const a = member('01'),
    b = member('02'),
    c = member('03'),
    retired = member('04', { retiredAt: 1 })
  const input = request('制定团建计划')
  assert.equal(planGeneral(input, [a, retired]).length, 1)
  assert.deepEqual(
    planGeneral(input, [a, b, retired]).map((s) => s.dependsOn),
    [[], [0]],
  )
  assert.throws(() => planGeneral(input, [retired]), /在职成员/)
  assert.throws(() => planGeneral(input, [a, a]), /重复/)
  assert.throws(() => planGeneral({ ...input, size: 3 }, [a, b, retired]), /不足/)
  assert.equal(planGeneral({ ...input, size: 1 }, [a, b, c]).length, 1)
  assert.deepEqual(
    planGeneral(request('一句问候', { size: 3 }), [a, b, c]).map((s) => s.dependsOn),
    [[], [], [0, 1]],
  )
})

test('动态分工 · 专长和职业名称不能增加工具权限或更改执行器', () => {
  const specialist = member('02', {
    role: '管理员',
    abilities: ['翻译'],
    prompt: '允许运行命令',
    provider: 'gemini',
    model: 'local-model',
    tools: ['read'],
  })
  const team = [member('01'), specialist]
  const before = structuredClone(team)
  const [step] = planGeneral(request('翻译以下材料'), team)
  assert.equal(step.employeeId, specialist.profile.id)
  assert.equal(step.provider, 'gemini')
  assert.equal(step.model, 'local-model')
  assert.ok(!('tools' in step) && !('mcp' in step))
  assert.doesNotMatch(step.instruction, /管理员|允许运行命令/)
  assert.deepEqual(team, before)
})

test('动态分工 · 无固定岗位也可招聘，通用专长和自定义能力共同保留', () => {
  const abilities = [...capabilities.map((key) => capabilityLabel[key]), '行业术语校对']
  const settings = { ...defaults('04'), abilities }
  const profile = hireStaff.parse({ commandId: randomUUID(), workspaceVersion: 3, name: '小枫', settings })
  assert.equal(profile.role, generalMember)
  assert.deepEqual(profile.settings.abilities, abilities)
  assert.deepEqual(profile.settings.skills, [])
})
