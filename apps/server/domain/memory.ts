import type { z } from 'zod'
import {
  noteLimit,
  type Note,
  type createNote,
  type updateNote,
  type deleteNote,
} from '../../../packages/shared/memory.js'
import { Store, ensure, uid } from '../store/index.js'

/** Manual notes belong to one project and optionally one employee.
 * The HTTP command transaction covers the write, generic event and replay ID.
 * Note bodies never enter command results, event payloads or error messages.
 */
export class Memory {
  constructor(private readonly store: Store) {}

  list(w: string): Note[] {
    this.store.office(w)
    // A verified v1/v2 database may be serving history after an upgrade failed.
    if (this.store.version < 3) return []
    return this.store.all<Note>(
      'SELECT id, employee_id, version, content, updated_at FROM notes WHERE workspace_id=? ORDER BY updated_at DESC, rowid DESC',
      w,
    )
  }

  private writable(w: string) {
    ensure(!this.store.readOnly && this.store.version >= 3, '当前数据库仅支持查看。', 503)
    ensure(this.store.office(w).status !== 'archived', '办公室已归档，请先恢复再编辑记忆。')
    ensure(this.store.db.isTransaction, '记录变更需要在命令事务内完成。')
  }

  private current(w: string, id: string, version: number) {
    this.writable(w)
    const row = this.store.need<{ version: number }>(
      'SELECT version FROM notes WHERE workspace_id=? AND id=?',
      w,
      id,
    )
    ensure(row.version === version, '这条记忆已更新，请刷新后重试。')
  }

  create(w: string, body: z.infer<typeof createNote>) {
    this.writable(w)
    if (body.employeeId !== null) {
      this.store.need('SELECT id FROM employees WHERE workspace_id=? AND id=?', w, body.employeeId)
    }
    const { total } = this.store.need<{ total: number }>(
      'SELECT count(*) AS total FROM notes WHERE workspace_id=?',
      w,
    )
    ensure(total < noteLimit, '每间办公室最多保存 ' + noteLimit + ' 条记忆。请先删除不再需要的记录。')
    const id = uid()
    this.store.run(
      'INSERT INTO notes(id,workspace_id,employee_id,content) VALUES(?,?,?,?)',
      id,
      w,
      body.employeeId,
      body.content,
    )
    this.store.event(w, 'note.created', '已新增一条记忆。')
    return { id }
  }

  update(w: string, id: string, body: z.infer<typeof updateNote>) {
    this.current(w, id, body.expectedVersion)
    const result = this.store.run(
      'UPDATE notes SET content=?,version=version+1,updated_at=max(updated_at+1,?) WHERE workspace_id=? AND id=? AND version=?',
      body.content,
      Date.now(),
      w,
      id,
      body.expectedVersion,
    )
    ensure(result.changes === 1, '这条记忆已更新，请刷新后重试。')
    this.store.event(w, 'note.updated', '已更新一条记忆。')
    return { id }
  }

  remove(w: string, id: string, body: z.infer<typeof deleteNote>) {
    this.current(w, id, body.expectedVersion)
    const result = this.store.run(
      'DELETE FROM notes WHERE workspace_id=? AND id=? AND version=?',
      w,
      id,
      body.expectedVersion,
    )
    ensure(result.changes === 1, '这条记忆已更新，请刷新后重试。')
    this.store.event(w, 'note.deleted', '已删除一条记忆。')
    return { id }
  }
}
