import { isStopped, requireRunning, requireSettledWorkspace } from './emergency.js'
import { getIsolation } from './isolation.js'
import { scheduleSchema, type TimerRow, type Schedule } from '../../../packages/shared/schedule.js'
import { projectConfig } from '../checkout/project.js'
import { ensure, uid, Problem } from '../store/index.js'
import { staffFor } from './staff.js'
import { checkBudget } from './meter.js'
import type { Scheduler } from './scheduler.js'

type Row = Omit<TimerRow, 'job'> & { job: string; workspaceId: string }
export class Timekeeper {
  private running?: Promise<void>
  private stopped = false
  private timer?: NodeJS.Timeout
  constructor(readonly queue: Scheduler) {}
  start() {
    if (this.queue.s.readOnly || this.timer) return
    this.timer = setInterval(() => {
      void this.tick().catch(() => console.warn('计划检查暂时失败，将自动重试。'))
    }, 5_000)
    this.timer.unref()
  }
  async close() {
    this.stopped = true
    clearInterval(this.timer)
    await this.running
  }
  list(w: string) {
    const s = this.queue.s
    s.office(w)
    if (s.version < 5) return []
    return s
      .all<Row>(
        "SELECT * FROM schedules WHERE workspace_id=? ORDER BY state='active' DESC,next_at DESC LIMIT 200",
        w,
      )
      .map((r) => ({ ...r, job: scheduleSchema.parse(JSON.parse(r.job)) }))
  }
  private check(w: string, job: Schedule) {
    const { s, offices } = this.queue
    requireRunning(s)
    ensure(s.office(w).status === 'active', '请先恢复办公室派单。')
    const root = offices.root(w, job.rootId, job.mode !== 'read')
    if (job.mode !== 'read') requireSettledWorkspace(s, root.id)
    const staff = staffFor(offices, w, job.employeeId)
    ensure(!staff.retiredAt && staff.version === job.profileVersion, '员工资料发生变更。')
    if (job.mode === 'sample') ensure(root.sample, '请使用内置样例。')
    else {
      ensure(offices.providers.includes(staff.provider), '所选模型当前不可用。')
      ensure(job.mode === 'read' || staff.tools.includes('write'), '没有写入副本的权限。')
      checkBudget(s, w, true)
    }
    if (job.mode === 'write') {
      const cfg = projectConfig(s, w, root.id)
      ensure(job.projectVersion === (cfg.enabled ? cfg.version : undefined), '项目验收配置已更改。')
    }
  }
  add(w: string, job: Schedule) {
    const { s } = this.queue
    this.check(w, job)
    ensure(job.at > Date.now(), '请设置将来的时间。')
    ensure(
      s.need<{ n: number }>("SELECT count(*) n FROM schedules WHERE workspace_id=? AND state='active'", w)
        .n < 40,
      '请先取消不再需要的计划。',
    )
    const id = uid()
    s.run(
      'INSERT INTO schedules(id,workspace_id,job,next_at) VALUES (?,?,?,?)',
      id,
      w,
      JSON.stringify({ ...job, policyVersion: getIsolation(s, w).version }),
      job.at,
    )
    s.event(w, 'schedule.created', '已安排「' + job.title + '」。')
    return { id }
  }
  cancel(w: string, id: string, expected: number) {
    const s = this.queue.s
    ensure(
      s.run(
        "UPDATE schedules SET state='cancelled',version=version+1 WHERE workspace_id=? AND id=? AND state='active' AND version=?",
        w,
        id,
        expected,
      ).changes === 1,
      '计划已发生变化，请刷新后重试。',
    )
    s.event(w, 'schedule.cancelled', '已取消后续计划，已派发的工单可以单独停止。')
    return { id }
  }
  tick(now = Date.now()) {
    if (!this.running)
      this.running = this.due(now).finally(() => {
        this.running = undefined
      })
    return this.running
  }
  private async due(now: number) {
    const { s, offices } = this.queue
    if (s.readOnly || this.stopped || isStopped(s)) return
    const rows = s.all<Row>(
      `SELECT d.* FROM schedules d JOIN workspaces w ON w.id=d.workspace_id WHERE d.state='active' AND d.next_at<=? AND w.status='active' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id=d.last_task AND t.status='active') ORDER BY d.next_at LIMIT 12`,
      now,
    )
    for (const row of rows) {
      if (this.stopped || isStopped(s)) return
      const w = row.workspaceId
      try {
        const job = scheduleSchema.parse(JSON.parse(row.job))
        ensure((job.policyVersion ?? 0) === getIsolation(s, w).version, '项目隔离设置已变更，请重新安排。')
        if (row.lastTask && s.one("SELECT 1 FROM tasks WHERE id=? AND status='active'", row.lastTask))
          continue
        const { info } = await offices.inspect(w, job.rootId, job.mode !== 'read')
        if (this.stopped || isStopped(s)) return
        s.transaction(() => {
          ensure(
            s.one(
              "SELECT 1 FROM schedules WHERE id=? AND version=? AND state='active'",
              row.id,
              row.version,
            ),
            '计划已取消。',
          )
          if (s.office(w).status !== 'active') return
          ensure(
            (job.policyVersion ?? 0) === getIsolation(s, w).version,
            '项目隔离设置已变更，请重新安排。',
          )
          ensure(job.expectedBase === info.base, '仓库基线已变更，请核对后重新安排。')
          this.check(w, job)
          const task = offices.newTask(w, job)
          const { id } = this.queue.dispatch(w, task.id, {
            employeeId: job.employeeId,
            mode: job.mode,
            rootId: job.rootId,
            commandId: uid(),
            expectedBase: info.base,
            expectedVersion: 0,
            profileVersion: job.profileVersion,
            projectVersion: job.projectVersion,
            confirmModel: job.mode !== 'sample',
            confirmWrite: job.mode !== 'read',
            sampleFix: job.mode === 'sample' ? true : undefined,
          })
          s.run('INSERT INTO scheduled_runs VALUES(?,?,?)', row.id, id, row.nextAt)
          const interval = job.every * 60000
          // Missed intervals coalesce into one run. Re-anchor to the original cadence.
          const next = interval
            ? row.nextAt + (Math.floor((now - row.nextAt) / interval) + 1) * interval
            : row.nextAt
          s.run(
            'UPDATE schedules SET count=count+1,version=version+1,last_task=?,next_at=?,state=? WHERE id=?',
            task.id,
            next,
            row.count + 1 >= job.limit ? 'finished' : 'active',
            row.id,
          )
          s.event(w, 'schedule.dispatched', '已按计划派单。', task.id, id)
        })
        this.queue.kick()
      } catch (e) {
        if (this.stopped || isStopped(s)) return
        s.transaction(() => {
          if (s.office(w).status !== 'active') return
          const reason = e instanceof Problem ? e.message : '无法读取仓库或准备派单，请检查项目。'
          if (
            s.run(
              "UPDATE schedules SET state='failed',reason=?,version=version+1 WHERE id=? AND state='active' AND version=?",
              reason,
              row.id,
              row.version,
            ).changes
          )
            s.event(w, 'schedule.failed', '计划暂停。' + reason)
        })
      }
    }
  }
}
