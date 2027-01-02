import { syncSpaces } from './space.js'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, statSync, lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import { openStudio, lockInstance } from './database.js'
import type { OfficeEvent, Office, Task, Run, Revision } from '../../../packages/shared/index.js'

export class Problem extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message)
  }
}
export function ensure(value: unknown, message: string, status = 409): asserts value {
  if (!value) throw new Problem(message, status)
}
export const uid = () => randomUUID()
export const sha = (content: Buffer | string) => createHash('sha256').update(content).digest('hex')
export const redact = (s: string) =>
  s
    .replace(/(?:\x1b\[[\d;]*[A-Za-z]|[\u0000-\u0008\u000b-\u001f])/g, '')
    .replace(/(bearer\s+|(?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s,]+/gi, '$1•••')
    .replace(/\b(?:sk-|gh[pousr]_)[\w-]{10,}/g, '•••')
    .replace(/\/(Users|home)\/[^\s\x60]+/g, '[本地路径]')
    .slice(0, 16000)
const mapped = <T>(row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
      value,
    ]),
  ) as T
export type DbTask = Task & { workspaceId: string; acceptanceJson: string }
export type DbRun = Run & {
  workspaceId: string
  readRootId: string | null
  base: string
  followup: string | null
  sampleFix: number
  providerThreadId: string | null
  providerTurnId: string | null
}
export type DbRevision = Revision & { patchRef: string | null; filesJson: string }
export const activeSql = "('queued','starting','running','waiting_approval','cancelling','unknown')"
export const eventSql =
  "SELECT seq, type, workspace_id, task_id, run_id, version, created_at,json_extract(payload_json,'$.message') message FROM events"

export class Store {
  readonly db: DatabaseSync
  readonly readOnly: boolean
  readonly version: number
  readonly data: string
  private lock: DatabaseSync
  private pending: OfficeEvent[] | null = null
  listeners = new Set<(e: OfficeEvent) => void>()
  constructor(dir: string, managed = false) {
    ensure(resolve(dir) !== '/', '请选择独立的数据目录')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stat = statSync(dir)
    ensure(
      !lstatSync(dir).isSymbolicLink() &&
        !(stat.mode & 0o077) &&
        (!process.getuid || stat.uid === process.getuid()),
      '数据目录需要由当前用户独占，请选择新目录或将其设为 700。',
    )
    this.data = realpathSync(dir)
    this.lock = lockInstance(this.data, managed)
    try {
      const store = openStudio(this.data, managed)
      this.db = store.db
      this.readOnly = store.readOnly
      this.version = store.version
    } catch (error) {
      this.lock.close()
      throw error
    }
  }
  close() {
    this.listeners.clear()
    this.db.close()
    this.lock.close()
  }
  run(sql: string, ...args: SQLInputValue[]) {
    ensure(!this.readOnly, '数据库升级未完成。当前仅可查看记录。', 503)
    return this.db.prepare(sql).run(...args)
  }
  one<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    const row = this.db.prepare(sql).get(...args)
    return row ? mapped<T>(row) : undefined
  }
  all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.db
      .prepare(sql)
      .all(...args)
      .map((row) => mapped<T>(row))
  }
  need<T>(sql: string, ...args: SQLInputValue[]): T {
    const row = this.one<T>(sql, ...args)
    ensure(row, '记录不存在或不属于当前办公室。', 404)
    return row
  }
  office(w: string) {
    return this.need<Office>('SELECT * FROM workspaces WHERE id=?', w)
  }
  get visibleTasks() {
    return this.version >= 4
      ? ' AND NOT EXISTS (SELECT 1 FROM task_board b WHERE b.task_id=tasks.id AND b.deleted_at IS NOT NULL)'
      : ''
  }
  task(w: string, t: string) {
    return this.need<DbTask>('SELECT * FROM tasks WHERE workspace_id=? AND id=?' + this.visibleTasks, w, t)
  }
  job(w: string, id: string) {
    return this.need<DbRun>('SELECT * FROM runs WHERE workspace_id=? AND id=?', w, id)
  }
  revision(taskId: string, id: string) {
    return this.need<DbRevision>('SELECT * FROM revisions WHERE task_id=? AND id=?', taskId, id)
  }
  transaction<T>(fn: () => T): T {
    ensure(!this.readOnly, '数据库升级未完成。当前仅可查看记录。', 503)
    ensure(!this.pending, '内部事务冲突')
    this.db.exec('BEGIN IMMEDIATE')
    this.pending = []
    let value: T
    try {
      value = fn()
      ensure(!(value instanceof Promise), '事务中出现异步操作')
      syncSpaces(this, this.pending)
      this.db.exec('COMMIT')
    } catch (e) {
      this.pending = null
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw e
    }
    const events = this.pending
    this.pending = null
    for (const e of events)
      for (const notify of this.listeners) {
        try {
          notify(e)
        } catch {
          this.listeners.delete(notify)
        }
      }
    return value
  }
  event(w: string, type: string, message: string, taskId?: string, runId?: string) {
    ensure(this.pending, '事件需要在事务中写入。')
    const t = taskId
      ? this.need<{ id: string; version: number }>(
          'SELECT id,version FROM tasks WHERE workspace_id=? AND id=?',
          w,
          taskId,
        )
      : null
    const seq = this.run(
      'INSERT INTO events (workspace_id,type,task_id,run_id,version,payload_json) VALUES (?,?,?,?,?,?)',
      w,
      type,
      t?.id ?? null,
      runId ?? null,
      t?.version ?? null,
      JSON.stringify({ message: redact(message).slice(0, 480) }),
    ).lastInsertRowid
    this.pending.push(this.need<OfficeEvent>(eventSql + ' WHERE seq=?', seq))
  }
  replay<T>(w: string, name: string, body: { commandId: string }): T | undefined {
    const prior = this.one<{ requestDigest: string; resultJson: string }>(
      'SELECT request_digest,result_json FROM commands WHERE command_id=?',
      body.commandId,
    )
    if (!prior) return
    ensure(prior.requestDigest === sha(JSON.stringify([w, name, body])), '请求编号已用于其他操作。')
    return JSON.parse(prior.resultJson) as T
  }
  command<T>(
    w: string | undefined,
    name: string,
    body: { commandId: string },
    fn: () => T,
  ): { data: T; replay: boolean } {
    const digest = sha(JSON.stringify([w ?? null, name, body]))
    return this.transaction(() => {
      const prior = this.one<{ requestDigest: string; resultJson: string }>(
        'SELECT request_digest,result_json FROM commands WHERE command_id=?',
        body.commandId,
      )
      if (prior) {
        ensure(prior.requestDigest === digest, '请求编号已用于其他操作。')
        return { data: JSON.parse(prior.resultJson) as T, replay: true }
      }
      const data = fn()
      const space = w ?? (data as { id: string }).id
      this.run(
        'INSERT INTO commands(command_id,workspace_id,name,request_digest,result_json) VALUES (?,?,?,?,?)',
        body.commandId,
        space,
        name,
        digest,
        JSON.stringify(data),
      )
      return { data, replay: false }
    })
  }
}
