import { readdirSync } from 'node:fs'
import { Approvals, type ApprovalHooks } from './approvals.js'
import type { ModelActivity } from '../domain/monitor.js'
import { answer, canonical, guardrails, sandboxPolicy, validId } from './policy.js'
import { Session, type Runtime } from './session.js'
import {
  CodexError,
  record,
  RpcRejection,
  unavailable,
  type Rpc,
  type Row,
  type RequestId,
} from './transport.js'

export interface CodexOptions extends ApprovalHooks {
  /** A single, ephemeral text request. No project snapshot, tools or proposals. */
  textOnly?: boolean
  /** Bound by the scheduler to verified, immutable inputs of an engineering task. */
  engineering?: {
    changed: string[]
    integrated: boolean
    review: boolean
    reviewNote?: string
    writeScope?: 'source' | 'tests'
    writePaths?: string[]
    repairPaths?: string[]
  }
  provider?: 'claude' | 'gemini' | 'codex'
  resume?: { threadId: string; input: number; output: number; cached: number }
  model?: string
  tools?: ('read' | 'write' | 'shell')[]
  /** Called after local preparation, immediately before submitting a model request. */
  onDispatch?(): void
  /** Server-only delivery to the isolated proposal validator. Never a display string. */
  onProposal?(raw: string): void
  onUsage?: (usage: { input: number; output: number; cached: number; costUsd?: number }) => void
  cwd: string
  assertOwned?: (cwd: string) => Promise<void>
  prompt: string
  write: boolean
  onIdentity(threadId: string, turnId?: string): void
  onMessage(message: string): void
  onActivity?(action: ModelActivity): void
  onScreen?(frame: Partial<import('../../../packages/shared/index.js').ScreenFrame>): void
}

export function verifyTextOnly(o: CodexOptions) {
  if (
    o.write !== false ||
    o.resume ||
    o.onProposal ||
    o.tools?.length !== 1 ||
    o.tools[0] !== 'read' ||
    readdirSync(canonical(o.cwd)).length
  )
    throw new CodexError('通用任务只允许在空目录中处理文字，不能恢复会话或启用工具。')
}

export interface CodexResult {
  status: 'completed' | 'interrupted' | 'failed' | 'unknown'
  text: string
}

export interface CodexRun {
  result: Promise<CodexResult>
  interrupt(): Promise<void>
  steer(text: string): Promise<void>
  dispose(): void
}

const input = (text: string, limit = 64_000) => {
  if (typeof text !== 'string' || !text.trim() || text.length > limit)
    throw new CodexError('请输入有效的任务内容。')
  return [{ type: 'text', text, text_elements: [] }]
}

const unknown = (): CodexResult => ({
  status: 'unknown',
  text: '未取得 Codex 的最终状态。请核对本次执行，避免重复派单。',
})
const interrupted = (): CodexResult => ({ status: 'interrupted', text: '本次执行已停止。' })

function modelText(item: unknown, cwd: string, last: string | null, options?: CodexOptions): string | null {
  // An oversized final answer invalidates the entire text delivery, even
  // when the stream and turn completion contain different message lists.
  if (last === null) return null
  if (
    record(item) &&
    item.type === 'agentMessage' &&
    typeof item.text === 'string' &&
    (item.phase === 'final_answer' || item.phase == null)
  ) {
    if (options?.textOnly && item.text.length > 8000) return null
    const proposal = options?.onProposal
    if (proposal) {
      // Do not run code through display redaction or truncation before validation.
      // Overlong responses invalidate any previously received proposal.
      proposal(Buffer.byteLength(item.text) <= 1024 * 1024 ? item.text : '')
      return '已收到待核验的隔离方案。'
    }
    return answer(item.text, cwd) || last
  }
  return last
}

const textItem = (item: unknown) =>
  record(item) &&
  ['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction'].includes(String(item.type))

function terminal(turn: Row, cwd: string, last: string | null = '', options?: CodexOptions): CodexResult {
  if (options?.textOnly && Array.isArray(turn.items) && !turn.items.every(textItem)) return unknown()
  if (turn.status === 'interrupted') return interrupted()
  if (turn.status === 'failed') {
    const reason =
      record(turn.error) && typeof turn.error.message === 'string' ? turn.error.message.slice(0, 1000) : ''
    const text =
      /model.? (?:is not supported|not supported)|model_not_(?:found|supported)|model_not_in/i.test(reason)
        ? '本机 Codex 账号不支持所选模型，请检查可用模型后重新派单。'
        : /401|unauthorized|authentication|login|sign.in/i.test(reason)
          ? 'Codex 登录失效，请在本机重新登录。'
          : /quota|usage limit|rate limit|429/i.test(reason)
            ? 'Codex 用量受限，请检查剩余额度。'
            : 'Codex 执行失败，请检查本机登录、网络与权限。'
    return { status: 'failed', text }
  }
  if (turn.status !== 'completed' || turn.error != null) return unknown()
  if (Array.isArray(turn.items)) for (const item of turn.items) last = modelText(item, cwd, last, options)
  if (last === null) return { status: 'failed', text: '文字成果超过 8000 个字符，请缩短或拆分任务。' }
  if (options?.textOnly && !last) return { status: 'failed', text: '本次未收到文字成果。' }
  return { status: 'completed', text: last || '本轮执行已结束，未收到可显示的最终回复。' }
}

interface Frame {
  method: string
  params: Row
  id?: RequestId
}

class Run implements CodexRun {
  private resolveResult!: (value: CodexResult) => void
  readonly result = new Promise<CodexResult>((resolve) => {
    this.resolveResult = resolve
  })
  private readonly session: Session
  private rpc?: Rpc
  private approvals?: Approvals
  private cwd = ''
  private threadId?: string
  private turnId?: string
  private lastAnswer: string | null = ''
  private lastActivity = ''
  private diffFiles = 0
  private requests: Frame[] = []
  private bufferedSize = 0
  private dispatched = false
  private done = false
  private stopping = false
  private start: Promise<void>
  private stop?: Promise<void>
  private deadline: NodeJS.Timeout
  private grace?: NodeJS.Timeout

  constructor(
    private readonly options: CodexOptions,
    private readonly runtime: Runtime,
  ) {
    this.session = new Session(
      runtime,
      (method, params, id) => this.receive({ method, params, id }),
      (reason) => this.lost(reason),
      options.textOnly,
    )
    this.deadline = setTimeout(() => {
      this.grace = setTimeout(() => this.lost(unavailable()), 10_000)
      void this.interrupt().catch(() => this.lost(unavailable()))
    }, runtime.runTimeout)
    this.start = this.begin().catch((error) => this.lost(error))
  }

  private async begin() {
    const { prompt, write } = this.options
    const { onProposal, engineering } = this.options
    const fixed = onProposal && (engineering?.integrated || engineering?.review)
    const task = input(prompt, fixed ? 128_000 : 64_000)
    if (typeof write !== 'boolean') throw unavailable()
    if (this.options.textOnly) verifyTextOnly(this.options)
    if (
      this.options.onProposal &&
      (write || this.options.resume || this.options.tools?.length !== 1 || this.options.tools[0] !== 'read')
    )
      throw unavailable()
    this.cwd = canonical(this.options.cwd)
    const rpc = (this.rpc = await this.session.connect(
      this.cwd,
      this.options.tools?.includes('shell') ?? true,
    ))
    this.approvals = new Approvals(rpc, this.options, this.cwd, write, this.runtime.approvalTimeout)
    const previous = this.options.resume
    this.threadId = await this.session.newThread(
      rpc,
      this.cwd,
      write,
      !!this.options.onProposal,
      this.options.model,
      previous?.threadId,
    )
    if (previous) this.options.onMessage('已重新连接此工单的 Codex 对话。')
    if (this.done) return
    this.options.onIdentity(this.threadId)
    if (this.session.selectedDefault)
      this.options.onMessage('本机预设模型暂不可用，已选用当前账号的默认模型。')
    if (this.done) return
    this.options.onDispatch?.()
    // A transport failure from this point onward cannot establish whether the
    // provider started executing. Never replay this request.
    this.dispatched = true
    const { turn } = await rpc.request('turn/start', {
      threadId: this.threadId,
      cwd: this.cwd,
      input: task,
      ...guardrails(write),
      sandboxPolicy: sandboxPolicy(write),
    })
    if (this.done) return
    if (!record(turn) || !validId(turn.id)) throw unavailable()
    this.turnId = turn.id
    this.options.onIdentity(this.threadId, this.turnId)
    for (const frame of this.requests.splice(0)) this.receive(frame)
    if (!this.done && turn.status !== 'inProgress')
      this.finish(terminal(turn, this.cwd, this.lastAnswer, this.options))
  }

  private receive(frame: Frame) {
    const { method, params, id } = frame
    if (this.done) return
    if (!this.approvals) return this.session.denyUnsupported(id)
    const matchesThread = !!this.threadId && params.threadId === this.threadId
    if (this.dispatched && !this.turnId && matchesThread) {
      if (this.requests.length >= 128 || (this.bufferedSize += JSON.stringify(params).length) > 1024 * 1024)
        throw unavailable()
      this.requests.push(frame)
      return
    }
    const matches = matchesThread && !!this.turnId && params.turnId === this.turnId
    if (id !== undefined) return this.approvals.handle(id, method, params, matches && !this.stopping)
    if (!matchesThread || !this.turnId) return
    if (
      matches &&
      method === 'thread/tokenUsage/updated' &&
      record(params.tokenUsage) &&
      record(params.tokenUsage.total)
    ) {
      const u = params.tokenUsage.total
      const valid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
      const cache = u.cachedInputTokens === undefined ? 0 : u.cachedInputTokens
      if (!valid(u.inputTokens) || !valid(u.outputTokens) || !valid(cache)) return
      const input = u.inputTokens - (this.options.resume?.input ?? 0)
      const output = u.outputTokens - (this.options.resume?.output ?? 0)
      const cached = cache - (this.options.resume?.cached ?? 0)
      if (
        valid(input) &&
        valid(output) &&
        valid(cached) &&
        cached <= input &&
        input + output > 0 &&
        valid(input + output)
      )
        this.options.onUsage?.({ input, output, cached })
      return
    }
    if (matches && method === 'turn/diff/updated' && typeof params.diff === 'string') {
      if (this.options.textOnly && params.diff) return this.finish(unknown())
      const files = params.diff.match(/^diff --git /gm)?.length ?? 0
      if (files && files !== this.diffFiles) this.options.onActivity?.({ type: 'diff', files })
      this.diffFiles = files
      this.options.onScreen?.({ code: params.diff })
      return
    }
    if (method === 'serverRequest/resolved') return this.approvals.resolved(params.requestId)
    if (method === 'turn/completed' && record(params.turn) && params.turn.id === this.turnId) {
      this.finish(terminal(params.turn, this.cwd, this.lastAnswer, this.options))
      return
    }
    if (!matches || !record(params.item) || (method !== 'item/started' && method !== 'item/completed'))
      return
    const item = params.item
    if (this.options.textOnly && !textItem(item)) return this.finish(unknown())
    this.approvals.track(method, item)
    if (item.type === 'commandExecution') {
      const name =
        typeof item.command === 'string' &&
        item.command
          .slice(0, 512)
          .replace(/^\s*(?:\/(?:usr\/)?bin\/)?(?:bash|zsh|sh)\s+-l?c\s+['"]?/, '')
          .match(
            /^\s*(?:\/(?:usr\/)?(?:local\/)?bin\/)?(git|ls|cat|rg|grep|pnpm|npm|npx|node|tsc|cargo|python3|go|make)(?=\s|['"]?$)/,
          )?.[1]
      const exit =
        typeof item.exitCode === 'number' && Number.isSafeInteger(item.exitCode) ? item.exitCode : undefined
      this.options.onActivity?.({
        type: 'command',
        started: method === 'item/started',
        program: name || undefined,
        exit,
      })
      this.options.onScreen?.({
        terminal:
          method === 'item/started'
            ? '$ ' + (name || '本机命令') + ' …'
            : exit !== undefined
              ? '进程退出 · ' + exit
              : '命令已结束',
      })
    } else if (item.type === 'fileChange' && Array.isArray(item.changes)) {
      const counts = { added: 0, updated: 0, removed: 0 }
      for (const file of item.changes) {
        if (!record(file) || !record(file.kind)) continue
        if (file.kind.type === 'add') counts.added++
        else if (file.kind.type === 'update') counts.updated++
        else if (file.kind.type === 'delete') counts.removed++
      }
      const state =
        method === 'item/started'
          ? 'started'
          : item.status === 'completed' || item.status === 'failed' || item.status === 'declined'
            ? item.status
            : 'ended'
      this.options.onActivity?.({ type: 'files', state, ...counts })
    }
    if (method === 'item/completed') {
      this.lastAnswer = modelText(item, this.cwd, this.lastAnswer, this.options)
    } else {
      const message =
        item.type === 'commandExecution'
          ? '正在执行本地检查'
          : item.type === 'fileChange'
            ? '正在整理文件变更'
            : item.type === 'agentMessage'
              ? '正在整理回复'
              : ''
      if (message && message !== this.lastActivity) {
        this.lastActivity = message
        this.options.onMessage(message)
      }
    }
  }

  private lost(error: unknown) {
    const uncertain = this.dispatched && !(error instanceof RpcRejection && !this.turnId)
    if (uncertain) return this.finish(unknown())
    this.finish({ status: 'failed', text: (error instanceof CodexError ? error : unavailable()).message })
  }

  private finish(result: CodexResult) {
    if (this.done) return
    this.done = true
    clearTimeout(this.deadline)
    clearTimeout(this.grace)
    this.requests.length = 0
    this.approvals?.close()
    this.session.close()
    this.resolveResult(result)
  }

  async steer(text: string) {
    const stale = () => new CodexError('本轮已结束或暂时无法追加，请刷新后核对。')
    if (this.options.textOnly || this.done || this.stopping || !this.rpc || !this.threadId || !this.turnId)
      throw stale()
    try {
      const response = await this.rpc.request('turn/steer', {
        threadId: this.threadId,
        expectedTurnId: this.turnId,
        input: input(text),
      })
      if (response.turnId !== this.turnId) throw stale()
    } catch (error) {
      if (error instanceof RpcRejection) throw stale()
      throw error
    }
  }

  interrupt(): Promise<void> {
    if (this.stop) return this.stop
    if (this.done) return Promise.reject(new CodexError('本轮已结束。'))
    this.stopping = true
    this.approvals?.close(true)
    if (!this.dispatched) {
      this.finish(interrupted())
      return Promise.resolve()
    }
    this.stop = this.sendInterrupt().catch((error) => {
      this.stop = undefined
      this.stopping = false
      throw error
    })
    return this.stop
  }

  private async sendInterrupt() {
    await this.start
    if (this.done || !this.rpc || !this.threadId || !this.turnId)
      throw new CodexError('本轮已结束或需要核对。')
    // A successful interrupt response acknowledges receipt only. Keep
    // ownership until turn/completed or a lost connection is observed.
    await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId })
  }

  dispose() {
    if (this.done) return
    this.finish(this.dispatched ? unknown() : interrupted())
  }
}

export function createAdapter(runtime: Runtime) {
  return {
    startCodex(options: CodexOptions): CodexRun {
      return new Run(options, runtime)
    },
    async inspectTurn(cwd: string, threadId: string, turnId: string): Promise<CodexResult> {
      if (!validId(threadId) || !validId(turnId)) return unknown()
      const session = new Session(
        runtime,
        (_method, _params, id) => session.denyUnsupported(id),
        () => {},
      )
      try {
        const path = canonical(cwd)
        const rpc = await session.connect(path)
        const { thread } = await rpc.request('thread/read', { threadId, includeTurns: true })
        if (
          !record(thread) ||
          thread.id !== threadId ||
          thread.cwd !== path ||
          !Array.isArray(thread.turns)
        )
          return unknown()
        const turns = thread.turns.filter((t) => record(t) && t.id === turnId)
        return turns.length === 1 ? terminal(turns[0], path) : unknown()
      } catch {
        return unknown()
      } finally {
        session.close()
      }
    },
  }
}
