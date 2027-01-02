import { redact, type DbRun, type Store } from '../store/index.js'
import type { ScreenFrame, MonitorStep, Check } from '../../../packages/shared/index.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'

// Only short excerpts go to the same authenticated office. No stdin, shell
// arguments, raw stdout, hidden files or provider notifications are stored.
const privateLine =
  /(?:-----BEGIN|secret|passw(?:or)?d|access[_-]?key|token|api[_-]?key|authorization|cookie|bearer|私钥|密钥|密码|[A-Za-z0-9_+\/-]{45,})/i
export function excerpt(raw: string) {
  let hidden = false,
    privateBlock = false
  const lines: string[] = []
  for (const line of raw.slice(0, 64000).split('\n')) {
    if (line.startsWith('diff --git ') || line.startsWith('+++ b/') || line.startsWith('--- a/')) {
      privateBlock = false
      hidden =
        /(?:\/\.|\.pem|credentials|private|secret|\.key\b|\.env|\.p12\b|\.crt\b|id_rsa|id_ed25519|binary files)/i.test(
          line,
        )
    }
    if (line === 'GIT binary patch') hidden = true
    if (/-----BEGIN /.test(line)) privateBlock = true
    if (privateBlock) {
      if (/-----END /.test(line)) privateBlock = false
      continue
    }
    if (hidden || /^(?:index |GIT binary patch)/.test(line)) continue
    lines.push(privateLine.test(line) ? '•••' : redact(line.slice(0, 250)))
    if (lines.length >= 120) break
  }
  return lines.join('\n').slice(0, 12_000)
}
export class Monitors {
  private frames = new Map<string, ScreenFrame>()
  push(id: string, frame: Partial<ScreenFrame>) {
    const old = this.frames.get(id)
    const code = typeof frame.code === 'string' ? excerpt(frame.code) : (old?.code ?? '')
    const line = frame.terminal
      ?.slice(0, 4000)
      .split('\n')
      .filter((v) => terminalLine.test(v))
      .join('\n')
    const terminal = [old?.terminal, line].filter(Boolean).join('\n').slice(-4000)
    this.frames.delete(id)
    this.frames.set(id, { terminal, code })
    if (this.frames.size > 48) this.frames.delete(this.frames.keys().next().value!)
  }
  get(s: Store, r: DbRun): ScreenFrame {
    const steps = runSteps(s, r)
    const frame = this.frames.get(r.id)
    const terminal =
      frame?.terminal ||
      steps
        .filter((v) => v.kind === 'tool')
        .map((v) => v.text)
        .join('\n')
        .slice(-4000)
    return { terminal, code: frame?.code ?? '', steps }
  }
}

// Activity is constructed at the adapter boundary. The protocol has no field
// for arbitrary tool arguments, provider text, output streams or reasoning.
export type ModelActivity =
  | { type: 'command'; started: boolean; program?: string; exit?: number }
  | {
      type: 'files'
      state: 'started' | 'completed' | 'failed' | 'declined' | 'ended'
      added: number
      updated: number
      removed: number
    }
  | { type: 'cli'; provider: 'claude' | 'gemini'; exit: number | null }
  | { type: 'proposal'; stage: 'proposed' | 'staged' | 'written'; count: number }
  | { type: 'snapshot'; count: number; skipped: number; isolated: boolean }
  | { type: 'diff'; files: number }

const terminalLine =
  /^(?:\$ (?:git|ls|cat|rg|grep|pnpm|npm|npx|node|tsc|cargo|python3|go|make|本机命令) …|进程退出 · -?\d{1,10}|命令已结束|(?:Claude Code|Gemini CLI) · 正在分析文本快照)$/
const programs = new Map([
  ['git', '版本控制'],
  ['ls', '列出目录'],
  ['cat', '读取文件'],
  ['rg', '搜索文件'],
  ['grep', '搜索文本'],
  ['pnpm', '项目命令'],
  ['npm', '项目命令'],
  ['npx', '项目命令'],
  ['make', '构建工具'],
  ['node', '脚本执行'],
  ['python3', '脚本执行'],
  ['tsc', '类型检查'],
  ['cargo', '项目命令'],
  ['go', '项目命令'],
])
const validCount = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 1000000
const detail = (kind: MonitorStep['kind'], text: string) => ({ kind, text })
const exitCode = (code: number | undefined | null) =>
  typeof code === 'number' && Number.isSafeInteger(code) && Math.abs(code) < 2147483648
    ? '退出码 ' + code
    : '进程已结束'

function describe(a: ModelActivity) {
  switch (a.type) {
    case 'command': {
      const label =
        a.program && programs.has(a.program) ? programs.get(a.program) + ' · ' + a.program : '终端命令'
      return detail('tool', label + (a.started ? ' · 开始处理' : ' · ' + exitCode(a.exit)))
    }
    case 'cli':
      return detail(
        'tool',
        (a.provider === 'claude' ? 'Claude Code' : 'Gemini CLI') + ' · ' + exitCode(a.exit),
      )
    case 'snapshot':
      if (validCount(a.count) && validCount(a.skipped))
        return detail(
          'phase',
          (a.isolated ? '容器' : '本地') +
            '快照已就绪 · ' +
            a.count +
            ' 个文本文件，跳过 ' +
            a.skipped +
            ' 项',
        )
      break
    case 'files': {
      if (![a.added, a.updated, a.removed].every(validCount)) return
      const label = {
        started: '收到文件操作',
        completed: '文件操作完成',
        failed: '文件操作失败',
        declined: '文件操作被拒绝',
        ended: '文件操作结束',
      }[a.state]
      const counts = [
        a.added ? '新增 ' + a.added : '',
        a.updated ? '修改 ' + a.updated : '',
        a.removed ? '删除 ' + a.removed : '',
      ].filter(Boolean)
      if (label && counts.length) return detail('change', label + ' · ' + counts.join('，'))
      break
    }
    case 'proposal': {
      const label = {
        proposed: '修改建议已通过格式校验',
        staged: '容器试写结果与提案一致',
        written: '已按授权写入独立副本',
      }[a.stage]
      if (label && validCount(a.count) && a.count)
        return detail('change', label + ' · ' + a.count + ' 个文件')
      break
    }
    case 'diff':
      if (validCount(a.files) && a.files)
        return detail('change', '收到副本差异 · 涉及 ' + a.files + ' 个文件')
  }
}

// Each adapter can add only a bounded number of durable details. Normal run,
// check and handoff events remain independent even for a very noisy provider.
export function activityRecorder(s: Store, r: DbRun) {
  let remaining = 56
  return (action: ModelActivity) => {
    if (remaining < 0) return
    const step = remaining
      ? describe(action)
      : detail('phase', '已达到工具明细上限，后续仅保留运行阶段和验收记录。')
    if (!step) return
    remaining--
    try {
      s.transaction(() => s.event(r.workspaceId, 'monitor.' + step.kind, step.text, r.taskId, r.id))
    } catch {
      // A display-only callback must never crash a child process close handler.
      remaining = -1
    }
  }
}

export function checkStep(name: string, status?: Check['status']) {
  if (name === 'container') return '正在准备离线项目容器'
  if (
    !/^(?:build|test|rebuild|snapshot|engineering\.(?:typecheck|lint|build|test)|(?:page[2-4]\.|engineering\.web\.)?(?:mobile|desktop))$/.test(
      name,
    )
  )
    return '项目检查'
  const phase = status ? { passed: '通过', failed: '未通过', error: '检查异常' }[status] : '开始检查'
  return projectCaseLabel(name) + ' · ' + phase
}

type EventRow = { type: string; message: string; createdAt: number }
const phases = new Map([
  ['run.starting', '正在准备运行环境'],
  ['run.paused', '交接已保留，等待恢复派单'],
  ['run.stopping', '已收到停止请求'],
  ['model.connected', '已连接模型会话'],
  ['budget.stop', '已触发用量阈值，正在请求停止'],
  ['approval.pending', '等待本次操作授权'],
  ['approval.expired', '审批已过期或撤销'],
  ['steer.requested', '收到补充要求'],
  ['steer.sent', '补充要求已送达'],
  ['steer.expired', '补充要求未送达'],
])
const modes = {
  sample: '样例演练',
  write: '修改副本',
  read: '只读分析',
  verify: '独立验证',
  report: '汇总证据',
  general: '通用任务',
}
const modelMessages = new Set([
  '已重新连接此工单的 Codex 对话。',
  '本机预设模型暂不可用，已选用当前账号的默认模型。',
  '正在整理回复',
  '容器已核验本轮文字材料，已关闭命令和外部工具。',
  'Claude Code 仅使用已确认的文字材料，已关闭命令和外部工具。',
  'Gemini CLI 仅使用已确认的文字材料，已关闭命令和外部工具。',
])
export function publicNotice(message: string) {
  return (
    modelMessages.has(message) ||
    message === '正在执行本地检查' ||
    message === '正在整理文件变更' ||
    /^(?:Claude Code|Gemini CLI) 仅使用 \d{1,6} 个文本文件的快照，跳过 \d{1,6} 项。已关闭命令和外部工具。$/.test(
      message,
    ) ||
    /^容器已准备 \d{1,6} 个文本文件，跳过 \d{1,6} 项。模型在空目录中处理快照，已禁用终端。$/.test(message)
  )
}
function fromEvent(r: DbRun, e: EventRow) {
  const phase = phases.get(e.type)
  if (phase) return detail('phase', phase)
  const mode = r.mode === 'verify' && r.kind === 'review' ? '复现基线' : modes[r.mode]
  switch (e.type) {
    case 'run.queued':
      return detail('phase', mode + '已排队')
    case 'run.running':
      return detail(
        'phase',
        r.mode === 'general'
          ? '正在准备独立的文字任务'
          : r.mode === 'report'
            ? '开始汇总本轮证据'
            : r.mode === 'verify'
              ? '开始' + mode
              : '正在创建独立工作副本',
      )
    case 'model.started':
      return detail(
        'phase',
        /^(?:Codex|Claude Code|Gemini CLI) 开始处理请求。$/.test(e.message)
          ? e.message
          : '模型已开始处理请求',
      )
    case 'model.message':
      if (modelMessages.has(e.message)) return detail('phase', e.message)
      break
    case 'approval.resolved':
      return detail(
        'phase',
        e.message === '已同意本次操作。'
          ? '本次操作已获批准'
          : e.message === '已拒绝本次操作。'
            ? '已拒绝本次操作'
            : '本次审批已处理',
      )
    case 'run.progress':
      if (/^基线 [a-f0-9]{9} · /.test(e.message))
        return detail(
          'phase',
          '基线 ' +
            e.message.slice(3, 12) +
            ' · ' +
            (e.message.includes('未提交') ? '已跳过未提交文件' : '独立副本已就绪'),
        )
      if (
        [
          '正在应用完整换行样式。',
          '正在应用第一版样式，稍后复测手机端。',
          '冻结补丁，并在干净副本中重建版本。',
          '保存检查点并核对独立导出的内容。',
        ].includes(e.message)
      )
        return detail('phase', e.message)
      break
    case 'monitor.phase':
      return detail('phase', e.message)
    case 'monitor.tool':
      return detail('tool', e.message)
    case 'monitor.change':
      return detail('change', e.message)
    case 'monitor.check':
      return detail('check', e.message)
    case 'task.defect':
      return detail('result', '有检查未通过，请查看验证报告')
    case 'task.ready':
      return detail('result', '交付物已就绪，等待验收')
    case 'run.completed':
      return detail('result', mode + '已结束')
    case 'run.failed':
      return detail('result', mode + '失败，请在工单中核对原因')
    case 'run.interrupted':
      return detail('result', mode + '已停止')
    case 'run.unknown':
      return detail('result', '未取得最终状态，请核对运行')
  }
}

function runSteps(s: Store, r: DbRun): MonitorStep[] {
  // Keep raw task data, steer messages and model answers out of the timeline.
  const events = s
    .all<EventRow>(
      `SELECT type,created_at,json_extract(payload_json,'$.message') message FROM events
     WHERE workspace_id=? AND task_id=? AND run_id=? ORDER BY seq DESC LIMIT 160`,
      r.workspaceId,
      r.taskId,
      r.id,
    )
    .reverse()
  const steps: MonitorStep[] = []
  const hasChecks = events.some((e) => e.type === 'monitor.check')
  for (const event of events) {
    const step = fromEvent(r, event)
    if (!step) continue
    if (!hasChecks && r.mode === 'verify' && ['run.completed', 'run.failed'].includes(event.type)) {
      // Older runs have immutable check records but no per-case notifications.
      for (const c of s.all<Check>(
        'SELECT case_id,status FROM checks WHERE run_id=? ORDER BY rowid LIMIT 12',
        r.id,
      ))
        steps.push({ at: event.createdAt, kind: 'check', text: checkStep(c.caseId, c.status) })
    }
    steps.push({ ...step, at: event.createdAt, text: redact(step.text).slice(0, 160) })
  }
  if (!steps.length) steps.push({ at: r.createdAt, kind: 'phase', text: modes[r.mode] + '已登记' })
  if (r.endedAt && r.status === 'interrupted' && !events.some((e) => e.type === 'run.interrupted'))
    steps.push({ at: r.endedAt, kind: 'result', text: '该步骤已停止' })
  return steps.slice(-80)
}
