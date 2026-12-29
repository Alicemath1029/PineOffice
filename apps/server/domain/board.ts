import { generalTask } from './general.js'
import { managed } from './goal-budget.js'
import type { z } from 'zod'
import { activeSql, ensure } from '../store/index.js'
import type { Offices } from './offices.js'
import {
  type addChild,
  type editItem,
  type setPriority,
  type confirmAction,
  type BoardEntry,
  type BoardData,
  type Priority,
  canParent,
  cancellableStatus,
  editableStatus,
} from '../../../packages/shared/board.js'

export { boardSql } from '../store/board-schema.js'

/** Write methods must run inside Store.command. Existing tasks without metadata are ordinary top-level tasks. */
export class TaskBoard {
  constructor(private readonly offices: Offices) {}
  private get s() {
    return this.offices.store
  }

  data(w: string): BoardData {
    const s = this.s
    s.office(w)
    const cursor = s.need<{ cursor: number }>(
      'SELECT coalesce(max(seq),0) cursor FROM events WHERE workspace_id=?',
      w,
    ).cursor
    const entries =
      s.version < 4
        ? []
        : s.all<BoardEntry>(
            'SELECT task_id,parent_id,priority FROM task_board WHERE workspace_id=? AND deleted_at IS NULL',
            w,
          )
    return { cursor, entries }
  }

  private item(w: string, id: string, version?: number, priorityOnly = false) {
    ensure(priorityOnly || !generalTask(this.s, id), '请在通用工单中处理此任务。')
    const s = this.s
    ensure(s.office(w).status !== 'archived', '请先恢复办公室。')
    const t = s.task(w, id)
    ensure(!managed(s, id), '目标正在执行，请先停止目标或等待复核。')
    if (version !== undefined) ensure(t.version === version, '工单已更新，请重新打开后再操作。')
    ensure(
      t.status !== 'active' &&
        !s.one(
          'SELECT 1 FROM runs WHERE workspace_id=? AND task_id=? AND (followup IS NOT NULL OR status IN ' +
            activeSql +
            ')',
          w,
          id,
        ),
      '请先处理排队、运行、待核对或待交接的任务。',
    )
    return t
  }

  private metadata(w: string, id: string) {
    return this.s.one<BoardEntry>(
      'SELECT task_id,parent_id,priority FROM task_board WHERE workspace_id=? AND task_id=? AND deleted_at IS NULL',
      w,
      id,
    )
  }
  private save(w: string, id: string, priority: Priority, parentId: string | null) {
    this.s.run(
      `INSERT INTO task_board(workspace_id,task_id,priority,parent_id) VALUES(?,?,?,?)
      ON CONFLICT(task_id) DO UPDATE SET priority=excluded.priority,parent_id=excluded.parent_id`,
      w,
      id,
      priority,
      parentId,
    )
  }
  private touch(w: string, id: string) {
    this.s.run(
      'UPDATE tasks SET version=version+1,updated_at=? WHERE workspace_id=? AND id=?',
      Date.now(),
      w,
      id,
    )
  }
  private detach(w: string, id: string, title: string) {
    // Each side of a relation has its own version. Never change a running parent's work.
    this.item(w, id)
    this.touch(w, id)
    this.s.event(w, 'task.unlinked', '已解除子任务「' + title + '」的关联', id)
  }
  private checkLink(w: string, id: string, parent: string, version: number) {
    ensure(id !== parent, '工单不能关联到自己。')
    const t = this.item(w, parent, version)
    ensure(canParent(t.status), '只能关联到草稿或待修改的父工单。')
    // UNION bounds the traversal even when repairing a damaged database.
    const cycle = this.s.one(
      `WITH RECURSIVE ancestors(id) AS (
      SELECT ?
      UNION SELECT b.parent_id FROM task_board b JOIN ancestors a ON a.id=b.task_id
      WHERE b.workspace_id=? AND b.deleted_at IS NULL AND b.parent_id IS NOT NULL)
      SELECT 1 FROM ancestors WHERE id=?`,
      parent,
      w,
      id,
    )
    ensure(!cycle, '不能把工单放入自己的子任务中。')
  }

  child(w: string, id: string, body: z.infer<typeof addChild>) {
    const parent = this.item(w, id, body.expectedVersion)
    ensure(canParent(parent.status), '只能为草稿或待修改的工单添加子任务。')
    const child = this.offices.newTask(w, body)
    this.save(w, child.id, body.priority, id)
    this.touch(w, id)
    this.s.event(w, 'task.child', '已添加子任务「' + body.title + '」', id)
    return child
  }

  edit(w: string, id: string, body: z.infer<typeof editItem>) {
    const t = this.item(w, id, body.expectedVersion)
    ensure(editableStatus(t.status), '执行中、待验收或已验收的工单不能修改。')
    const details = body.details ?? ''
    ensure(
      t.status !== 'answered' ||
        (t.title === body.title && t.details === details && t.employeeId === body.employeeId),
      '已答复工单保留原题目和负责人。如需调整，请新建工单。',
    )
    ensure(
      this.offices.team(w).some((p) => p.id === body.employeeId),
      '请选择当前办公室的员工。',
    )
    const previous = this.metadata(w, id)
    const from = previous?.parentId ?? null
    const to = body.parent?.id ?? null
    if (from !== to && body.parent) this.checkLink(w, id, body.parent.id, body.parent.version)
    if (from !== to && from) this.detach(w, from, t.title)
    ensure(
      from !== to ||
        body.title !== t.title ||
        details !== t.details ||
        body.employeeId !== t.employeeId ||
        body.priority !== (previous?.priority ?? 1),
      '内容没有变化。',
    )
    this.save(w, id, body.priority, to)
    this.s.run(
      'UPDATE tasks SET title=?,details=?,employee_id=?,version=version+1,updated_at=? WHERE workspace_id=? AND id=?',
      body.title,
      details,
      body.employeeId,
      Date.now(),
      w,
      id,
    )
    if (from !== to && to) {
      this.touch(w, to)
      this.s.event(w, 'task.child', '已关联子任务「' + body.title + '」', to)
    }
    this.s.event(w, 'task.edited', '已更新工单「' + body.title + '」', id)
    return { id }
  }

  priority(w: string, id: string, body: z.infer<typeof setPriority>) {
    const t = this.item(w, id, body.expectedVersion, true)
    ensure(canParent(t.status), '只可调整草稿或待修改工单的优先级。')
    const previous = this.metadata(w, id)
    ensure((previous?.priority ?? 1) !== body.priority, '当前工单已是该优先级。')
    this.save(w, id, body.priority, previous?.parentId ?? null)
    this.touch(w, id)
    this.s.event(w, 'task.priority', '已调整工单优先级', id)
    return { id }
  }

  cancel(w: string, id: string, body: z.infer<typeof confirmAction>) {
    const t = this.item(w, id, body.expectedVersion)
    ensure(cancellableStatus(t.status), '此工单无法取消。')
    this.s.run(
      "UPDATE tasks SET status='cancelled',version=version+1,updated_at=? WHERE workspace_id=? AND id=?",
      Date.now(),
      w,
      id,
    )
    this.s.event(w, 'task.cancelled', '已取消工单，历史和子任务均保留。', id)
    return { id }
  }

  remove(w: string, id: string, body: z.infer<typeof confirmAction>) {
    const s = this.s,
      t = this.item(w, id, body.expectedVersion)
    ensure(
      t.status === 'draft' &&
        !t.currentRevisionId &&
        !s.one('SELECT 1 FROM runs WHERE task_id=?', id) &&
        !s.one('SELECT 1 FROM revisions WHERE task_id=?', id),
      '只有从未执行过的草稿可以删除。',
    )
    ensure(
      !s.one('SELECT 1 FROM task_board WHERE workspace_id=? AND parent_id=? AND deleted_at IS NULL', w, id),
      '请先解除所有子任务关联。',
    )
    const parent = this.metadata(w, id)?.parentId
    if (parent) this.detach(w, parent, t.title)
    s.run(
      "UPDATE tasks SET status='cancelled',version=version+1,updated_at=? WHERE workspace_id=? AND id=?",
      Date.now(),
      w,
      id,
    )
    // Keep the original row and audit events. The tombstone hides the task from lists and future dispatch.
    s.event(w, 'task.deleted', '已删除草稿「' + t.title + '」', id)
    s.run(
      `INSERT INTO task_board(workspace_id,task_id,deleted_at) VALUES (?,?,?)
      ON CONFLICT(task_id) DO UPDATE SET deleted_at=excluded.deleted_at`,
      w,
      id,
      Date.now(),
    )
    return { id }
  }
}
