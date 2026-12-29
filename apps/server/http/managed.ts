import type { FastifyReply } from 'fastify'
import { join } from 'node:path'
import { emergencyState } from '../domain/emergency.js'
import type { Scheduler } from '../domain/scheduler.js'
import { ensure } from '../store/index.js'
import { restorePending } from '../store/managed.js'

// A rehearsal starts closed. The only durable HTTP mutation is synchronous
// creation of an empty test office. A request admitted before a drain may
// finish, but must be accounted for until the response closes or flushes.
export class ManagedControl {
  private draining = true
  private readonly writes = new Set<FastifyReply>()
  private failed = 0

  constructor(private queue: Scheduler) {}

  status() {
    const s = this.queue.s
    const e = emergencyState(this.queue)
    const extra = s.need<{ pending: number; unknown: number }>(`SELECT
      (SELECT count(*) FROM schedules WHERE state='active')
      + (SELECT count(*) FROM goals WHERE status='running')
      + (SELECT count(*) FROM tasks WHERE status='active') pending,
      (SELECT count(*) FROM workspace_leases WHERE state<>'closed') unknown`)
    return {
      schema: s.version,
      draining: this.draining,
      pending: e.pending + extra.pending,
      unknown: e.unknown + e.gitUnconfirmed + extra.unknown + Number(restorePending(s.data)),
      stopped: e.stopped,
      active: this.writes.size,
      failed: this.failed,
      rss: process.memoryUsage.rss(),
    }
  }

  private idle() {
    const s = this.status()
    return !s.pending && !s.unknown && !s.stopped
  }

  async init() {
    const { offices, s } = this.queue
    ensure(!s.readOnly, '受管实例不允许只读降级。')
    // A previous interruption may have left jobs, previews or leases. Do
    // not let normal startup change these records, reconnect or replay them.
    if (!this.idle()) return
    const path = join(s.data, 'storefront')
    ensure(
      !s.one(
        'SELECT 1 FROM workspace_roots WHERE sample=0 OR root_path<>? OR access_mode<>?',
        path,
        'write',
      ) && !s.one('SELECT 1 FROM version_projects WHERE origin<>?', path),
      '演练数据含额外项目。',
    )
    await offices.init([])
    const physical = await offices.backend.inspect(path)
    const expected = s.need<{ initialId: string }>(
      'SELECT initial_id FROM version_projects WHERE origin=?',
      path,
    )
    ensure(physical.base === expected.initialId, '演练项目版本已变化。')
  }

  drain() {
    this.draining = true
  }
  resume() {
    ensure(!this.writes.size && this.idle(), '实例存在待处理活动。')
    this.draining = false
  }
  allow(method: string, path: string) {
    if (
      method === 'GET' &&
      ['/api/session', '/api/workspaces', '/api/workspaces/:workspaceId/state'].includes(path)
    )
      return
    if (method === 'POST' && (path === '/api/session' || path === '/api/workspaces')) return
    ensure(false, '演练环境不支持该操作。', 403)
  }
  admit(reply: FastifyReply) {
    ensure(!this.draining && this.idle(), '实例正在排空或等待核对。')
    this.writes.add(reply)
    const release = () => this.writes.delete(reply)
    reply.raw.once('finish', release)
    reply.raw.once('close', release)
  }
  beforeCommit(reply: FastifyReply) {
    ensure(this.writes.has(reply) && this.idle(), '请求已关闭或实例需要核对。')
  }
  record(status: number) {
    if (status >= 500) this.failed++
  }
}
