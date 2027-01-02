import { z } from 'zod'
import { identifier, runLabel, type Employee, type Run } from '../../../packages/shared/index.js'
import type { LodgeFeed, LodgePerson, LodgeRoom } from '../../../packages/shared/lodge.js'
import { appearance, defaultAppearance } from '../../../packages/shared/staff.js'
import { activeSql, ensure, type Store } from '../store/index.js'
import { projectSpace } from '../store/space.js'
import { isStopped } from './emergency.js'
import type { Offices } from './offices.js'

const selection = z.strictObject({
  ids: z
    .string()
    .max(363)
    .transform((ids) => ids.split(','))
    .pipe(
      z
        .array(identifier)
        .min(1)
        .max(4)
        .refine((ids) => new Set(ids).size === ids.length),
    ),
})

type Work = { taskId: string; task: string; employeeId: string; runId: string }
type Job = Work & Pick<Run, 'mode' | 'kind' | 'status'>
type Step = { runId: string; type: string; createdAt: number }
type Signal = Pick<LodgePerson, 'activity' | 'status' | 'label' | 'stopped' | 'action' | 'actionAt'>
const signal = (activity: Signal['activity'], status: Signal['status'], label: string): Signal => ({
  activity,
  status,
  label,
})
const stopped = (label: string): Signal => ({ ...signal('error', 'error', label), stopped: true })

function working(job: Job, step: Step | undefined, now: number): Signal {
  switch (job.status) {
    case 'queued':
    case 'starting':
      return signal('queued', 'queued', runLabel[job.status])
    case 'waiting_approval':
      return signal('waiting', 'waiting', '待审批')
    case 'unknown':
      return stopped('待核对')
    case 'cancelling':
      return stopped('停止中')
    case 'running':
      break
    default:
      return signal('idle', 'idle', '空闲')
  }
  // A mode describes an assignment, never an individual keystroke. Only a
  // matching recent monitor event may trigger a short physical gesture.
  const action =
    step?.type === 'monitor.change'
      ? 'change'
      : step?.type === 'monitor.check'
        ? 'check'
        : step?.type === 'monitor.tool'
          ? 'read'
          : undefined
  const cue: Partial<Signal> =
    action && step && step.createdAt <= now && now - step.createdAt < 4000
      ? { action, actionAt: step.createdAt }
      : {}
  switch (job.mode) {
    case 'verify':
      return { ...signal('testing', 'running', job.kind === 'review' ? '复现基线' : '执行测试'), ...cue }
    case 'report':
      return { ...signal('reporting', 'running', '汇总报告'), ...cue }
    case 'general':
      return { ...signal('thinking', 'running', '文字协作'), ...cue }
    case 'read':
      return { ...signal('thinking', 'running', '分析中'), ...cue }
    case 'sample':
    case 'write':
      return { ...signal('coding', 'running', '编写代码'), ...cue }
  }
}

function roster(s: Store, w: string) {
  const team = s.all<Employee & { look: string | null }>(
    `SELECT e.id,e.name,e.role,e.seat_key,
       ${s.version >= 5 ? "json_extract(p.settings_json,'$.appearance')" : 'NULL'} look
     FROM employees e
     ${s.version >= 5 ? 'LEFT JOIN staff_profiles p ON p.employee_id=e.id AND p.workspace_id=e.workspace_id' : ''}
     WHERE e.workspace_id=? AND e.seat_key NOT LIKE 'left-%'
     ${s.version >= 5 ? 'AND p.retired_at IS NULL' : ''} ORDER BY e.seat_key`,
    w,
  )
  return team.map(({ look, ...e }) => {
    const outfit = look ? appearance.parse(JSON.parse(look)) : undefined
    return {
      ...e,
      appearance:
        outfit && JSON.stringify(outfit) !== JSON.stringify(defaultAppearance(e.seatKey))
          ? outfit
          : undefined,
    }
  })
}

// Mirror the room's unresolved checks: a later retry supersedes the same
// case, and baseline evidence never outranks a candidate revision.
function attention(s: Store, w: string) {
  const result = new Map<string, Partial<Work> & Signal & { bug?: boolean }>()
  const bugs = s.all<Work>(
    `WITH results AS (
        SELECT tasks.id task_id,tasks.title task,r.employee_id,r.id run_id,c.status,
          row_number() OVER (PARTITION BY tasks.id,c.case_id
            ORDER BY v.source_run_id IS NOT NULL DESC,v.created_at DESC,v.rowid DESC,r.attempt DESC) pos
        FROM tasks JOIN revisions v ON v.task_id=tasks.id
        JOIN checks c ON c.revision_id=v.id
        JOIN runs r ON r.id=c.run_id AND r.task_id=tasks.id AND r.revision_id=v.id
        WHERE tasks.workspace_id=? AND tasks.status IN ('active','in_review','changes_requested')
          AND c.status IN ('passed','failed') AND r.mode='verify' AND r.status='completed'
          AND (r.kind='verification' OR (r.kind='review' AND v.source_run_id IS NULL)) ${s.visibleTasks}
      )
      SELECT task_id,task,employee_id,run_id FROM results WHERE pos=1 AND status='failed'`,
    w,
  )
  for (const { employeeId, ...task } of bugs) {
    if (!result.has(employeeId))
      result.set(employeeId, { ...task, ...signal('error', 'error', '有缺陷'), bug: true })
  }
  const owned = s.all<Pick<Work, 'taskId' | 'task' | 'employeeId'> & { status: string }>(
    `SELECT task_id,task,employee_id,status FROM (
       SELECT id task_id,title task,employee_id,status,
         row_number() OVER (PARTITION BY employee_id ORDER BY status='in_review' DESC,status='draft',updated_at DESC,rowid DESC) pos
       FROM tasks WHERE workspace_id=? AND status IN ('draft','in_review','changes_requested','active') ${s.visibleTasks}
     ) WHERE pos=1`,
    w,
  )
  for (const { employeeId, status, ...task } of owned) {
    if (result.has(employeeId)) continue
    if (status === 'draft') {
      result.set(employeeId, { ...task, ...signal('idle', 'idle', '草稿待派') })
      continue
    }
    const run = s.one<{ runId: string; status: Run['status'] }>(
      'SELECT id run_id,status FROM runs WHERE workspace_id=? AND task_id=? AND employee_id=? ORDER BY rowid DESC LIMIT 1',
      w,
      task.taskId,
      employeeId,
    )
    if (run?.status === 'failed' || run?.status === 'interrupted')
      result.set(employeeId, {
        ...task,
        runId: run.runId,
        ...stopped(run.status === 'failed' ? '执行失败' : '已中断'),
      })
    else if (status !== 'active')
      result.set(employeeId, {
        ...task,
        runId: run?.runId,
        ...signal('review', 'review', status === 'in_review' ? '待验收' : '待修改'),
      })
  }
  return result
}

function readRoom(o: Offices, w: string): LodgeRoom {
  const s = o.store
  const meta = o.lobby(undefined, w).workspaces[0]
  ensure(meta, '工作空间不存在。', 404)
  const staff = roster(s, w)
  const agenda =
    s.version >= 7 && !s.readOnly
      ? s.one<{ members: string; topic: string }>(
          'SELECT members,topic FROM meetings WHERE workspace_id=? AND ended_at IS NULL',
          w,
        )
      : undefined
  const members: string[] = agenda ? JSON.parse(agenda.members) : []
  const meeting = members.filter((id) => staff.some((p) => p.id === id))
  const pending = meta.open ? attention(s, w) : new Map<string, Signal>()
  const people = staff.map((employee): LodgePerson => ({
    ...employee,
    task: '',
    bug: false,
    ...(agenda && meeting.includes(employee.id)
      ? { ...signal('meeting', 'idle', '讨论中'), task: agenda.topic }
      : (pending.get(employee.id) ?? signal('idle', 'idle', '空闲'))),
  }))
  return { ...meta, room: o.room(w), meeting, people }
}

function update(s: Store, base: LodgeRoom, now: number, locked: boolean): LodgeRoom {
  const w = base.id
  const jobs = s.all<Job>(
    `SELECT run_id,task_id,employee_id,mode,kind,status,task FROM (
       SELECT r.id run_id,r.task_id,r.employee_id,r.mode,r.kind,r.status,tasks.title task,
         row_number() OVER (PARTITION BY r.employee_id ORDER BY r.status='queued',r.rowid DESC) pos
       FROM runs r INDEXED BY run_queue JOIN tasks ON r.task_id=tasks.id AND r.workspace_id=tasks.workspace_id
       WHERE r.workspace_id=? AND r.status IN ${activeSql} ${s.visibleTasks}
     ) WHERE pos=1`,
    w,
  )
  // Bound the search by the workspace's indexed event tail. Do not load
  // messages, approval scopes, process output or historical run records.
  const events = s.all<Step & Work>(
    `WITH recent AS MATERIALIZED (
       SELECT seq,workspace_id,run_id,task_id,type,created_at FROM events WHERE workspace_id=? ORDER BY seq DESC LIMIT 96
     )
     SELECT recent.type,recent.created_at,recent.run_id,recent.task_id,r.employee_id,tasks.title task
     FROM recent JOIN runs r ON r.id=recent.run_id AND r.workspace_id=recent.workspace_id
     JOIN tasks ON tasks.id=recent.task_id AND r.task_id=tasks.id AND tasks.workspace_id=recent.workspace_id
     WHERE recent.created_at BETWEEN ? AND ? AND tasks.status<>'cancelled'
      AND (recent.type<>'run.completed' OR r.status='completed') ${s.visibleTasks}
     ORDER BY recent.seq DESC`,
    w,
    now - 4000,
    now,
  )
  const people = base.people.map((person): LodgePerson => {
    if (locked)
      return { ...person, ...stopped('已急停'), task: person.activity === 'meeting' ? '' : person.task }
    const job = jobs.find((j) => j.employeeId === person.id)
    if (job) {
      const { task, taskId, runId } = job
      const step = events.find((e) => e.runId === runId)
      const state = s.readOnly ? stopped('待核对') : working(job, step, now)
      return { ...person, task, taskId, runId, bug: false, stopped: false, ...state }
    }
    if (!s.readOnly && person.activity === 'idle') {
      const last = events.find((e) => e.employeeId === person.id)
      if (last?.type === 'run.completed') {
        const { task, taskId, runId } = last
        return {
          ...person,
          task,
          taskId,
          runId,
          ...signal('done', 'idle', '已完成'),
          actionAt: last.createdAt,
        }
      }
    }
    return person
  })
  const space = projectSpace(s, w, people, now)
  return {
    ...base,
    ...(space ? { space } : {}),
    people,
    meeting: base.meeting.filter((id) => people.some((p) => p.id === id && p.activity === 'meeting')),
  }
}

export class Lodge {
  private cache = new Map<string, LodgeRoom>()
  constructor(private offices: Offices) {
    offices.store.listeners.add(({ workspaceId, type }) => {
      if (!type.startsWith('monitor.') && type !== 'run.progress') this.cache.delete(workspaceId)
    })
  }
  read(anchor: string, query: unknown, accountWorkspace?: string): LodgeFeed {
    const { ids } = selection.parse(query)
    ensure(
      !accountWorkspace || (accountWorkspace === anchor && ids.every((id) => id === accountWorkspace)),
      '仅限账号所在项目。',
      403,
    )
    const s = this.offices.store
    s.office(anchor)
    const now = Date.now(),
      locked = isStopped(s)
    const rooms = ids.map((id) => {
      let base = this.cache.get(id)
      if (!base) {
        base = readRoom(this.offices, id)
        if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!)
        this.cache.set(id, base)
      }
      return update(s, base, now, locked)
    })
    return { rooms, now }
  }
}
