import type { Employee, OfficeEvent } from '../../../packages/shared/index.js'
import { areaSize, deskRetentionMs, type ProjectSpace } from '../../../packages/shared/space.js'
import type { Store } from './index.js'

// An indefinite visit lasts until the underlying run or meeting changes state.
// Time-limited visits and held desks expire on read, including after a restart.
const ongoing = Number.MAX_SAFE_INTEGER
type Desk = {
  employeeId: string
  position: number | null
  preferred: number
  presentUntil: number
  heldUntil: number
}
const desks = (s: Store, w: string) =>
  s.all<Desk>(
    'SELECT employee_id,position,preferred,present_until,held_until FROM project_desks WHERE workspace_id=?',
    w,
  )
const firstFree = (used: Set<number>) => {
  let n = 0
  while (used.has(n)) n++
  return n
}

function retention(old: Desk | undefined, presentUntil: number, now: number, clear: boolean) {
  if (presentUntil === ongoing) return 0
  if (presentUntil) return presentUntil + deskRetentionMs
  if (clear || !old) return 0
  if (old.presentUntil > now) return now + deskRetentionMs
  return old.heldUntil > now ? old.heldUntil : 0
}

export const dynamicSpace = (s: Store, w: string) =>
  s.version >= 18
    ? s.one<{ version: number }>('SELECT version FROM project_spaces WHERE workspace_id=?', w)
    : undefined

export function projectSpace(
  s: Store,
  w: string,
  team: Employee[],
  now = Date.now(),
): ProjectSpace | undefined {
  const space = dynamicSpace(s, w)
  if (!space) {
    if (!team.some((e) => Number(e.seatKey) > 6)) return
    return {
      version: s.office(w).version,
      dynamic: false,
      slots: team.map(({ id: employeeId, seatKey }) => {
        const n = Number(seatKey) - 1
        return {
          employeeId,
          area: n < 6 ? 0 : 1 + Math.floor((n - 6) / areaSize),
          index: n < 6 ? n : (n - 6) % areaSize,
          present: true,
          heldUntil: null,
        }
      }),
    }
  }
  const positions = desks(s, w)
  const owned = new Map(positions.map((d) => [d.employeeId, d]))
  const used = new Set<number>()
  const settled = new Map<string, number>()
  for (const d of positions) {
    if (d.position !== null && (d.presentUntil > now || d.heldUntil > now)) {
      used.add(d.position)
      settled.set(d.employeeId, d.position)
    }
  }
  return {
    dynamic: true,
    version: space.version,
    slots: team.map(({ id: employeeId }) => {
      const d = owned.get(employeeId)
      const present = !!d && d.presentUntil > now
      // Away employees only have a hint in the directory. A later arrival
      // can reuse this location without evicting anyone currently on site.
      const n = settled.get(employeeId) ?? (d && !used.has(d.preferred) ? d.preferred : firstFree(used))
      used.add(n)
      return {
        employeeId,
        area: Math.floor(n / areaSize),
        index: n % areaSize,
        present,
        ...(present && d.presentUntil < ongoing ? { presentUntil: d.presentUntil } : {}),
        heldUntil: !present && d && d.heldUntil > now ? d.heldUntil : null,
      }
    }),
  }
}

function visits(s: Store, w: string, now: number) {
  const active = new Map<string, number>()
  const visit = (id: string, until = ongoing) => {
    if (until > now) active.set(id, Math.max(active.get(id) ?? 0, until))
  }
  const meeting = s.one<{ members: string }>(
    'SELECT members FROM meetings WHERE workspace_id=? AND ended_at IS NULL',
    w,
  )
  if (meeting) for (const id of JSON.parse(meeting.members)) visit(id)
  // Queued and preparing runs do not reserve seats. Review, returned work
  // and a newly confirmed brief get a short stay, never a fabricated run.
  const jobs = s.all<{ employeeId: string; until: number }>(
    `SELECT r.employee_id,CASE WHEN r.status='waiting_approval' THEN coalesce(a.expires_at,r.created_at+?) ELSE ? END until
     FROM runs r INDEXED BY run_queue LEFT JOIN approvals a ON a.run_id=r.id AND a.status='pending'
     WHERE r.workspace_id=? AND r.status IN ('running','waiting_approval','unknown','cancelling')
     UNION ALL
     SELECT employee_id,updated_at+? FROM tasks WHERE workspace_id=? AND updated_at>?
       AND status IN ('in_review','changes_requested') ${s.visibleTasks}
     UNION ALL
     SELECT planning_owner,welcome_until FROM project_spaces WHERE workspace_id=? AND planning_owner IS NOT NULL
     UNION ALL
     SELECT tasks.employee_id,ps.welcome_until FROM tasks JOIN project_spaces ps ON tasks.id=ps.draft_id
       WHERE tasks.workspace_id=? AND tasks.status='draft' ${s.visibleTasks}`,
    deskRetentionMs,
    ongoing,
    w,
    deskRetentionMs,
    w,
    now - deskRetentionMs,
    w,
    w,
  )
  for (const job of jobs) visit(job.employeeId, job.until)
  return active
}

function reconcile(s: Store, w: string, now: number, clear: boolean) {
  const active = visits(s, w, now)
  const roster = s.all<{ id: string }>(
    "SELECT id FROM employees WHERE workspace_id=? AND seat_key NOT LIKE 'left-%' ORDER BY seat_key",
    w,
  )
  const previous = desks(s, w)
  const byEmployee = new Map(previous.map((d) => [d.employeeId, d]))
  const next: Desk[] = []
  const used = new Set<number>()
  for (const { id } of roster) {
    const old = byEmployee.get(id)
    const presentUntil = active.get(id) ?? 0
    if (!old && !presentUntil) continue
    const heldUntil = retention(old, presentUntil, now, clear)
    const position = old?.position != null && presentUntil && old.presentUntil > now ? old.position : null
    if (position !== null) used.add(position)
    next.push({ employeeId: id, position, preferred: old?.preferred ?? -1, presentUntil, heldUntil })
  }
  // A returning employee has first refusal on their previous desk. New
  // arrivals fill the lowest available position before opening another area.
  const incoming = next.filter((d) => d.presentUntil && d.position === null)
  for (const d of incoming) {
    if (d.preferred >= 0 && !used.has(d.preferred)) {
      d.position = d.preferred
      used.add(d.position)
    }
  }
  for (const d of incoming) {
    if (d.position !== null) continue
    d.position = d.preferred = firstFree(used)
    used.add(d.position)
  }
  for (const d of next) {
    if (d.presentUntil || !d.heldUntil) continue
    if (used.has(d.preferred)) d.heldUntil = 0
    else {
      d.position = d.preferred
      used.add(d.position)
    }
  }
  // Remove only changed bindings first, so swapping two unused preferences
  // cannot violate the unique occupancy constraint even inside the transaction.
  const changed = next.filter((d) => {
    const old = byEmployee.get(d.employeeId)
    return (
      !old ||
      old.position !== d.position ||
      old.presentUntil !== d.presentUntil ||
      old.heldUntil !== d.heldUntil
    )
  })
  for (const old of previous) {
    if (
      !next.some((d) => d.employeeId === old.employeeId) ||
      changed.some((d) => d.employeeId === old.employeeId)
    )
      s.run('DELETE FROM project_desks WHERE workspace_id=? AND employee_id=?', w, old.employeeId)
  }
  for (const d of changed)
    s.run(
      'INSERT INTO project_desks(workspace_id,employee_id,preferred,position,present_until,held_until) VALUES(?,?,?,?,?,?)',
      w,
      d.employeeId,
      d.preferred,
      d.position,
      d.presentUntil,
      d.heldUntil,
    )
  return changed.length > 0 || previous.length !== next.length
}

// Project the final transaction state once, before publishing events. Reads
// (including lobby polling) never allocate desks or mutate the workspace.
export function syncSpaces(s: Store, events: OfficeEvent[]) {
  if (s.version < 18) return
  const workspaces = new Set(
    events
      .filter(
        (e) =>
          !e.type.startsWith('monitor.') && !e.type.startsWith('maintenance.') && e.type !== 'run.progress',
      )
      .map((e) => e.workspaceId),
  )
  for (const w of workspaces) {
    if (!dynamicSpace(s, w)) continue
    const clear = events.some((e) => e.workspaceId === w && e.type === 'space.cleared')
    if (
      reconcile(s, w, Date.now(), clear) ||
      events.some((e) => e.workspaceId === w && e.type.startsWith('employee.'))
    )
      s.run('UPDATE project_spaces SET version=version+1 WHERE workspace_id=?', w)
  }
}
