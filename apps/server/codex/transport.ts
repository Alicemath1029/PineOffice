import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'

export type Row = Record<string, unknown>
export type RequestId = number | string
export const record = (input: unknown): input is Row =>
  input !== null && typeof input === 'object' && !Array.isArray(input)
export const requestId = (id: unknown): id is RequestId =>
  Number.isSafeInteger(id) || (typeof id === 'string' && /^[\w.:-]{1,160}$/.test(id))

// Safe diagnostics are constructed locally. Never return stderr, exception details,
// RPC error data, command output, or config values to the browser.
export class CodexError extends Error {}
export class RpcRejection extends CodexError {}
export const unavailable = () => new CodexError('Codex 连接中断，请检查本机 CLI 和登录状态。')

type Subprocess = ChildProcessByStdio<Writable, Readable, null>
export type Launch = (cwd: string, args: string[], env: NodeJS.ProcessEnv) => Subprocess
export const launch: Launch = (cwd, args, env) =>
  spawn('codex', args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })

type Waiting = {
  resolve(result: Row): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

// Bound both partial input and outstanding requests. A line may include a whole
// rollout from thread/read. Larger histories require manual reconciliation.
const MAX_FRAME = 8 * 1024 * 1024
const MAX_WAITING = 16

export class Rpc {
  readonly epoch = randomUUID()
  private sequence = 0
  private closed = false
  private pending = new Map<number, Waiting>()
  private readonly child: Subprocess

  constructor(
    child: Subprocess,
    private readonly handle: (rpc: Rpc, method: string, params: Row, id?: RequestId) => void,
    private readonly onLoss: (rpc: Rpc, reason: CodexError) => void,
    private readonly timeout: number,
  ) {
    this.child = child
    const lost = () => this.fail(unavailable())
    child.on('error', lost)
    child.once('close', lost)
    child.stdin.on('error', lost)
    child.stdout.on('error', lost)
    void this.receive()
  }

  private async receive() {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let tail = Buffer.alloc(0)
    try {
      for await (const chunk of this.child.stdout) {
        if (this.closed) return
        const data = tail.length ? Buffer.concat([tail, chunk]) : (chunk as Buffer)
        let start = 0
        for (;;) {
          const end = data.indexOf(10, start)
          const length = (end === -1 ? data.length : end) - start
          if (length > MAX_FRAME) throw new CodexError('Codex 消息过大，需人工核对。')
          if (end === -1) break
          const line = decoder.decode(data.subarray(start, end)).trim()
          start = end + 1
          if (line) this.route(JSON.parse(line))
          // Allow an RPC continuation to bind thread/turn ids even if the
          // corresponding notification was coalesced into this stdout chunk.
          await Promise.resolve()
          if (this.closed) return
        }
        tail = Buffer.from(data.subarray(start))
      }
      this.fail(unavailable())
    } catch (error) {
      this.fail(error instanceof CodexError ? error : new CodexError('Codex 协议异常，连接已关闭。'))
    }
  }

  private route(frame: unknown) {
    if (!record(frame)) throw unavailable()
    const { id, method, params } = frame
    if (typeof method === 'string') {
      if (id !== undefined && !requestId(id)) throw unavailable()
      if ('result' in frame || 'error' in frame) throw unavailable()
      this.handle(this, method, record(params) ? params : {}, id)
      return
    }
    // JSON-RPC ids in each direction are independent. Never coerce "1" to 1.
    if (!requestId(id)) throw unavailable()
    if (typeof id !== 'number') return
    const waiting = this.pending.get(id)
    if (!waiting) return
    const failed =
      record(frame.error) && typeof frame.error.code === 'number' && typeof frame.error.message === 'string'
    if (failed ? 'result' in frame : 'error' in frame || !record(frame.result)) throw unavailable()
    this.pending.delete(id)
    clearTimeout(waiting.timer)
    if (failed) waiting.reject(new RpcRejection('Codex 拒绝了请求，请检查本机版本、权限和登录状态。'))
    else waiting.resolve(frame.result as Row)
  }

  private send(payload: Row) {
    if (this.closed || !this.child.stdin.writable || this.child.stdin.writableLength > MAX_FRAME) {
      throw unavailable()
    }
    this.child.stdin.write(JSON.stringify(payload) + '\n')
  }

  notify(method: string) {
    this.send({ method })
  }

  respond(id: RequestId, result: Row | null) {
    if (this.closed) return
    try {
      this.send(result ? { id, result } : { id, error: { code: -32601, message: 'Unsupported request' } })
    } catch {
      this.fail(unavailable())
    }
  }

  request(method: string, params: Row) {
    return new Promise<Row>((resolve, reject) => {
      if (this.closed || this.pending.size >= MAX_WAITING) return reject(unavailable())
      const id = ++this.sequence
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new CodexError('Codex 请求超时。'))
      }, this.timeout)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.send({ id, method, params })
      } catch {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(unavailable())
      }
    })
  }

  private fail(reason: CodexError) {
    if (this.closed) return
    this.close()
    this.onLoss(this, reason)
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer)
      reject(unavailable())
    }
    this.pending.clear()
    const child = this.child
    child.stdin.end()
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
    // EOF gives app-server time to flush session history and reap its tools.
    const terminate = setTimeout(() => child.kill('SIGTERM'), 1200).unref()
    const force = setTimeout(() => child.kill('SIGKILL'), 3500).unref()
    child.once('close', () => {
      clearTimeout(terminate)
      clearTimeout(force)
    })
  }
}
