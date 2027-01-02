import type { GoalPlan } from '../../../packages/shared/goals.js'
import type { GoalScope } from './goal-plan.js'
import { Vault } from './evidence.js'
import { webRepair } from './web-repair.js'
import { managed, checkGoalCall, goalBinding } from './goal-budget.js'
import { isStopped, requireRunning, requireSettledWorkspace } from './emergency.js'
import { startIsolated, getIsolation } from './isolation.js'
import { startProvider } from '../providers/cli.js'
import { prepareCall } from './meter.js'
import type { StaffProfile } from '../../../packages/shared/staff.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import { activityRecorder, Monitors, publicNotice } from './monitor.js'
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
  readonly monitors = new Monitors()
  onFault: (err: unknown) => void = () => this.close()
  readonly handles = new Map<string, Handle>()
  private pending = new Map<
    string,
    { resolve: (approved: boolean) => void; run: string; epoch: string; timer: NodeJS.Timeout }
  >()
  constructor(
    readonly s: Store,
    readonly start: typeof startCodex = (o) =>
      o.provider && o.provider !== 'codex' ? startProvider(o) : startCodex(o),
  ) {}
  private request(r: DbRun, request: Approval) {
    const { id, connectionEpoch, requestId, kind, summary, expiresAt } = request
    const s = this.s,
      w = r.workspaceId
    if (
      isStopped(s) ||
      !['running', 'waiting_approval'].includes(s.job(w, r.id).status) ||
      Date.now() >= expiresAt
    )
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
      requireRunning(s)
      const r = s.job(w, body.runId),
        entry = this.pending.get(id)
      ensure(entry && entry.run === r.id && r.status === 'waiting_approval', '审批已失效。')
      const ok = body.decision === 'approve',
        now = Date.now()
      if (ok) checkGoalCall(s, r)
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
  async execute(
    r: DbRun,
    prompt: string,
    staff: StaffProfile,
    assertOwned?: (cwd: string) => Promise<void>,
    general?: { cwd: string; check: () => void },
  ): Promise<Response> {
    const s = this.s,
      w = r.workspaceId
    const generation = requireRunning(s)
    ensure((r.mode === 'general') === !!general, '任务类型与执行环境不匹配。')
    const policy = getIsolation(s, w)
    const resuming = s.one('SELECT 1 FROM model_runs WHERE run_id=? AND resume=1', r.id)
    let resume: Parameters<typeof startCodex>[0]['resume']
    if (resuming) {
      ensure(
        staff.provider === 'codex' && policy.ai === 'local',
        '容器隔离或当前执行器不支持恢复原生对话。',
      )
      const last = s.one<{ threadId: string }>(
        `SELECT p.provider_thread_id thread_id FROM runs p JOIN model_runs m ON p.id=m.run_id
          WHERE p.workspace_id=? AND p.task_id=? AND p.employee_id=? AND p.mode=? AND p.base=? AND coalesce(p.root_id,p.read_root_id)=? AND p.status='completed'
            AND m.provider='codex' AND m.profile_version=? AND m.model=? AND p.provider_thread_id IS NOT NULL ORDER BY p.rowid DESC LIMIT 1`,
        w,
        r.taskId,
        r.employeeId,
        r.mode,
        r.base,
        r.rootId ?? r.readRootId,
        staff.version,
        staff.model,
      )
      ensure(last, '没有同一员工、权限、模型和基线的 Codex 会话，请关闭恢复原生对话后重试。')
      const sums = s.need<{ input: number; output: number; cached: number }>(
        `SELECT sum(m.input) input,sum(m.output) output,sum(m.cached) cached FROM runs p JOIN model_runs m ON p.id=m.run_id WHERE p.workspace_id=? AND p.provider_thread_id=?`,
        w,
        last.threadId,
      )
      resume = { ...last, ...sums }
    }
    const meter = prepareCall(s, r, staff)
    const activity = activityRecorder(s, r)
    let closed = false
    let requested = false
    let messages = 0
    const binding = goalBinding(s, r.id)
    let engineering: Parameters<typeof startCodex>[0]['engineering']
    const project = binding && (JSON.parse(binding.scopeJson) as GoalScope).project.engineering
    if (binding && project) {
      const plan: GoalPlan = JSON.parse(binding.planJson)
      const step = plan.nodes.find((n) => n.key === binding.nodeKey)
      const versions = s.all<{ filesJson: string; revisionId: string; purpose: string }>(
        `SELECT v.files_json,i.revision_id,i.purpose FROM revisions v JOIN run_inputs i ON i.revision_id=v.id WHERE i.run_id=? ORDER BY i.rowid`,
        r.id,
      )
      const changed = [...new Set(versions.flatMap((v) => JSON.parse(v.filesJson) as string[]))]
      const integrated =
        versions.length > 1 &&
        r.mode === 'write' &&
        !!s.one('SELECT 1 FROM integration_versions WHERE run_id=?', r.id)
      // Re-derive any tighter scope from the signed input before the model
      // call, even if this queued repair survived a process restart.
      const seed = versions.find((v) => v.purpose === 'rework')
      const repair =
        project.web && seed && r.mode === 'write'
          ? webRepair(
              project.web,
              new Vault(s).failedChecks(w, s.task(w, r.taskId), seed.revisionId),
              changed,
            )
          : undefined
      ensure(!repair || !step?.writeScope || step.writeScope === repair.scope, '返工超出已授权范围。')
      engineering = {
        changed,
        integrated,
        review: !!step?.review,
        reviewNote: step?.review
          ? [plan.continuation?.note, project.web && r.instruction].filter(Boolean).join('\n') || undefined
          : undefined,
        writeScope: step?.writeScope ?? repair?.scope,
        writePaths: step?.writePaths,
        repairPaths: repair?.paths,
      }
    }
    const options: Parameters<typeof startCodex>[0] = {
      ...(engineering ? { engineering } : {}),
      resume,
      provider: staff.provider,
      model: staff.model,
      tools: staff.tools,
      onDispatch: () => {
        requireRunning(s, generation)
        if (r.rootId) requireSettledWorkspace(s, r.rootId)
        general?.check()
        meter.start()
      },
      onUsage: (usage) => {
        if (closed) return
        if (meter.record(usage) && !requested) {
          requested = true
          queueMicrotask(() => {
            const run = this.handles.get(r.id)
            if (!run || isStopped(s)) return
            s.transaction(() => s.event(w, 'budget.stop', '已达到用量阈值，正在请求停止。', r.taskId, r.id))
            void run.interrupt().catch(() => {})
          })
        }
      },
      cwd: general?.cwd ?? workDir(s, r),
      textOnly: !!general,
      assertOwned,
      prompt,
      write: r.mode === 'write',
      onScreen: (frame) => {
        if (!closed) this.monitors.push(r.id, frame)
      },
      onActivity: (event) => {
        if (!closed) activity(event)
      },
      onIdentity: (thread, turn) => {
        // Injected adapters can report a confirmed turn without an earlier dispatch hook.
        if (turn) meter.start()
        s.transaction(() => {
          // Isolated Codex sessions are ephemeral and must never be resumed as local sessions.
          if (!general && policy.ai !== 'container')
            s.run(
              'UPDATE runs SET provider_thread_id=?,provider_turn_id=coalesce(?,provider_turn_id) WHERE id=?',
              thread,
              turn ?? null,
              r.id,
            )
          s.event(
            w,
            turn ? 'model.started' : 'model.connected',
            turn ? providerLabel[staff.provider] + ' 开始处理请求。' : '已连接独立会话。',
            r.taskId,
            r.id,
          )
        })
      },
      onMessage: (message) => {
        if (!closed && publicNotice(message) && messages++ < 16)
          s.transaction(() => s.event(w, 'model.message', message, r.taskId, r.id))
      },
      onApproval: (request) =>
        general || (request.kind === 'command' && !staff.tools.includes('shell'))
          ? Promise.resolve(false)
          : this.request(r, request),
      onApprovalClosed: (id) => this.expire(r, id),
    }
    let handle: Handle | undefined
    try {
      handle = policy.ai === 'container' ? startIsolated(options, policy, this.start) : this.start(options)
      this.handles.set(r.id, handle)
      const response = await handle.result
      if (general && requested && response.status === 'completed')
        return { status: 'interrupted', text: '已达到用量阈值，本轮结果未交付。' }
      return response
    } catch (error) {
      if (general && s.one('SELECT 1 FROM model_runs WHERE run_id=? AND began_at IS NOT NULL', r.id))
        return { status: 'unknown', text: '文字任务已派发但未收到回执，请核对本次运行。' }
      // A disconnected executor has not confirmed that the requested stop
      // took effect. Keep the run and its workspace under manual review.
      if (
        !isStopped(s) &&
        !(
          s.job(w, r.id).status === 'cancelling' &&
          s.one('SELECT 1 FROM model_runs WHERE run_id=? AND began_at IS NOT NULL', r.id)
        )
      )
        throw error
      return { status: 'unknown', text: '停止时失去执行器回执，请核对本次运行。' }
    } finally {
      closed = true
      for (const [id, item] of this.pending) if (item.run === r.id) this.expire(r, id)
      this.handles.delete(r.id)
      handle?.dispose()
    }
  }
  async steer(w: string, id: string, body: { commandId: string; text: string }) {
    const s = this.s
    const res = s.command(w, 'steer/' + id, body, () => {
      requireRunning(s)
      const r = s.job(w, id)
      ensure(r.mode !== 'general', '通用任务执行中不能变更已确认的要求。')
      ensure(!managed(s, r.taskId), '目标执行期间不能追加指令。')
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
  emergencyStop() {
    // Pending approval records are already expired by the stop transaction.
    // Reject the live promises before asking each executor to interrupt.
    for (const id of this.pending.keys()) this.finish(id, false)
    for (const [id, handle] of this.handles) {
      const lost = () => {
        if (this.handles.get(id) !== handle) return
        try {
          handle.dispose()
        } catch (error) {
          this.onFault(error)
        }
      }
      try {
        void handle.interrupt().catch(lost)
      } catch {
        lost()
      }
    }
  }
  close() {
    for (const handle of this.handles.values()) handle.dispose()
  }
}
