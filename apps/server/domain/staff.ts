import type { z } from 'zod'
import type { Employee } from '../../../packages/shared/index.js'
import {
  defaults,
  staffSettings,
  type StaffSettings,
  type StaffProfile,
  type Duty,
  type StaffList,
  type hireStaff,
  type changeStaff,
  type retireStaff,
  type changeDuties,
} from '../../../packages/shared/staff.js'
import { activeSql, ensure } from '../store/index.js'
import { dynamicSpace } from '../store/space.js'
import type { Offices } from './offices.js'

export { staffSql } from '../store/staff-schema.js'

type ProfileRow = Employee & { settingsJson: string | null; version: number; retiredAt: number | null }
type Assignment = { testId: string; deliveryId: string }

export function profiles(offices: Offices, w: string): StaffProfile[] {
  const s = offices.store
  const rows =
    s.version >= 5
      ? s.all<ProfileRow>(
          `SELECT e.id,e.name,e.role,coalesce(p.seat_key,e.seat_key) seat_key,p.settings_json,p.retired_at,coalesce(p.version,0) version
     FROM employees e LEFT JOIN staff_profiles p ON p.employee_id=e.id AND p.workspace_id=e.workspace_id
     WHERE e.workspace_id=? ORDER BY p.retired_at IS NOT NULL,p.retired_at DESC,e.seat_key`,
          w,
        )
      : s.all<ProfileRow>(
          'SELECT id,name,role,seat_key,NULL settings_json,NULL retired_at,0 version FROM employees WHERE workspace_id=? ORDER BY seat_key',
          w,
        )
  const active = rows.filter((p) => p.retiredAt === null)
  const assigned =
    s.version >= 5
      ? s.one<Assignment>('SELECT test_id,delivery_id FROM staff_duties WHERE workspace_id=?', w)
      : undefined
  const testId = assigned?.testId ?? (active.find((p) => p.seatKey === '02') ?? active[0])?.id
  const deliveryId =
    assigned?.deliveryId ??
    active.find((p) => p.seatKey === '03')?.id ??
    (dynamicSpace(s, w) ? testId : active[0]?.id)
  return rows.map(({ settingsJson, ...employee }) => {
    const duties: Duty[] = []
    if (employee.id === testId) duties.push('test')
    if (employee.id === deliveryId) duties.push('delivery')
    const settings = settingsJson
      ? staffSettings.parse(JSON.parse(settingsJson))
      : defaults(employee.seatKey)
    return { ...employee, ...settings, duties }
  })
}
export function staffFor(offices: Offices, w: string, employeeId: string): StaffProfile {
  const p = profiles(offices, w).find((p) => p.id === employeeId)
  ensure(p, '未找到本办公室的成员。', 404)
  return p
}
export function dutyFor(offices: Offices, w: string, duty: Duty): StaffProfile {
  const p = profiles(offices, w).find((p) => p.retiredAt === null && p.duties.includes(duty))
  ensure(p, '请先指定测试和交付负责人。')
  return p
}
// A one-person team can prepare a draft, plan and read. A real code change
// needs another person for verification and delivery, even on an ad hoc task.
export function requireIndependentChecks(offices: Offices, w: string, writers: string[]) {
  if (!writers.length || !dynamicSpace(offices.store, w)) return
  ensure(
    !profiles(offices, w).some((p) => p.retiredAt === null && writers.includes(p.id) && p.duties.length),
    '代码写入人不能负责自己的测试或交付。请先补充成员或调整测试和交付分工。',
  )
}

/** Mutations are called inside Store.command so duty and draft transfers commit together. */
export class StaffDirectory {
  constructor(private readonly offices: Offices) {}
  private get s() {
    return this.offices.store
  }
  data(w: string): StaffList {
    return { workspaceVersion: this.s.office(w).version, profiles: profiles(this.offices, w) }
  }
  private active(w: string, workspaceVersion: number) {
    const space = this.s.office(w)
    ensure(space.status !== 'archived', '请先恢复办公室。')
    ensure(space.version === workspaceVersion, '项目已更新，请重新打开员工档案。')
    return profiles(this.offices, w).filter((p) => p.retiredAt === null)
  }
  private check(w: string, team: StaffProfile[], id: string, expectedVersion: number) {
    const p = team.find((p) => p.id === id)
    ensure(p, '未找到本办公室的在职成员。', 404)
    ensure(p.version === expectedVersion, '档案已更新，请重新打开员工档案。')
    ensure(
      !this.s.one(
        `SELECT 1 FROM runs r JOIN tasks t ON t.id=r.task_id
       WHERE r.workspace_id=? AND (r.employee_id=? OR t.employee_id=?) AND (r.followup IS NOT NULL OR r.status IN ` +
          activeSql +
          ')',
        w,
        id,
        id,
      ),
      '请等待排队、执行和交接结束，核对结果未知的运行。',
    )
    ensure(
      !this.s.one("SELECT 1 FROM tasks WHERE workspace_id=? AND employee_id=? AND status='active'", w, id),
      '请先处理正在执行的工单。',
    )
    return p
  }
  private write(w: string, employee: Employee, settings: StaffSettings, retiredAt: number | null = null) {
    this.s.run(
      `INSERT INTO staff_profiles(workspace_id,employee_id,seat_key,settings_json,version,retired_at) VALUES(?,?,?,?,1,?)
    ON CONFLICT(employee_id) DO UPDATE SET settings_json=excluded.settings_json,retired_at=excluded.retired_at,version=staff_profiles.version+1`,
      w,
      employee.id,
      employee.seatKey,
      JSON.stringify(settings),
      retiredAt,
    )
  }
  private assign(w: string, assignment: Assignment) {
    if (dynamicSpace(this.s, w)) {
      ensure(
        !this.s.one(
          `SELECT 1 FROM tasks t JOIN runs r ON r.task_id=t.id AND r.workspace_id=t.workspace_id
         WHERE t.workspace_id=? AND t.status='active' AND r.mode='write'
         AND r.employee_id IN (?,?) LIMIT 1`,
          w,
          assignment.testId,
          assignment.deliveryId,
        ),
        '请先处理在途代码写入，写入人不能负责自己的测试或交付。',
      )
    }
    this.s.run(
      `INSERT INTO staff_duties(workspace_id,test_id,delivery_id) VALUES(?,?,?)
      ON CONFLICT(workspace_id) DO UPDATE SET test_id=excluded.test_id,delivery_id=excluded.delivery_id`,
      w,
      assignment.testId,
      assignment.deliveryId,
    )
  }
  private notify(w: string, event: string, message: string) {
    this.s.run('UPDATE workspaces SET version=version+1 WHERE id=?', w)
    this.s.event(w, event, message)
  }

  hire(w: string, body: z.infer<typeof hireStaff>) {
    const p = this.offices.hire(w, body.name, body.role, body.workspaceVersion)
    this.write(w, staffFor(this.offices, w, p.id), body.settings)
    return p
  }
  update(w: string, id: string, body: z.infer<typeof changeStaff>) {
    const active = this.active(w, body.workspaceVersion)
    const p = this.check(w, active, id, body.expectedVersion)
    ensure(!active.some((e) => e.id !== id && e.name === body.name), '办公室已有同名员工。')
    this.s.run(
      'UPDATE employees SET name=?,role=? WHERE workspace_id=? AND id=?',
      body.name,
      body.role,
      w,
      id,
    )
    this.write(w, p, body.settings)
    this.notify(w, 'employee.updated', p.name + ' 的档案已更新 · ' + body.name + ' · ' + body.role)
    return { id }
  }
  duties(w: string, body: z.infer<typeof changeDuties>) {
    const active = this.active(w, body.workspaceVersion)
    const test = active.find((p) => p.id === body.testId),
      delivery = active.find((p) => p.id === body.deliveryId)
    ensure(test && delivery, '请选择本办公室的在职成员。', 404)
    ensure(!test.duties.includes('test') || !delivery.duties.includes('delivery'), '当前分工没有变化。')
    this.assign(w, body)
    this.notify(
      w,
      'employee.duties',
      '已更新分工 · ' + test.name + ' 负责测试，' + delivery.name + ' 负责交付',
    )
    return { id: w }
  }
  retire(w: string, id: string, body: z.infer<typeof retireStaff>) {
    const active = this.active(w, body.workspaceVersion)
    const p = this.check(w, active, id, body.expectedVersion)
    const successor = active.find((person) => person.id === body.successorId && person.id !== id)
    ensure(successor, '请指定另一位本办公室的在职成员接任。')
    ensure(
      !this.s.one(
        "SELECT 1 FROM tasks WHERE workspace_id=? AND employee_id=? AND status IN ('changes_requested','in_review')",
        w,
        id,
      ),
      '请先处理待修改和待验收的工单。',
    )
    const next = (duty: Duty) => {
      const assigned = active.find((person) => person.duties.includes(duty))
      return assigned && assigned.id !== id ? assigned.id : successor.id
    }
    this.assign(w, { testId: next('test'), deliveryId: next('delivery') })
    const now = Date.now()
    const drafts = this.s.all<{ id: string }>(
      "SELECT id FROM tasks WHERE workspace_id=? AND employee_id=? AND status='draft'",
      w,
      id,
    )
    for (const draft of drafts) {
      this.s.run(
        'UPDATE tasks SET employee_id=?,version=version+1,updated_at=? WHERE workspace_id=? AND id=?',
        successor.id,
        now,
        w,
        draft.id,
      )
      this.s.event(w, 'task.transferred', '草稿已由 ' + successor.name + ' 接任', draft.id)
    }
    // Keep the original employee ID for every note, completed run and accepted task.
    const { name, role, seatKey, version, retiredAt, duties, id: employeeId, ...settings } = p
    this.write(w, p, settings, now)
    this.s.run("UPDATE employees SET seat_key='left-'||id WHERE workspace_id=? AND id=?", w, id)
    this.notify(
      w,
      'employee.retired',
      p.name + ' 已离职，' + successor.name + ' 接任 · 已移交 ' + drafts.length + ' 张草稿',
    )
    return { id }
  }
}
