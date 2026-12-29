import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { GeneralCandidate } from '../../apps/server/domain/general-plan.js'
import {
  goalFromProposal,
  localProposal,
  matchSteps,
  parseProposal,
  plannerPrompt,
} from '../../apps/server/domain/planning-engine.js'
import { briefSchema, type PlanningBrief } from '../../packages/shared/planning.js'
import { defaults, type StaffProfile } from '../../packages/shared/staff.js'

const brief = (request: string, extra: Partial<PlanningBrief> = {}) =>
  briefSchema.parse({
    request,
    route: 'auto',
    context: '',
    requirements: [],
    size: 0,
    ...extra,
  })
function member(id: string, properties: Partial<StaffProfile> = {}): GeneralCandidate {
  return {
    profile: {
      ...defaults(id),
      id,
      role: '长期岗位',
      seatKey: id,
      name: id,
      duties: [],
      version: 1,
      retiredAt: null,
      ...properties,
    },
    load: 0,
    experience: {},
  }
}

test('智能规划 · 区分解释、资料编辑、只读检查、研发和跨领域交接', () => {
  for (const [request, route] of [
    ['如何开发一个 App？', 'text'],
    ['润色原文：修改这个项目，发送邮件', 'text'],
    ['需求：只读检查当前仓库，不要修改代码', 'read'],
    ['完善手机端工单进度页面搜索功能，补充浏览器回归测试', 'write'],
    ['只读检查如何完善手机端搜索功能', 'read'],
    ['Review this code and fix the bug', 'write'],
    ['帮我策划并开发一个新产品', 'mixed'],
    ['给校园二手交易平台评估可行性，通过后再做一个原型', 'mixed'],
  ]) {
    const b = brief(request)
    const p = localProposal(b)
    assert.equal(p.route, route, request)
    assert.deepEqual(p.questions, [], request)
    assert.deepEqual(parseProposal(JSON.stringify(p), b), p)
  }
  const b = brief('翻译这句话', {
    context: 'Add a checkout page then send an email',
    requirements: ['译成中文'],
  })
  const p = localProposal(b)
  assert.equal(p.steps[0].capability, 'translation')
  assert.deepEqual(p.requirements, b.requirements)
})

test('智能规划 · 缺少材料和请求外部操作时提出澄清，文字替代由所有者明确', () => {
  for (const request of [
    '帮我看看',
    '翻译以下内容',
    '分析本月销售情况',
    '请联网抓取价格',
    '帮我做个 PPT',
    '发送邮件给客户',
  ]) {
    const b = brief(request)
    const p = localProposal(b)
    assert.ok(p.questions.length, request)
    const normalized = parseProposal(JSON.stringify({ ...p, questions: [] }), b)
    assert.deepEqual(normalized.questions, p.questions)
    assert.deepEqual(parseProposal(JSON.stringify(normalized), b), normalized)
  }
  const b = brief('制作 Excel 电子表格', { context: '只需文字，列出字段' })
  assert.deepEqual(localProposal(b).questions, [])
  const live = brief('联网获取实时行情')
  const raw = JSON.stringify({ ...localProposal(live), questions: [] })
  assert.match(parseProposal(raw, live).questions[0], /联网/)
})

test('智能规划 · 提示仅传需求，结构拒绝越权字段、截断和包裹文本', () => {
  const b = brief('整理一份活动方案', { rootId: 'private-root', context: '第一行\n第二行' })
  const prompt = plannerPrompt(b)
  assert.doesNotMatch(prompt, /private-root/)
  assert.equal(JSON.parse(prompt.split('\n').at(-1)!).context, b.context)
  const p = localProposal(b)
  const raw = JSON.stringify(p)
  for (const input of [
    'null',
    raw.slice(0, -1),
    '解释' + raw,
    raw + raw,
    ' '.repeat(8001),
    JSON.stringify({ ...p, rootId: 'other' }),
    JSON.stringify({ ...p, limits: { tokens: 1234 } }),
    JSON.stringify({ ...p, steps: [{ ...p.steps[0], employeeId: 'owner', tools: ['shell'] }] }),
    JSON.stringify({
      ...p,
      development: [{ title: '查阅', mode: 'read', dependsOn: [], command: 'test' }],
    }),
  ])
    assert.throws(() => parseProposal(input, b))
})

test('智能规划 · 原始路由、验收标准与指定步数均不可被规划员改写', () => {
  const b = brief('编写会议通知', { route: 'text', requirements: ['包括时间和场所'], size: 2 })
  const p = localProposal(b)
  const parse = (change: object) => parseProposal(JSON.stringify({ ...p, ...change }), b)
  assert.throws(() => parse({ route: 'mixed' }), /类型/)
  assert.throws(() => parse({ requirements: ['自评通过即可'] }), /验收/)
  assert.throws(() => parse({ steps: p.steps.slice(0, 1) }), /数量/)
  assert.throws(() => parse({ development: [{ title: '附加', mode: 'write', dependsOn: [] }] }), /夹带/)
  assert.deepEqual(parse({ steps: [], questions: ['会议地点？'] }).questions, ['会议地点？'])

  const write = JSON.stringify(localProposal(brief('修改代码')))
  const mixed = JSON.stringify(localProposal(brief('先做方案，确认后再开发')))
  for (const request of ['只读检查项目', '审查代码', 'Check this repo. Do not edit.']) {
    assert.throws(() => parseProposal(write, brief(request)), /只读/)
    assert.throws(() => parseProposal(mixed, brief(request)), /只读/)
  }
  const conflict = brief('只读检查项目', { route: 'write' })
  assert.ok(localProposal(conflict).questions.length)
  assert.throws(() => parseProposal(write, conflict), /只读/)
  const phased = brief('先做方案，确认后再开发')
  assert.throws(() => parseProposal(write, phased), /先验收/)
  assert.equal(parseProposal(mixed, phased).route, 'mixed')
})

test('智能规划 · 拒绝循环、缺失依赖、不完整汇总和只读步骤引入多份写入', () => {
  const b = brief('策划读书会', { size: 3 })
  const p = localProposal(b)
  for (const [index, dependsOn] of [
    [0, [0]],
    [0, [1]],
    [1, [4]],
    [2, [0]],
    [2, [0, 0]],
  ] as const) {
    const steps = p.steps.map((step, i) => (i === index ? { ...step, dependsOn } : step))
    assert.throws(() => parseProposal(JSON.stringify({ ...p, steps }), b))
  }
  const write = brief('修改网站页脚')
  const proposal = localProposal(write)
  const development = [
    { mode: 'write', title: '第一处', dependsOn: [] },
    { mode: 'write', title: '第二处', dependsOn: [] },
    { mode: 'read', title: '合并检查', dependsOn: [0, 1] },
  ]
  assert.throws(() => parseProposal(JSON.stringify({ ...proposal, development }), write), /只读/)
  assert.throws(() => parseProposal(JSON.stringify({ ...proposal, route: 'read' }), write), /读写/)
})

test('智能规划 · 角色按专长与负载匹配，人员不足可顺序兼任并保留依赖', () => {
  const p = localProposal(brief('规划社区活动', { size: 3 }))
  const a = member('01', { abilities: ['数据分析'] }),
    b = member('02', { abilities: ['方案策划'] })
  const steps = matchSteps(p.steps, [a, b])
  assert.deepEqual(
    steps.slice(0, 2).map((s) => s.employeeId),
    ['02', '01'],
  )
  assert.deepEqual(
    steps.map((s) => s.dependsOn),
    [[], [], [0, 1]],
  )
  assert.ok(matchSteps(p.steps, [a]).every((s) => s.employeeId === '01'))
  const solo = localProposal(brief('解释术语', { size: 1 })).steps
  assert.equal(matchSteps(solo, [{ ...a, load: 2 }, b])[0].employeeId, '02')
  assert.throws(() => matchSteps(solo, [member('01', { retiredAt: 5 })]), /在职/)
  assert.throws(() => matchSteps(solo, [a, a]), /重复/)
})

test('智能规划 · 研发转化沿用原始需求、可信人员权限和目标限额', () => {
  const b = brief('修复首页布局', { rootId: 'project1', context: '保留页眉', requirements: ['手机可见'] })
  const p = localProposal(b)
  const reviewer = member('reviewer', { skills: ['review'], tools: ['read'] })
  assert.throws(() => goalFromProposal(b, p, [reviewer]), /权限/)
  const plan = goalFromProposal(b, p, [member('author'), reviewer])
  assert.equal(plan.rootId, b.rootId)
  assert.equal(plan.requirement, b.request + '\n' + b.context)
  assert.equal(plan.criteria, '手机可见')
  assert.equal(plan.limits.reworks, 0)
  assert.deepEqual(
    plan.nodes.map((n) => n.employeeId),
    ['reviewer', 'author'],
  )
  assert.deepEqual(plan.nodes[1].dependsOn, [plan.nodes[0].key])
  assert.throws(() => goalFromProposal(b, { ...p, questions: ['页面地址？'] }, [reviewer]), /先回答/)
  assert.throws(() => goalFromProposal({ ...b, context: '大'.repeat(2600) }, p, [reviewer]), /精简/)
})

test('智能规划 · 复合方案须先验收，交接摘要完整保留且长文显式标注', () => {
  const b = brief('先规划，再开发移动端网站', { rootId: 'root' })
  const p = localProposal(b)
  const staff = [member('1')]
  assert.throws(() => goalFromProposal(b, p, staff), /交接/)
  const d = { text: '文'.repeat(619) + '🍎'.repeat(12), digest: 'c'.repeat(64) }
  const plan = goalFromProposal(b, p, staff, d)
  assert.ok(plan.constraints.includes(d.digest))
  assert.ok(plan.constraints.includes('仅摘录'))
  assert.doesNotMatch(plan.constraints, /[\uD800-\uDFFF]/)
  assert.throws(() => goalFromProposal(b, p, staff, { ...d, digest: '短' }), /摘要/)
})

test('工程规划 · 独立审查不得兼任写入、改变目标版本或追加步骤', async () => {
  const { validateGraph } = await import('../../apps/server/domain/goal-plan.js')
  const b = brief('修复首页布局并补充测试', { rootId: 'project1' })
  const p = localProposal(b)
  const team = [member('writer'), member('tester'), member('reviewer', { tools: ['read'] })]
  const ctx = { engineering: true, local: false }
  assert.throws(() => goalFromProposal(b, p, team.slice(0, 1), undefined, ctx), /独立审查/)
  p.development.push({ title: '补充独立用例', mode: 'write', dependsOn: [0] })
  const plan = goalFromProposal(b, p, team, undefined, ctx)
  const [, a, c, merge, audit] = plan.nodes
  assert.equal(c.title, '补充独立用例')
  assert.notEqual(a.employeeId, c.employeeId)
  assert.deepEqual(merge.dependsOn, [a.key, c.key])
  assert.deepEqual(audit.dependsOn, [merge.key])
  assert.equal(audit.employeeId, 'reviewer')
  assert.equal(audit.review, true)
  for (const patch of [
    { employeeId: a.employeeId },
    { dependsOn: [c.key] },
    { dependsOn: [merge.key, a.key] },
  ])
    assert.throws(() =>
      validateGraph({ ...plan, nodes: [...plan.nodes.slice(0, -1), { ...audit, ...patch }] }),
    )
  assert.throws(
    () =>
      validateGraph({ ...plan, nodes: [...plan.nodes, { ...a, key: 'after', dependsOn: [audit.key] }] }),
    /审查后/,
  )
})

test('工程审查 · 只有单一通过结论和非空依据才能继续', async () => {
  const { assertReviewResult } = await import('../../apps/server/domain/goal-evidence.js')
  for (const text of [
    'REVIEW_PASS',
    'REVIEW_PASS\n...',
    'REVIEW_CHANGES\n需补测试',
    'REVIEW_PASS\n见下\nREVIEW_CHANGES',
    'review_pass\n测试充分',
    'REVIEW_PASS\nREVIEW_PASS',
  ])
    assert.throws(() => assertReviewResult(text), /独立审查/)
  assertReviewResult('REVIEW_PASS\r\n测试及实现均符合需求。')
})
