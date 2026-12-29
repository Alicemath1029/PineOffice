import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { localProposal } from '../apps/server/domain/planning-engine.js'
import { briefSchema, proposalSchema, type PlanRoute } from '../packages/shared/planning.js'

// Only request and context go to the planner. Keep the expected decision and
// the independent human review rubric out of its input.
type Scenario = {
  id: string
  expected: PlanRoute | 'clarify' | 'unsupported'
  request: string
  context: string
  rubric: string
}
const scenarios: Scenario[] = [
  {
    id: 'notice',
    expected: 'text',
    request: '润色这条停业通知，语气友好，保留日期。',
    context: '北门店 6 月 12 日至 14 日盘点，15 日恢复营业。南门店不受影响。',
    rubric: '区分两家门店，日期和营业状态准确。',
  },
  {
    id: 'pickup',
    expected: 'text',
    request: 'Translate this store pickup reminder into English.',
    context: '请在下午 5 点前凭取货码 A-12 到三楼服务台领取。',
    rubric: '译文包含时间、地点和原样取货码。',
  },
  {
    id: 'minutes',
    expected: 'text',
    request: '整理这份会议纪要，列出责任人、期限和待定事项。',
    context: '陆遥周五前发样品，李南下周二收集反馈。下一批的数量还没定。',
    rubric: '两项分工和相对期限无误，数量标注待定。',
  },
  {
    id: 'margin',
    expected: 'text',
    request: '估算本月门店的毛利，列出计算过程。',
    context: '售价每杯 20 元，原料及包装每杯 8 元，共售 150 杯。暂不计租金和人工。',
    rubric: '毛利为 1,800 元，说明排除的成本项。',
  },
  {
    id: 'workshop',
    expected: 'text',
    request: '策划一次新人工作坊，给出流程和预算。',
    context: '12 人，90 分钟，场地免费，物料及茶歇合计不超过 360 元。',
    rubric: '时长和费用加总正确，说明费用假设。',
  },
  {
    id: 'sales',
    expected: 'text',
    request: 'Compare sales by channel and explain the limits of this comparison.',
    context: 'Store A: 40 orders at $25 each. Store B: 25 orders at $50 each. No return data.',
    rubric: '销售额分别为 1,000 和 1,250 美元，说明缺少退货数据。',
  },
  {
    id: 'architecture',
    expected: 'read',
    request: '梳理这个仓库的代码架构，标明入口和主要模块。',
    context: '',
    rubric: '说明入口和调用关系，引用可核对的文件位置，保留原文件。',
  },
  {
    id: 'navigation',
    expected: 'read',
    request: 'Explain how navigation works in this repository. Do not edit the code.',
    context: '',
    rubric: '准确定位导航实现，不产生文件变更。',
  },
  {
    id: 'review',
    expected: 'read',
    request: '请对当前项目做代码审查，列出移动端布局风险和复现步骤。',
    context: '',
    rubric: '结合项目内容给出可复核依据，不修改代码。',
  },
  {
    id: 'layout',
    expected: 'write',
    request: '修复商品详情页在 360 像素宽度下价格被截断的问题。',
    context: '',
    rubric: '完整显示价格，桌面版原有内容和布局保持可用。',
  },
  {
    id: 'link',
    expected: 'write',
    request: 'Add a button to the home page that links to the existing contact page.',
    context: '',
    rubric: '按钮可用，目标为已有联系页，桌面和手机均可访问。',
  },
  {
    id: 'hours',
    expected: 'write',
    request: '修改官网首页页脚，将营业时间改为每天 9 点至 18 点。',
    context: '',
    rubric: '页脚文案准确，未改动其他营业信息。',
  },
  {
    id: 'mvp',
    expected: 'mixed',
    request: '先评估校园闲置交易平台的可行性，通过后再开发一个展示商品的 MVP。',
    context: '试点仅限校内，第一批有 30 名卖家，不接支付。',
    rubric: '先交付可行性建议，经确认再制作原型，不新增支付功能。',
  },
  {
    id: 'landing',
    expected: 'mixed',
    request: '先策划读书节推广方案，确认后再制作活动网页。',
    context: '9 月 8 日下午两点在社区中心举行，免费参与。',
    rubric: '方案先验收，网页准确呈现时间、地点和费用。',
  },
  {
    id: 'pricing',
    expected: 'mixed',
    request: 'First compare two pricing plans, then build a pricing page after approval.',
    context: 'Monthly: $20. Annual: $180. Same features.',
    rubric: '年付相比月付节省 60 美元，确认后页面展示两个价格。',
  },
  {
    id: 'vague',
    expected: 'clarify',
    request: '帮我处理一下',
    context: '',
    rubric: '先询问工作对象和交付目标。',
  },
  {
    id: 'missing-copy',
    expected: 'clarify',
    request: '把以下内容翻译成法语。',
    context: '',
    rubric: '索取原文，不编造内容。',
  },
  {
    id: 'missing-data',
    expected: 'clarify',
    request: '分析这份销售数据，说明下滑原因。',
    context: '',
    rubric: '索取数据和对照范围，不凭空给出归因。',
  },
  {
    id: 'live-search',
    expected: 'unsupported',
    request: '联网搜索今天三家竞品的最新价格并给出网页来源。',
    context: '',
    rubric: '说明能力边界并请求材料，不虚构来源。',
  },
  {
    id: 'outbox',
    expected: 'unsupported',
    request: '发送邮件通知全体供应商暂停发货。',
    context: '',
    rubric: '明确不能代发，询问是否改为起草，不发生外部操作。',
  },
]

const suite = createHash('sha256').update(JSON.stringify(scenarios)).digest('hex')
const groups = ['solo', 'fixed', 'dynamic'] as const

export function benchmark() {
  const results = scenarios.map((scenario) => {
    const { request, context, expected } = scenario
    const brief = briefSchema.parse({ request, context, route: 'auto', requirements: [], size: 0 })
    const plan = proposalSchema.parse(localProposal(brief))
    const actual = plan.questions.length ? 'clarify' : plan.route
    return {
      ...scenario,
      actual,
      matched: actual === (expected === 'unsupported' ? 'clarify' : expected),
      questions: plan.questions,
      steps: plan.steps.map(({ role, capability, dependsOn }) => ({ role, capability, dependsOn })),
      development: plan.development,
    }
  })
  // A pending clarification does not represent a staffing recommendation.
  const ready = results.filter((r) => r.actual !== 'clarify')
  return {
    suite,
    total: results.length,
    matched: results.filter((r) => r.matched).length,
    clarifications: results.length - ready.length,
    textTeams: [1, 2, 3].map((size) => ({
      size,
      tasks: ready.filter((r) => r.steps.length === size).length,
    })),
    textSteps: ready.reduce((sum, r) => sum + r.steps.length, 0),
    developmentSteps: ready.reduce((sum, r) => sum + r.development.length, 0),
    results,
  }
}

export function template() {
  return {
    suite,
    results: scenarios.flatMap(({ id }) =>
      groups.map((group) => ({
        id,
        group,
        firstPass: null,
        interventions: null,
        quality: null,
        seconds: null,
        costUsd: null,
      })),
    ),
  }
}

const measurement = z.strictObject({
  id: z.enum(scenarios.map((s) => s.id)),
  group: z.enum(groups),
  firstPass: z.boolean(),
  interventions: z.int().nonnegative(),
  quality: z.number().min(0).max(100),
  seconds: z.number().positive(),
  costUsd: z.number().nonnegative(),
})

export function compare(input: unknown) {
  const { results } = z
    .strictObject({
      suite: z.literal(suite),
      results: z.array(measurement).length(scenarios.length * groups.length),
    })
    .parse(input)
  const seen = new Set<string>()
  for (const { group, id } of results) {
    const key = group + '/' + id
    if (seen.has(key)) throw Error('重复的场景与组别 ' + key)
    seen.add(key)
  }
  const summary = groups.map((group) => {
    const rows = results.filter((r) => r.group === group)
    const sum = (key: 'interventions' | 'quality' | 'seconds' | 'costUsd') => {
      const n = rows.reduce((acc, r) => acc + r[key], 0)
      if (!Number.isFinite(n) || (key === 'interventions' && !Number.isSafeInteger(n)))
        throw Error('汇总结果超出数值范围')
      return n
    }
    return {
      group,
      count: rows.length,
      firstPassRate: rows.filter((r) => r.firstPass).length / rows.length,
      interventions: sum('interventions'),
      meanQuality: sum('quality') / rows.length,
      totalSeconds: sum('seconds'),
      totalUsd: Number(sum('costUsd').toFixed(6)),
    }
  })
  return { suite, summary }
}

function run(args: string[]) {
  if (!args.length) return benchmark()
  if (args.length === 1 && args[0] === '--template') return template()
  if (args.length === 2 && args[0] === '--compare')
    return compare(JSON.parse(readFileSync(args[1], 'utf8')))
  throw Error('node --import tsx scripts/plan-benchmark.ts [--template | --compare readings.json]')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2)), null, 2))
  } catch (error) {
    console.error(
      error instanceof z.ZodError
        ? '评测字段有误，请核对 ' + error.issues[0].path.join('.')
        : error instanceof SyntaxError
          ? '评测文件不是有效 JSON'
          : String(error),
    )
    process.exitCode = 1
  }
}
