import { ensure, redact, uid, type Store, type DbRun } from '../store/index.js'
import type { StaffProfile } from '../../../packages/shared/staff.js'
import { mcpLabel } from '../../../packages/shared/staff.js'
import type { Experience } from '../../../packages/shared/execution.js'
import { excerpt } from './monitor.js'

const guides: Record<StaffProfile['skills'][number], string> = {
  typescript:
    '在边界校验外部数据。优先用判别联合表达状态，避免 any 和绕过类型检查。验证 tsc 与受影响测试。',
  frontend: '沿用已有设计变量与组件。覆盖小屏、加载、失败和空状态，检查键盘可达性、布局溢出与可读对比度。',
  testing:
    '先找可重现用例和最小失败输入。覆盖成功、边界、取消、重复和权限路径，分开报告已运行与尚未运行的检查。',
  review:
    '按影响排序，列出能复现的问题和具体文件，重点检查回归、数据丢失、越权和资源泄漏。有疑问标记待验证。',
  planning:
    '按可独立验收的成果拆分任务，给出依赖、责任人能力、输入和测试标准。避免多名员工同时修改同一文件。',
  docs: '面向第一次使用的读者，写清前置条件、可复制的命令、预期结果、故障诊断与恢复步骤。只记录已证实的行为。',
}
// An in-process MCP server. Tool arguments cannot name a different project or task.
export class ProjectTools {
  constructor(
    private s: Store,
    private r: DbRun,
    private p: StaffProfile,
  ) {}
  list() {
    return this.p.mcp.map((name) => ({
      name,
      description: mcpLabel[name],
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    }))
  }
  call(name: string) {
    const r = this.r,
      s = this.s
    ensure(
      this.p.id === r.employeeId && !this.p.retiredAt && this.list().some((t) => t.name === name),
      '员工未启用此工具。',
      403,
    )
    const result =
      name === 'project_status'
        ? s.all(
            `SELECT status,count(*) total FROM tasks WHERE workspace_id=? AND id NOT IN(SELECT task_id FROM task_board WHERE deleted_at IS NOT NULL) GROUP BY status`,
            r.workspaceId,
          )
        : name === 'task_history'
          ? s.all(
              'SELECT mode,status,attempt,created_at FROM runs WHERE workspace_id=? AND task_id=? ORDER BY rowid DESC LIMIT 12',
              r.workspaceId,
              r.taskId,
            )
          : s.all(
              'SELECT case_id,c.status FROM checks c JOIN runs r ON r.id=c.run_id WHERE workspace_id=? AND task_id=? ORDER BY c.rowid DESC LIMIT 12',
              r.workspaceId,
              r.taskId,
            )
    return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false }
  }
  rpc(request: {
    jsonrpc: '2.0'
    id: string | number
    method: string
    params?: { name?: string; arguments?: Record<string, unknown> }
  }) {
    const { method, params, id } = request
    ensure(request.jsonrpc === '2.0', 'MCP 消息格式错误。')
    let result: unknown
    if (method === 'initialize')
      result = {
        protocolVersion: '2025-11-25',
        serverInfo: { name: 'pine-office', version: '1.0.0' },
        capabilities: { tools: {} },
      }
    else if (method === 'tools/list') result = { tools: this.list() }
    else if (method === 'tools/call' && params?.name && !Object.keys(params.arguments ?? {}).length)
      result = this.call(params.name)
    else return { jsonrpc: '2.0', id, error: { code: -32601, message: '不支持此调用。' } }
    return { jsonrpc: '2.0', id, result }
  }
}
const concepts = [
  '界面 页面 交互 前端 样式 CSS UI 布局 视觉 frontend',
  '窄屏 手机 响应式 移动端 小屏 mobile 适配',
  '速度 性能 慢 卡顿 延迟 优化 加速 performance',
  '异常 修复 错误 缺陷 失败 报错 故障 bug error',
  '账户 登录 登陆 认证 身份 鉴权 授权 权限 安全 密码 凭据 auth login',
  '数据库 存储 持久化 数据迁移 SQL sqlite',
  '检查 用例 测试 验证 验收 回归 test QA',
  '并行 并发 竞争 异步 锁 排队 调度 队列',
  '发布 构建 部署 打包 安装 上线 build deploy',
  '接口 后端 服务端 服务 API backend http',
  '分支 仓库 提交 合并 冲突 补丁 git merge',
  '图片 截图 预览 快照 screenshot 图像',
  '文档 说明 教程 手册 帮助 docs readme',
].map((s) => s.toLowerCase().split(' '))
function vector(text: string) {
  const value = text.normalize('NFKC').toLowerCase()
  const v = new Map<string, number>()
  for (const word of value.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/^[a-z0-9]+$/.test(word)) v.set(word, 2)
    else for (let i = 1; i < word.length; i++) v.set(word.slice(i - 1, i + 1), 1)
  }
  for (const [i, group] of concepts.entries())
    if (group.some((term) => value.includes(term))) v.set('#' + i, 4)
  return v
}
function norm(a: Map<string, number>) {
  return Math.sqrt([...a.values()].reduce((n, w) => n + w * w, 0))
}
export function experiences(s: Store, w: string, employee: string, query: string) {
  s.office(w)
  if (s.version < 5) return []
  const rows = s.all<Experience>(
    'SELECT id,employee_id,task_id,summary,created_at FROM experiences WHERE workspace_id=? AND employee_id=? ORDER BY created_at DESC LIMIT 500',
    w,
    employee,
  )
  if (!query.trim()) return rows.slice(0, 80)
  const q = vector(query),
    base = norm(q)
  return rows
    .map((row) => {
      const v = vector(row.summary)
      const dot = [...q].reduce((n, [key, val]) => n + val * (v.get(key) ?? 0), 0)
      return { ...row, score: dot / (base * norm(v) || 1) }
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
}
export function remember(s: Store, r: DbRun, text: string) {
  const t = s.task(r.workspaceId, r.taskId)
  const sentences = excerpt(redact(text))
    .split(/[。！？\n]/)
    .map((v) => v.trim())
    .filter((v) => v.length > 3 && v !== '•••')
  const key = sentences.filter((v) => /建议|采用|注意|需要|避免|验证|解决|测试|修复|原因|通过|实现/.test(v))
  const summary = excerpt([t.title, ...new Set([...key, ...sentences])].slice(0, 4).join('。')).slice(
    0,
    640,
  )
  if (!summary || summary === '•••') return
  s.run(
    'INSERT INTO experiences VALUES(?,?,?,?,?,?,?) ON CONFLICT(source_run_id) DO NOTHING',
    uid(),
    r.workspaceId,
    r.taskId,
    r.employeeId,
    r.id,
    summary,
    Date.now(),
  )
}
export function contextFor(s: Store, r: DbRun, p: StaffProfile) {
  const opts = s.need<{ inherit: number; recall: number }>(
    'SELECT inherit,recall FROM model_runs WHERE run_id=?',
    r.id,
  )
  const past = opts.inherit
    ? s
        .all<{ result: string; instruction: string }>(
          `SELECT result,instruction FROM runs WHERE task_id=? AND workspace_id=? AND employee_id=? AND mode IN ('read','write') AND status='completed' AND id<>? ORDER BY rowid DESC LIMIT 6`,
          r.taskId,
          r.workspaceId,
          p.id,
          r.id,
        )
        .reverse()
        .map((row) => [row.instruction.slice(0, 500), row.result.slice(0, 1400)])
    : []
  const t = s.task(r.workspaceId, r.taskId)
  const matching = opts.recall
    ? experiences(s, r.workspaceId, p.id, [t.title, t.details, r.instruction].join(' '))
        .slice(0, 3)
        .map((x) => x.summary)
    : []
  const tools = new ProjectTools(s, r, p)
  const mcp = tools.list().map(({ name }) => ({
    name,
    result: tools.rpc({ jsonrpc: '2.0', method: 'tools/call', id: name, params: { name, arguments: {} } })
      .result,
  }))
  return [
    [p.personality, p.tone, p.prompt, ...p.abilities].filter(Boolean).join('。'),
    ...p.skills.map((k) => guides[k]),
    past.length ? '本工单之前的对话，按时间排列。' + JSON.stringify(past) : '',
    matching.length ? '本人相关经验。' + JSON.stringify(matching) : '',
    mcp.length ? '本项目已授权的只读 MCP 工具结果。' + JSON.stringify(mcp) : '',
  ]
    .filter(Boolean)
    .join('\n')
}
