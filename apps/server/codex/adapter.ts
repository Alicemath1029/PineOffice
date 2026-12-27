import { Approvals, type ApprovalHooks } from './approvals.js'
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
  cwd: string
  prompt: string
  write: boolean
  onIdentity(threadId: string, turnId?: string): void
  onMessage(message: string): void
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

const input = (text: string) => {
  if (typeof text !== 'string' || !text.trim() || text.length > 64_000)
    throw new CodexError('请输入有效的任务内容。')
  return [{ type: 'text', text, text_elements: [] }]
}

const unknown = (): CodexResult => ({
  status: 'unknown',
  text: '未取得 Codex 的最终状态。请核对本次执行，避免重复派单。',
})
const interrupted = (): CodexResult => ({ status: 'interrupted', text: '本次执行已停止。' })

function modelText(item: unknown, cwd: string) {
  if (
    record(item) &&
    item.type === 'agentMessage' &&
    typeof item.text === 'string' &&
    (item.phase === 'final_answer' || item.phase == null)
  )
    return answer(item.text, cwd)
  return ''
}

function terminal(turn: Row, cwd: string, last = ''): CodexResult {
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
  if (Array.isArray(turn.items)) for (const item of turn.items) last = modelText(item, cwd) || last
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
  private lastAnswer = ''
  private lastActivity = ''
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
    )
    this.deadline = setTimeout(() => {
      this.grace = setTimeout(() => this.lost(unavailable()), 10_000)
      void this.interrupt().catch(() => this.lost(unavailable()))
    }, runtime.runTimeout)
    this.start = this.begin().catch((error) => this.lost(error))
  }

  private async begin() {
    const { prompt, write } = this.options
    const task = input(prompt)
    if (typeof write !== 'boolean') throw unavailable()
    this.cwd = canonical(this.options.cwd)
    const rpc = (this.rpc = await this.session.connect(this.cwd))
    this.approvals = new Approvals(rpc, this.options, this.cwd, write, this.runtime.approvalTimeout)
    this.threadId = await this.session.newThread(rpc, this.cwd, write)
    if (this.done) return
    this.options.onIdentity(this.threadId)
    if (this.session.selectedDefault)
      this.options.onMessage('本机预设模型暂不可用，已选用当前账号的默认模型。')
    if (this.done) return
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
    if (!this.done && turn.status !== 'inProgress') this.finish(terminal(turn, this.cwd, this.lastAnswer))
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
    if (method === 'serverRequest/resolved') return this.approvals.resolved(params.requestId)
    if (method === 'turn/completed' && record(params.turn) && params.turn.id === this.turnId) {
      this.finish(terminal(params.turn, this.cwd, this.lastAnswer))
      return
    }
    if (!matches || !record(params.item) || (method !== 'item/started' && method !== 'item/completed'))
      return
    const item = params.item
    this.approvals.track(method, item)
    if (method === 'item/completed') {
      this.lastAnswer = modelText(item, this.cwd) || this.lastAnswer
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
    if (this.done || this.stopping || !this.rpc || !this.threadId || !this.turnId) throw stale()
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
