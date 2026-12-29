import { type GeneralInput } from '../../../packages/shared/general.js'
import {
  proposalSchema,
  type PlanRoute,
  type PlanningBrief,
  type Proposal,
} from '../../../packages/shared/planning.js'
import type { Capability } from '../../../packages/shared/staff.js'
import { intentFor, rolesFor } from './general-plan.js'

// Only the request describes intent. Pasted source material is never a
// reason to turn an editing task into a project change.
const project =
  /代码|仓库|项目|架构|源码|程序|函数|模块|原型|工具|功能|界面|小程序|实现方式|实现逻辑|页面|首页|详情页|着陆页|落地页|官网|页脚|按钮|网页|网站|前端|后端|接口|脚本|缺陷|报错|应用|软件|系统|平台|组件|产品|登录|\b(?:app|repo(?:sitory)?|site|web(?:site|page)|code(?:base)?|pr|api|bug|ui|component|page|button|feature|mvp|html)\b/i
const inspect =
  /查看|阅读|检查|审查|评审|审阅|梳理|分析|解释|只读|排查|查找|定位|理解|怎么实现|如何实现|\b(?:inspect|review|read|explain|analy[sz]e|audit|trace)\b/i
const change =
  /开发|实现|修复|修正|完善|重构|新增|增加|增添|添加|改造|修改|调整|优化|更新|改成|改为|编程|搭建|构建|创建|制作|做一|做个|改下|编写|写一|写入|\b(?:build|develop|implement|launch|create|fix|refactor|change|add|update|modify)\b/i
const concept =
  /调研|策划|规划|需求分析|可行性|商业分析|市场分析|值得做|方案|评估|\b(?:research|feasibility|plans?|evaluate)\b/i
const noWrite =
  /(?:只|仅)(?:允许|能|许)?(?:读|看|查看|分析|审查|检查)|(?:禁止|切勿|不可|不能|不(?:用|要|得|需|需要)?)(?:更改|改动|修改|写入|动代码|改代码|实施|开发)|\b(?:(?:read|review)[- ]only|without (?:writing|changing|editing)|(?:do not|don't|never) (?:modify|change|write|edit))\b/i

function subject(request: string) {
  return request.replace(/^(?:需求|目标|任务|task|request)\s*[：:]\s*/i, '').split(/[：:\n]/, 1)[0]
}

function inferRoute(original: string): PlanRoute {
  const request = subject(original)
  if (
    /翻译|润色|编辑文章|改写|校对|大纲|文案|写.{0,4}邮件|写一篇|撰写|\b(?:translate|rewrite|polish|e-?mail)\b/i.test(
      request,
    )
  )
    return 'text'
  if (noWrite.test(original)) return project.test(request) ? 'read' : 'text'
  if (concept.test(request)) {
    const sequence = /(?:再|然后|之后|并|可行|通过后|确认后|验收后|接着|\bthen\b|\band\b)(.{1,72})/i.exec(
      request,
    )
    return sequence &&
      change.test(sequence[1]) &&
      (project.test(request) || /开发|编程|写代码|\bdevelop\b/i.test(sequence[1]))
      ? 'mixed'
      : 'text'
  }
  if (!project.test(request)) return 'text'
  if (/什么是|如何开发|如何搭建|怎么开发|\bhow (?:to|can i)\b/i.test(request)) return 'text'
  if (
    inspect.test(request) &&
    !/修复|修改|完善|重构|新增|添加|优化|改成|改为|\b(?:fix|add|refactor|modify)\b/i.test(request)
  )
    return 'read'
  return change.test(request) ? 'write' : 'text'
}

export function routeConflict(brief: PlanningBrief, route: PlanRoute) {
  if (route !== 'write' && route !== 'mixed') return
  const inferred = inferRoute(brief.request)
  if (
    [brief.request, brief.context, ...brief.requirements].some((s) => noWrite.test(s)) ||
    (brief.route === 'auto' && inferred === 'read')
  )
    return '需求限定只读，不能安排写入。请核对任务类型和需求。'
  if (route === 'write' && inferred === 'mixed') return '需求要求先验收方案，不能直接写入。请核对任务类型。'
}

// The same capability limits apply to local and model suggestions.
function capabilityQuestions({ request: original, context }: PlanningBrief) {
  const request = subject(original)
  const questions: string[] = []
  const limits = request + '\n' + context
  const textOnly =
    /仅(?:需|要|输出|提供|生成)?(?:纯)?文字|只(?:需|要|输出|提供|生成)?(?:纯)?(?:文本|文字|文稿|草稿)|\btext only\b/i.test(
      limits,
    )
  if (
    /联网|上网|搜索引擎|爬取|抓取|实时(?:新闻|数据|价格|查询|信息|行情)|最新(?:新闻|价格|数据|行情)|\b(?:real[- ]time|browse the web|search online|scrape)\b/i.test(
      request,
    ) &&
    !/不(?:要|用|需|能|可|得)?联网|(?:仅|只)(?:用|依据|使用).{0,22}(?:材料|资料|信息|数据|文件)|\b(?:offline|provided (?:materials|data) only)\b/i.test(
      limits,
    )
  )
    questions.push('当前不能联网搜索或获取实时信息。请提供来源和材料，并明确是否只依据这些材料分析。')
  if (
    /发(?:送)?(?:一封|一条|一份|这封)?(?:邮件|短信|消息)|发给|发布到|上线部署|代为付款|代为下单|\bsend (?:an? |the )?(?:e-?mail|message)\b/i.test(
      request,
    ) &&
    !textOnly &&
    !/不(?:需要|用|要|得)?发送|只(?:写|拟)|仅(?:拟|写)/.test(limits)
  )
    questions.push('当前不能代为执行外部操作。是否改为只写草稿或提供手动操作步骤？')
  if (
    /生成|导出|制作|创建|做一|做个|输出|\b(?:generate|create|export|make)\b/i.test(request) &&
    /电子表格|演示文稿|图片|视频|办公文件|\b(?:pptx?|powerpoint|xlsx?|excel|word|docx?|pdf|slides?)\b/i.test(
      request,
    ) &&
    !textOnly &&
    !/大纲|文案|脚本|提纲|\boutline\b/i.test(request)
  )
    questions.push('当前通用任务交付纯文本。是否改为只输出文本、表格内容或演示大纲？')
  return questions
}

function clarify(brief: PlanningBrief, route: PlanRoute, intent: Capability) {
  const { request, context } = brief
  const conflict = routeConflict(brief, route)
  if (conflict) return [conflict]
  const questions = capabilityQuestions(brief)
  const supplied = context || /[：:\n“「"]\s*\S+/.test(request)
  const vague = request.replace(
    /^(?:麻烦|请|帮我|给我|请你|一下|再|能不能|做个|做一下|帮忙|看看|处理|分析|研究|搞定|这个|这件事|做点|什么|想法|东西|事情|吧|任务|\s|[，。？！!?.,])+/,
    '',
  )
  if (!context && (!vague || /^(?:help(?: me)?|do (?:something|it)|fix it|check this)$/i.test(vague)))
    questions.push('请说明要解决的具体问题和希望拿到的成果。')
  else if (route === 'text' && !supplied) {
    if (
      intent === 'editing' ||
      intent === 'translation' ||
      /以下|下列|如下|这[段份封篇张]|附件|原文|会议纪要|\b(?:attached|following|this (?:text|email|document|file))\b/i.test(
        request,
      )
    )
      questions.push('请粘贴需要处理的原文或材料，文件和链接不会被自动读取。')
    else if (
      /(?:分析|对比|计算|统计|估算|\banaly[sz]e\b)/i.test(request) &&
      /销售|收入|成本|利润|数据|经营|报表|\b(?:sales|revenue|data)\b/i.test(request) &&
      !/\d/.test(request)
    )
      questions.push('请补充用于分析的数据、时间范围和单位。')
  }
  return questions
}

const criteria = {
  text: ['覆盖原始需求，标明假设和需要确认的信息'],
  read: ['标出涉及的代码位置和判断依据', '列出影响范围、疑点和建议，不修改项目'],
  write: ['完成要求的项目改动，保留无关功能', '通过项目规定的检查并说明验证范围'],
  mixed: ['给出可行性结论、依据和风险', '列出可供确认的实现范围和可验证的交付条件'],
}
const summary = {
  text: '使用已有知识和提供的材料协作，最终提交一份可逐项核对的文字成果。',
  read: '在选定项目的只读副本中分析代码，提交带有依据的说明。',
  write: '先只读核对现状，再在独立副本实施改动，交由项目既有检查和所有者复核。',
  mixed: '先交付可行性方案。验收后可将方案转成研发草稿，独立授权后才会访问项目。',
}
const development: Proposal['development'] = [
  { title: '只读核对现有实现、约束和需要修改的范围', mode: 'read', dependsOn: [] },
  { title: '结合分析结果在独立副本实现需求，保留无关功能并说明改动', mode: 'write', dependsOn: [0] },
]

export function localProposal(brief: PlanningBrief): Proposal {
  const route = brief.route === 'auto' ? inferRoute(brief.request) : brief.route
  const title = brief.request
    .replace(/\s+/g, ' ')
    .slice(0, 70)
    .replace(/[\uD800-\uDBFF]$/, '')
  const input: GeneralInput = {
    title,
    details: '',
    format: 'answer',
    size: brief.size,
    requirements: brief.requirements,
  }
  const intent = route === 'mixed' ? 'planning' : intentFor(input)
  const format =
    intent === 'planning'
      ? 'plan'
      : intent === 'research' || intent === 'analysis' || route === 'read'
        ? 'report'
        : ['writing', 'editing', 'translation', 'synthesis'].includes(intent)
          ? 'document'
          : 'answer'
  const steps = route === 'text' || route === 'mixed' ? rolesFor({ ...input, format }, 3, intent) : []
  if (route === 'mixed') {
    const final = steps.at(-1)!
    final.role = '可行性方案负责人'
    final.instruction += '只交付文字方案，说明是否值得实施、适用边界、最小实现范围与可测试的验收要点。'
  }
  return proposalSchema.parse({
    route,
    title,
    format,
    summary: summary[route],
    requirements: brief.requirements.length ? brief.requirements : criteria[route],
    questions: clarify(brief, route, intent),
    steps,
    development:
      route === 'text'
        ? []
        : route === 'read'
          ? [{ title: '只读分析需求涉及的代码和依赖，标出位置、影响与建议', mode: 'read', dependsOn: [] }]
          : development,
  })
}
