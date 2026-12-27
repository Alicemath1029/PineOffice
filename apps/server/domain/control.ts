import { join } from 'node:path'
import type { z } from 'zod'
import { type decide, type resolveUnknown } from '../../../packages/shared/index.js'
import { startCodex, inspectTurn } from '../codex/index.js'
import { Store, type DbRun, ensure, redact, Problem } from '../store/index.js'

type Handle = ReturnType<typeof startCodex>
type Approval = Parameters<Parameters<typeof startCodex>[0]['onApproval']>[0]
type Response = Awaited<Handle['result']>
export const workDir = (s: Store, r: DbRun) => join(s.data, 'copies', r.workspaceId, r.id)
export class Control {
  onFault: (err: unknown) => void = () => this.close()
  readonly handles = new Map<string, Handle>()
  private pending = new Map<
    string,
    { resolve: (approved: boolean) => void; run: string; epoch: string; timer: NodeJS.Timeout }
  >()
  constructor(
    readonly s: Store,
    readonly start: typeof startCodex = startCodex,
  ) {}
  private request(r: DbRun, request: Approval) {
    const { id, connectionEpoch, requestId, kind, summary, expiresAt } = request
    const s = this.s,
      w = r.workspaceId
    if (!['running', 'waiting_approval'].includes(s.job(w, r.id).status) || Date.now() >= expiresAt)
      return Promise.resolve(false)
    s.transaction(() => {
      s.run(
        `INSERT INTO approvals (id,run_id,connection_epoch,request_id,scope_json,status,expires_at)
    VALUES (?,?,?,?,?,'pending',?)`,
        id,
        r.id,
        connectionEpoch,
        requestId,
        JSON.stringify({ kind, summary: redact(summary) }),
        expiresAt,
      )
      s.run("UPDATE runs SET status='waiting_approval' WHERE id=?", r.id)
      s.event(w, 'approval.pending', '有一项操作需要你的授权。', r.taskId, r.id)
    })
    return new Promise<boolean>((resolve) => {
      this.pending.set(id, {
        resolve,
        run: r.id,
        epoch: connectionEpoch,
        timer: setTimeout(() => this.expire(r, id), Math.max(1, expiresAt - Date.now())),
      })
    })
  }
  private finish(id: string, ok: boolean) {
    const entry = this.pending.get(id)
    if (entry) {
      this.pending.delete(id)
      clearTimeout(entry.timer)
      entry.resolve(ok)
    }
  }
  private resume(r: DbRun) {
    this.s.run(
      "UPDATE runs SET status='running' WHERE id=? AND status='waiting_approval' AND NOT EXISTS (SELECT 1 FROM approvals WHERE run_id=? AND status='pending')",
      r.id,
      r.id,
    )
  }
  private expire(r: DbRun, id: string) {
    if (!this.pending.has(id)) return
    try {
      this.s.transaction(() => {
        const count = this.s.run(
          "UPDATE approvals SET status='expired',resolved_at=? WHERE id=? AND status='pending'",
          Date.now(),
          id,
        ).changes
        this.resume(r)
        if (count)
          this.s.event(r.workspaceId, 'approval.expired', '审批已失效，未授予权限。', r.taskId, r.id)
      })
    } catch (error) {
      this.onFault(error)
    } finally {
      this.finish(id, false)
    }
  }
  decide(w: string, id: string, body: z.infer<typeof decide>) {
    const s = this.s
    const result = s.command(w, 'decide/' + id, body, () => {
      const r = s.job(w, body.runId),
        entry = this.pending.get(id)
      ensure(entry && entry.run === r.id && r.status === 'waiting_approval', '审批已失效。')
      const ok = body.decision === 'approve',
        now = Date.now()
      const count = s.run(
        "UPDATE approvals SET status=?,resolved_at=? WHERE id=? AND run_id=? AND connection_epoch=? AND status='pending' AND expires_at>?",
        ok ? 'approved' : 'declined',
        now,
        id,
        r.id,
        entry.epoch,
        now,
      ).changes
      ensure(count === 1, '审批已过期。')
      this.resume(r)
      s.event(w, 'approval.resolved', ok ? '已同意本次操作。' : '已拒绝本次操作。', r.taskId, r.id)
      return { id }
    })
    if (!result.replay) this.finish(id, body.decision === 'approve')
    return result.data
  }
  async execute(r: DbRun, prompt: string): Promise<Response> {
    const s = this.s,
      w = r.workspaceId
    const handle = this.start({
      cwd: workDir(s, r),
      prompt,
      write: r.mode === 'write',
      onIdentity: (thread, turn) => {
        s.transaction(() => {
          s.run(
            'UPDATE runs SET provider_thread_id=?,provider_turn_id=coalesce(?,provider_turn_id) WHERE id=?',
            thread,
            turn ?? null,
            r.id,
          )
          s.event(
            w,
            turn ? 'model.started' : 'model.connected',
            turn ? 'Codex 开始处理请求。' : '已连接独立会话。',
            r.taskId,
            r.id,
          )
        })
      },
      onMessage: (message) => s.transaction(() => s.event(w, 'model.message', message, r.taskId, r.id)),
      onApproval: (request) => this.request(r, request),
      onApprovalClosed: (id) => this.expire(r, id),
    })
    this.handles.set(r.id, handle)
    try {
      return await handle.result
    } finally {
      for (const [id, item] of this.pending) if (item.run === r.id) this.expire(r, id)
      this.handles.delete(r.id)
      handle.dispose()
    }
  }
  async steer(w: string, id: string, body: { commandId: string; text: string }) {
    const s = this.s
    const res = s.command(w, 'steer/' + id, body, () => {
      const r = s.job(w, id)
      ensure(
        r.status === 'running' && r.providerTurnId && this.handles.has(id),
        '当前运行不支持追加或尚未就绪。',
      )
      s.event(w, 'steer.requested', '请求追加 · ' + body.text, r.taskId, id)
      return { id, outcome: 'pending' as string }
    })
    if (res.replay) {
      ensure(
        res.data.outcome === 'sent',
        res.data.outcome === 'pending' ? '尚未确认追加结果。' : '当前轮次已结束或追加失败。',
      )
    } else {
      const r = s.job(w, id)
      try {
        await this.handles.get(id)!.steer(body.text)
        s.transaction(() => {
          s.run(
            'UPDATE commands SET result_json=? WHERE command_id=?',
            JSON.stringify({ id, outcome: 'sent' }),
            body.commandId,
          )
          s.event(w, 'steer.sent', '补充要求已送达。', r.taskId, id)
        })
      } catch {
        s.transaction(() => {
          s.run(
            'UPDATE commands SET result_json=? WHERE command_id=?',
            JSON.stringify({ id, outcome: 'failed' }),
            body.commandId,
          )
          s.event(w, 'steer.expired', '追加要求未送达或轮次已结束。', r.taskId, id)
        })
        throw new Problem('当前轮次已结束或追加失败。')
      }
    }
    return { id }
  }
  async lookup(w: string, id: string, body: z.infer<typeof resolveUnknown>): Promise<Response> {
    const r = this.s.job(w, id)
    ensure(r.status === 'unknown', '运行已核对。')
    if (body.action === 'release') {
      ensure(body.confirmed, '请先确认外部进程已结束。')
      return { status: 'interrupted', text: '已人工确认进程结束，保留原副本以便检查。' }
    }
    ensure(r.providerThreadId && r.providerTurnId, '没有可核对的会话编号。请检查执行现场。')
    return inspectTurn(workDir(this.s, r), r.providerThreadId, r.providerTurnId)
  }
  async interrupt(r: DbRun) {
    for (const [id, p] of this.pending) if (p.run === r.id) this.expire(r, id)
    const handle = this.handles.get(r.id)
    if (handle)
      try {
        await handle.interrupt()
      } catch {
        handle.dispose()
      }
  }
  close() {
    for (const handle of this.handles.values()) handle.dispose()
  }
}
