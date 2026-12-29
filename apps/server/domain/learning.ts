import type { z } from 'zod'
import type {
  LearningState,
  LearningStatus,
  LearningUse,
  LearningAction,
  proposeLearning,
  decideLearning,
  trialLearning,
} from '../../../packages/shared/learning.js'
import { ensure, redact, uid, type DbRun } from '../store/index.js'
import type { Vault } from './evidence.js'
import type { Offices } from './offices.js'
import {
  eligible,
  learningScope,
  observe,
  planDigest,
  review,
  type LearningPlan,
} from './learning-review.js'

type Proposal = {
  id: string
  workspaceId: string
  rootId: string
  planJson: string
  digest: string
  status: LearningStatus
  createdAt: number
  version: number
  expiresAt: number | null
  useLimit: number
  afterRun: number
}
type Decision = z.infer<typeof decideLearning> | z.infer<typeof trialLearning>
const day = 86400000
const open = "('proposed','trial','ready','adopted')"
const active = "('trial','adopted')"
const changed = '策略、证据或授权状态已改变，请重新核对。'

export class LearningEngine {
  private timer?: NodeJS.Timeout
  constructor(
    readonly offices: Offices,
    readonly vault: Vault,
  ) {}
  private get s() {
    return this.offices.store
  }
  private event(p: Proposal, message: string, commandId?: string) {
    this.s.run(
      'INSERT INTO learning_events(proposal_id,at,message,command_id) VALUES(?,?,?,?)',
      p.id,
      Date.now(),
      message,
      commandId ?? null,
    )
    // Workspace snapshots and SSE are also visible to members and remote
    // sessions. Keep approval reasons and observations in the owner audit.
    this.s.event(p.workspaceId, 'learning.changed', '策略记录已更新。')
  }
  private move(
    p: Proposal,
    status: LearningStatus,
    message: string,
    commandId?: string,
    limit = p.useLimit,
  ) {
    const launch = status === 'trial' || status === 'adopted'
    if (launch) ensure(p.expiresAt && Date.now() < p.expiresAt, changed)
    const until = launch || status === 'ready' ? Date.now() + (status === 'adopted' ? 7 : 1) * day : null
    this.s.run(
      `UPDATE learning_proposals SET status=?,version=version+1,expires_at=?,use_limit=?,
        after_run=CASE WHEN ? THEN (SELECT coalesce(max(rowid),0) FROM runs) ELSE after_run END
        WHERE id=?`,
      status,
      until,
      limit,
      Number(launch),
      p.id,
    )
    if (status === 'rolled_back')
      this.s.run(
        "UPDATE learning_uses SET outcome='invalid' WHERE proposal_id=? AND outcome='pending'",
        p.id,
      )
    this.event(p, message, commandId)
  }
  private uses(id: string) {
    return this.s.all<LearningUse & { receipt: string | null }>(
      'SELECT run_id,task_id,phase,outcome,at,receipt FROM learning_uses WHERE proposal_id=? ORDER BY rowid',
      id,
    )
  }
  list(w: string): LearningState {
    this.s.office(w)
    const roots: LearningState['roots'] = []
    for (const { id } of this.s.all<{ id: string }>(
      'SELECT id FROM workspace_roots WHERE workspace_id=?',
      w,
    )) {
      try {
        const { root } = eligible(this.offices, w, id)
        roots.push({ id, label: root.label, sample: !!root.sample })
      } catch {
        /* Unavailable roots retain read-only proposal history. */
      }
    }
    const proposals = this.s.all<Proposal>(
      `SELECT * FROM learning_proposals WHERE workspace_id=?
      ORDER BY status IN ${open} DESC,rowid DESC`,
      w,
    )
    return {
      roots,
      proposals: proposals.map((p) => {
        const { evidence, evaluation } = JSON.parse(p.planJson) as LearningPlan
        return {
          id: p.id,
          rootId: p.rootId,
          status: p.status,
          version: p.version,
          createdAt: p.createdAt,
          digest: p.digest,
          evidence,
          evaluation,
          limit: p.useLimit,
          expiresAt: p.expiresAt,
          uses: this.uses(p.id),
          events: this.s.all<{ at: number; message: string }>(
            'SELECT at,message FROM learning_events WHERE proposal_id=? ORDER BY id',
            p.id,
          ),
        }
      }),
    }
  }
  propose(w: string, body: z.infer<typeof proposeLearning>) {
    this.expire()
    const result = this.s.command(w, 'learning.propose', body, () => {
      const root = body.rootId
      const scope = learningScope(this.offices, w, root)
      ensure(
        !this.s.one(`SELECT 1 FROM learning_proposals WHERE root_id=? AND status IN ${open}`, root),
        '请先处理该项目现有提议。',
      )
      const plan = review(this.vault, scope)
      const id = uid(),
        json = JSON.stringify(plan),
        now = Date.now()
      const p = this.s.need<Proposal>(
        `INSERT INTO learning_proposals(id,workspace_id,root_id,plan_json,digest,status,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?) RETURNING *`,
        id,
        w,
        root,
        json,
        planDigest(id, json),
        plan.evaluation.passed ? 'proposed' : 'blocked',
        now,
        plan.evaluation.passed ? now + day : null,
      )
      this.event(p, '离线评测 · ' + plan.evaluation.reason, body.commandId)
      return { id }
    })
    this.schedule()
    return result.data
  }

  private check(p: Proposal) {
    ensure(p.expiresAt && Date.now() < p.expiresAt && planDigest(p.id, p.planJson) === p.digest, changed)
    const plan: LearningPlan = JSON.parse(p.planJson)
    const scope = learningScope(this.offices, p.workspaceId, p.rootId)
    ensure(plan.evaluation.passed && JSON.stringify(scope) === JSON.stringify(plan.scope), changed)
    if (p.status === 'proposed') {
      ensure(JSON.stringify(review(this.vault, scope)) === p.planJson, changed)
    } else {
      // Once a trial starts, recheck the exact approved evidence, not a
      // sliding window that can inadvertently admit a different cohort.
      for (const row of plan.evidence) {
        const actual = observe(this.vault, scope, row.taskId, row.suiteId, false)
        ensure(actual.receipt === row.digest && actual.outcome === row.outcome, changed)
      }
      for (const use of this.uses(p.id)) {
        if (use.outcome === 'pending') continue
        const actual = observe(this.vault, scope, use.taskId, use.runId, true)
        ensure(
          actual.receipt === use.receipt &&
            actual.outcome === use.outcome &&
            actual.outcome !== 'regressed',
          changed,
        )
      }
    }
    ensure(Date.now() < p.expiresAt, changed)
    return scope
  }
  decide(w: string, id: string, action: LearningAction, body: Decision) {
    this.expire()
    const result = this.s.command(w, 'learning.' + action + '/' + id, body, () => {
      const p = this.s.need<Proposal>(
        'SELECT * FROM learning_proposals WHERE workspace_id=? AND id=?',
        w,
        id,
      )
      ensure(body.confirmed && p.version === body.expectedVersion && p.digest === body.digest, changed)
      const reason = ' · ' + redact(body.reason).slice(0, 240)
      if (action === 'reject') {
        ensure(p.status === 'proposed', changed)
        this.move(p, 'rejected', '所有者拒绝提议' + reason, body.commandId)
      } else if (action === 'rollback') {
        ensure(['trial', 'ready', 'adopted'].includes(p.status), changed)
        this.move(p, 'rolled_back', '所有者撤回，后续恢复默认顺序' + reason, body.commandId)
      } else {
        this.check(p)
        if (action === 'trial') {
          ensure(
            p.status === 'proposed' &&
              'limit' in body &&
              Number.isInteger(body.limit) &&
              body.limit >= 1 &&
              body.limit <= 3,
            changed,
          )
          this.move(
            p,
            'trial',
            '所有者批准 24 小时内试用 ' + body.limit + ' 次' + reason,
            body.commandId,
            body.limit,
          )
        } else {
          ensure(action === 'adopt' && p.status === 'ready', changed)
          const uses = this.uses(id)
          ensure(
            uses.length === p.useLimit &&
              uses.every((u) => u.phase === 'trial' && u.outcome !== 'pending') &&
              uses.some((u) => u.outcome === 'improved'),
            changed,
          )
          this.move(p, 'adopted', '所有者批准 7 天内使用至多 10 次' + reason, body.commandId, 10)
        }
      }
      return { id }
    })
    this.schedule()
    return result.data
  }

  // Reserve only after materialization, immediately before the host starts
  // the checks. Never change an older dispatch, a recheck or a rework.
  reserve(r: DbRun, source: DbRun) {
    const s = this.s
    if (s.version < 14 || !this.offices.backend.versions) return false
    return s.transaction(() => {
      const p = s.one<Proposal>(
        `SELECT * FROM learning_proposals WHERE workspace_id=? AND root_id=? AND status IN ${active}`,
        r.workspaceId,
        source.rootId!,
      )
      if (!p) return false
      try {
        this.check(p)
      } catch {
        this.move(p, 'rolled_back', '配置、证据或授权已变，恢复默认顺序。')
        return false
      }
      const uses = this.uses(p.id)
      if (
        uses.some((u) => u.outcome === 'pending' || u.taskId === r.taskId) ||
        uses.filter((u) => u.phase === p.status).length >= p.useLimit
      )
        return false
      if (
        !s.one(
          `SELECT 1 FROM runs source WHERE source.id=? AND source.rowid>?
        AND NOT EXISTS(SELECT 1 FROM runs prior WHERE prior.task_id=source.task_id
          AND prior.kind IN ('implementation','verification') AND prior.id<>source.id AND prior.attempt<?)`,
          source.id,
          p.afterRun,
          r.attempt,
        )
      )
        return false
      s.run(
        'INSERT INTO learning_uses(run_id,proposal_id,task_id,phase,at) VALUES(?,?,?,?,?)',
        r.id,
        p.id,
        r.taskId,
        p.status,
        Date.now(),
      )
      this.event(p, '手机端优先 · 已保留一次完整双端检查 · ' + r.id)
      return true
    })
  }
  // A use only counts with an independent, complete report. Failure to
  // validate the observation revokes the strategy, never the project's gate.
  finish(r: DbRun, ok: boolean) {
    const s = this.s
    if (s.version < 14 || !r.revisionId || (ok && r.mode !== 'report')) return
    const row = s.one<{ runId: string; proposalId: string }>(
      `SELECT u.run_id,u.proposal_id FROM learning_uses u
      JOIN runs v ON v.id=u.run_id WHERE u.task_id=? AND v.revision_id=? AND u.outcome='pending'`,
      r.taskId,
      r.revisionId,
    )
    if (!row) return
    const p = s.need<Proposal>('SELECT * FROM learning_proposals WHERE id=?', row.proposalId)
    let result
    try {
      ensure(ok && r.mode === 'report', changed)
      result = observe(this.vault, this.check(p), r.taskId, row.runId, true)
    } catch {
      this.move(p, 'rolled_back', '运行中断、证据无效或授权过期，恢复默认顺序。')
      return
    }
    const { outcome, receipt } = result
    s.run('UPDATE learning_uses SET outcome=?,receipt=? WHERE run_id=?', outcome, receipt, row.runId)
    if (outcome === 'regressed') {
      this.move(p, 'rolled_back', '首次失败推迟，自动恢复默认顺序。')
      return
    }
    const runs = this.uses(p.id).filter((u) => u.phase === p.status)
    this.event(
      p,
      outcome === 'improved' ? '完整复验 · 首次失败提前。' : '完整复验 · 首次失败位置不变或全部通过。',
    )
    if (runs.length === p.useLimit) {
      if (p.status === 'trial' && runs.some((u) => u.outcome === 'improved'))
        this.move(p, 'ready', '试用已结束，已恢复默认顺序。采纳需重新批准。')
      else this.move(p, 'completed', '限次使用结束，已恢复默认顺序。')
    }
  }
  suspend(reason: string, all = false) {
    if (this.s.version < 14) return
    for (const p of this.s.all<Proposal>(
      `SELECT * FROM learning_proposals WHERE status IN ${all ? open : active}`,
    ))
      this.move(p, 'rolled_back', reason)
  }
  private expire() {
    if (
      !this.s.one(`SELECT 1 FROM learning_proposals WHERE status IN ${open} AND expires_at<=?`, Date.now())
    )
      return
    this.s.transaction(() => {
      for (const p of this.s.all<Proposal>(
        `SELECT * FROM learning_proposals WHERE status IN ${open} AND expires_at<=?`,
        Date.now(),
      ))
        this.move(p, 'rolled_back', '授权或提议已过期，保留默认顺序。')
    })
  }
  schedule() {
    if (this.s.version < 14) return
    this.close()
    const { next } = this.s.need<{ next: number | null }>(
      `SELECT min(expires_at) AS next FROM learning_proposals WHERE status IN ${open}`,
    )
    if (next !== null)
      this.timer = setTimeout(
        () => {
          this.expire()
          this.schedule()
        },
        Math.max(1, Math.min(day, next - Date.now())),
      ).unref()
  }
  close() {
    clearTimeout(this.timer)
  }
}
