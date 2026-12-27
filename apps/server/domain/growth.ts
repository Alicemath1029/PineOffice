import {
  type Contributor,
  type DigestItem,
  type Exhibit,
  type Growth,
  exhibitLimit,
  ranks,
} from '../../../packages/shared/growth.js'
import { type Store, ensure } from '../store/index.js'

// Attribute the accepted run, its exact verification and its delivery report.
// UNION ALL preserves separate duties. COUNT DISTINCT makes experience once per task.
function members(s: Store, w: string): Contributor[] {
  const people = s.all<Omit<Contributor, 'retired' | 'rank' | 'honors'> & { retired: number }>(
    `
    WITH accepted AS (SELECT * FROM growth_awards WHERE workspace_id=? AND sample=0),
    roles(employee_id,task_id,duty) AS (
      SELECT employee_id,task_id,1 FROM accepted
      UNION ALL
      SELECT r.employee_id,a.task_id,2 FROM accepted a JOIN runs r ON r.id=a.suite_id
      UNION ALL
      SELECT r.employee_id,a.task_id,3 FROM accepted a JOIN reports p ON p.suite_id=a.suite_id
        JOIN artifacts f ON f.id=p.artifact_id AND f.revision_id=a.revision_id
        JOIN runs r ON r.id=f.run_id AND r.task_id=a.task_id
    )
    SELECT e.id,e.name,e.role,coalesce(p.seat_key,e.seat_key) AS seat_key,p.retired_at IS NOT NULL AS retired,
           count(DISTINCT t.task_id) AS count,
           count(*) FILTER (WHERE t.duty=1) AS implementation,
           count(*) FILTER (WHERE t.duty=2) AS tests,
           count(*) FILTER (WHERE t.duty=3) AS reports
    FROM employees e
    LEFT JOIN staff_profiles p ON p.employee_id=e.id
    LEFT JOIN roles t ON t.employee_id=e.id
    WHERE e.workspace_id=?
    GROUP BY e.id ORDER BY retired, count DESC,seat_key,e.id`,
    w,
    w,
  )
  return people.map((p) => {
    const honors: Contributor['honors'] = []
    if (p.implementation) honors.push('maker')
    if (p.tests) honors.push('quality')
    if (p.reports) honors.push('delivery')
    if (honors.length === 3) honors.push('versatile')
    if (p.count >= 10) honors.push('veteran')
    return { ...p, retired: !!p.retired, honors, rank: ranks.findLastIndex((r) => r.min <= p.count) }
  })
}

export type GalleryFilter = { offset: number; kind: 'all' | 'project' | 'sample'; q: string }
function gallery(s: Store, w: string, filter: GalleryFilter) {
  const sample = filter.kind === 'all' ? -1 : Number(filter.kind === 'sample')
  const source = `FROM growth_awards a
    JOIN tasks t ON t.workspace_id=a.workspace_id AND t.id=a.task_id
    JOIN employees e ON e.id=a.employee_id
    JOIN revisions v ON v.id=a.revision_id
    LEFT JOIN reports p ON p.suite_id=a.suite_id
    WHERE a.workspace_id=? AND (?=-1 OR a.sample=?) AND instr(lower(t.title||' '||e.name),lower(?))>0`
  const args = [w, sample, sample, filter.q]
  const { total } = s.need<{ total: number }>('SELECT count(*) AS total ' + source, ...args)
  const offset = Math.min(filter.offset, Math.max(0, Math.floor((total - 1) / exhibitLimit) * exhibitLimit))
  type Row = Omit<Exhibit, 'sample' | 'screenshots'> & { sample: number; suiteId: string | null }
  const rows = s.all<Row>(
    `SELECT t.id,t.title,e.name AS owner,a.sample,a.accepted_at,a.revision_id,a.suite_id,
     v.patch_ref AS patch,p.artifact_id AS report,json_array_length(v.files_json) AS files,
     (SELECT count(*) FROM checks c WHERE c.run_id=a.suite_id AND c.status='passed') AS passed
     ` +
      source +
      ' ORDER BY a.accepted_at DESC,a.task_id LIMIT ? OFFSET ?',
    ...args,
    exhibitLimit,
    offset,
  )
  const exhibits = rows.map(({ suiteId, sample, ...record }) => {
    const screenshots = s.all<{ id: string; kind: string }>(
      `SELECT id,kind FROM artifacts
        WHERE revision_id=? AND run_id=? AND kind LIKE 'screenshot.%' ORDER BY kind`,
      record.revisionId,
      suiteId,
    )
    return { ...record, sample: !!sample, screenshots }
  })
  return { exhibits, total, offset }
}

// Use adjacent local midnights. A local calendar day may have 23 or 25 hours.
export function digest(s: Store, w: string, now: Date) {
  const midnight = (shift: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + shift).getTime()
  const today = midnight(0),
    yesterdayStart = midnight(-1),
    tomorrow = midnight(1)
  const yesterday = s.all<DigestItem>(
    `
    WITH work AS (
      SELECT task_id,employee_id,accepted_at AS time,'accepted' AS status FROM growth_awards
      WHERE workspace_id=? AND accepted_at>=? AND accepted_at<?
      UNION ALL
      SELECT r.task_id,r.employee_id,r.ended_at,CASE WHEN r.mode='read' THEN 'answered' ELSE 'in_review' END
        FROM runs r WHERE r.workspace_id=? AND r.mode IN ('read','report') AND r.status='completed'
        AND r.ended_at>=? AND r.ended_at<?
    ), recent AS (
      SELECT *,row_number() OVER(PARTITION BY task_id ORDER BY time DESC,status='accepted' DESC) AS chosen FROM work
    )
    SELECT t.id,t.title,e.name,w.status,w.time,coalesce(b.priority,1) AS priority FROM recent w
    JOIN tasks t ON t.id=w.task_id JOIN employees e ON e.id=w.employee_id
    LEFT JOIN task_board b ON b.task_id=t.id WHERE w.chosen=1 AND b.deleted_at IS NULL ORDER BY w.time DESC
  `,
    w,
    yesterdayStart,
    today,
    w,
    yesterdayStart,
    today,
  )
  const active = s.all<DigestItem>(
    `
    SELECT t.id,t.title,e.name,coalesce(b.priority,1) AS priority,t.updated_at AS time,
      CASE WHEN EXISTS(SELECT 1 FROM runs r WHERE r.task_id=t.id AND r.status='waiting_approval') THEN 'pending'
           WHEN EXISTS(SELECT 1 FROM runs r WHERE r.task_id=t.id AND r.status='unknown') THEN 'unknown'
           ELSE t.status END AS status
    FROM tasks t JOIN employees e ON e.id=t.employee_id
    LEFT JOIN task_board b ON b.task_id=t.id
    WHERE t.workspace_id=? AND t.status IN ('draft','active','in_review','changes_requested') AND b.deleted_at IS NULL
    ORDER BY priority DESC,t.updated_at DESC,t.id`,
    w,
  )
  const schedules = s.all<DigestItem>(
    `
    SELECT NULL AS id,json_extract(d.job,'$.title') AS title,e.name,'scheduled' AS status,d.next_at AS time,1 AS priority
    FROM schedules d JOIN employees e ON e.workspace_id=d.workspace_id AND e.id=json_extract(d.job,'$.employeeId')
    WHERE d.workspace_id=? AND d.state='active' AND d.next_at<? ORDER BY d.next_at`,
    w,
    tomorrow,
  )
  const plan = [...schedules, ...active.filter((r) => r.status === 'active' || r.status === 'draft')]
  const todo = active.filter((r) => r.status !== 'active' && r.status !== 'draft')
  return { today, yesterday, plan, todo }
}
export function growth(s: Store, w: string, filter: GalleryFilter, now = new Date()): Growth {
  s.office(w)
  ensure(s.version >= 8, '升级工作室数据后可查看年鉴。')
  const counts = s.need<{ accepted: number; samples: number }>(
    `SELECT count(*) FILTER(WHERE sample=0) AS accepted,
    count(*) FILTER(WHERE sample=1) AS samples FROM growth_awards WHERE workspace_id=?`,
    w,
  )
  return { ...counts, ...digest(s, w, now), ...gallery(s, w, filter), members: members(s, w) }
}
