import type { Lobby } from '../../../packages/shared/index.js'
import type { ShowcaseItem, ShowcasePage, ShowcaseSummary } from '../../../packages/shared/showcase.js'
import { ensure, type Store } from '../store/index.js'
import { Vault } from './evidence.js'
import { delivery, readRound } from './general-record.js'

const pageSize = 12
type Space = Lobby['workspaces'][number]
type Row = Omit<ShowcaseItem, 'version' | 'current' | 'baseline'> & {
  workspaceId: string
  baseline: number
  current: number
  treeHash: string | null
  round: number | null
  attempt: number
}

// Project from the immutable references already used in task details. A
// verification retry has its own screenshots/checks, even for the same tree.
// Never pull patch contents, instructions, answers or file lists into a lobby.
function catalog(s: Store) {
  return `WITH recorded AS MATERIALIZED (
    SELECT r.workspace_id, r.task_id, r.id run_id, r.mode, r.employee_id, r.attempt,
      r.rowid position, coalesce(r.ended_at,r.created_at) created_at,
      v.id revision_id, v.tree_hash,
      v.id IS NOT NULL AND v.source_run_id IS NULL baseline,
      CASE
        ${
          s.version >= 15
            ? `WHEN r.mode='general' THEN d.round=(
          SELECT max(round) FROM general_rounds WHERE task_id=r.task_id)`
            : ''
        }
        WHEN r.mode='read' THEN tasks.current_revision_id IS NULL
        WHEN r.mode='verify' AND EXISTS (SELECT 1 FROM runs newer
          WHERE newer.revision_id=v.id AND newer.mode='verify' AND newer.attempt>r.attempt
            AND newer.status='completed') THEN 0
        ELSE v.id=tasks.current_revision_id
      END is_current,
      CASE WHEN r.kind='implementation' THEN (
        SELECT a.id FROM artifacts a WHERE a.id=v.patch_ref AND a.revision_id=v.id
          AND a.run_id IS NULL AND a.kind IN ('changes','patch')
      ) WHEN r.mode='report' THEN (
        SELECT a.id FROM artifacts a WHERE a.revision_id=v.id AND a.run_id=r.id AND a.kind='report'
          ${
            s.version >= 2
              ? `AND EXISTS (SELECT 1 FROM reports p JOIN runs suite ON suite.id=p.suite_id
            WHERE p.artifact_id=a.id AND suite.revision_id=v.id AND suite.mode='verify')`
              : ''
          }
      ) END file_id,
      CASE WHEN r.mode='verify' THEN (
        SELECT a.id FROM artifacts a JOIN checks c
          ON c.run_id=a.run_id AND c.revision_id=a.revision_id AND a.kind='screenshot.'||c.case_id
        WHERE a.revision_id=v.id AND a.run_id=r.id
        ORDER BY a.kind LIKE '%.desktop' DESC, a.kind, a.id LIMIT 1
      ) END shot,
      ${s.version >= 15 ? 'd.round,d.digest' : 'NULL round,NULL digest'}
    FROM runs r JOIN tasks ON tasks.id=r.task_id AND tasks.workspace_id=r.workspace_id
    LEFT JOIN revisions v ON v.task_id=r.task_id AND v.id=CASE
      WHEN r.kind='implementation' THEN (SELECT id FROM revisions WHERE source_run_id=r.id)
      WHEN r.mode IN ('verify','report') THEN r.revision_id END
    ${
      s.version >= 15
        ? `LEFT JOIN general_steps g ON r.mode='general' AND g.run_id=r.id
        AND g.workspace_id=r.workspace_id AND g.task_id=r.task_id
      LEFT JOIN general_deliveries d ON d.workspace_id=g.workspace_id AND d.task_id=g.task_id
        AND d.round=g.round AND g.slot=(SELECT max(slot) FROM general_steps
          WHERE task_id=g.task_id AND round=g.round)`
        : ''
    }
    WHERE r.workspace_id IN (SELECT value FROM json_each(?)) AND r.status='completed'
      AND (r.mode<>'read' OR r.result<>'') ${s.visibleTasks}
  ), kinds(kind, priority) AS (
    VALUES ('preview',0),('code',1),('checks',2),('report',3),('answer',4)
  ), versions AS (
    SELECT r.*, k.*, k.kind||'_'||r.run_id id,
      row_number() OVER (PARTITION BY task_id,kind ORDER BY baseline, is_current DESC, position DESC) n
    FROM recorded r JOIN kinds k ON
      (k.kind='preview' AND shot IS NOT NULL)
      OR (k.kind='code' AND mode IN ('write','sample') AND file_id IS NOT NULL)
      OR (k.kind='checks' AND mode='verify' AND EXISTS (
        SELECT 1 FROM checks c WHERE c.run_id=r.run_id AND c.revision_id=r.revision_id))
      OR (k.kind='report' AND mode='report' AND file_id IS NOT NULL)
      OR (k.kind='answer' AND (mode='read' OR digest IS NOT NULL))
  ), heads AS (
    SELECT *, max(created_at) OVER (PARTITION BY task_id) latest
    FROM versions WHERE n=1 AND NOT baseline
  ), ordered AS (
    SELECT *, row_number() OVER (PARTITION BY workspace_id
      ORDER BY is_current DESC,latest DESC,task_id,priority) rank
    FROM heads
  )`
}

const columns = `v.id,v.workspace_id,v.task_id,v.kind,v.run_id,v.revision_id,v.employee_id,
  v.created_at,v.digest general_digest,v.round,v.attempt,v.tree_hash,v.baseline,
  v.is_current AND v.n=1 AND NOT v.baseline AS current,
  CASE WHEN v.kind='preview' THEN v.shot ELSE v.file_id END artifact_id,
  CASE WHEN v.kind='preview' THEN v.shot END thumbnail_id,
  t.title,t.status,e.name author`
const names = 'JOIN tasks t ON t.id=v.task_id JOIN employees e ON e.id=v.employee_id'

function item(row: Row): ShowcaseItem {
  const { workspaceId, baseline, current, treeHash, attempt, round, ...rest } = row
  const version = baseline
    ? '原始基线'
    : treeHash
      ? '版本 ' + treeHash.slice(0, 7)
      : '第 ' + (round ?? attempt) + ' 轮'
  return { ...rest, baseline: !!baseline, current: !!current, version }
}

type SummaryRow = Row & { space: string; count: number; pinVersion: number; pinned: number; review: number }
function summaries(s: Store, ids: string[]) {
  // Keep the pin (including a historical run) separate from the default head.
  // An empty room may still have a nonzero optimistic version after unpinning.
  const pin =
    s.version >= 17
      ? 'SELECT * FROM showcase_pins'
      : 'SELECT NULL workspace_id,NULL version,NULL task_id,NULL kind,NULL run_id WHERE 0'
  const rows = s.all<SummaryRow>(
    catalog(s) +
      `,
    selected AS (
      SELECT o.workspace_id, o.task_id, o.kind, o.rank,
        coalesce(p.run_id,o.run_id) run_id, p.run_id IS NOT NULL pinned
      FROM ordered o LEFT JOIN (${pin}) p ON p.workspace_id=o.workspace_id
        AND p.task_id=o.task_id AND p.kind=o.kind
        AND EXISTS (SELECT 1 FROM versions x WHERE x.run_id=p.run_id AND x.kind=p.kind)
    ), choice AS (
      SELECT *,count(*) OVER (PARTITION BY workspace_id) count,
        row_number() OVER (PARTITION BY workspace_id ORDER BY pinned DESC,rank) pick FROM selected
    )
    SELECT ${columns}, c.count, c.pinned, coalesce(p.version,0) pin_version,
      (SELECT count(*) FROM tasks WHERE workspace_id=w.id AND status='in_review' ${s.visibleTasks}) review,
      w.id space
    FROM workspaces w
    LEFT JOIN choice c ON c.workspace_id=w.id AND c.pick=1
    LEFT JOIN (${pin}) p ON p.workspace_id=w.id
    LEFT JOIN versions v ON v.run_id=c.run_id AND v.kind=c.kind AND v.task_id=c.task_id
    LEFT JOIN tasks t ON t.id=v.task_id LEFT JOIN employees e ON e.id=v.employee_id
    WHERE w.id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(ids),
    JSON.stringify(ids),
  )
  return rows
}

type Pin = { commandId: string; itemId: string | null; expectedVersion: number }
export class Showcase {
  // Only the selected item and two counts survive a request. A cold lobby
  // batches missing rooms. Changes invalidate their own room after COMMIT.
  private cache = new Map<string, ShowcaseSummary>()
  constructor(private s: Store) {
    s.listeners.add(({ workspaceId, type }) => {
      if (!type.startsWith('monitor.') && type !== 'run.progress') this.cache.delete(workspaceId)
    })
  }
  private load(workspaces: string[]) {
    const ids = workspaces.filter((w) => !this.cache.has(w))
    if (ids.length) {
      for (const { space, count, pinVersion, review, pinned, ...row } of summaries(this.s, ids)) {
        this.cache.set(space, {
          count: count ?? 0,
          review,
          version: pinVersion,
          pinned: !!pinned,
          display: row.id ? item(row) : null,
        })
      }
    }
  }
  lobby(spaces: Space[]) {
    this.load(spaces.map((w) => w.id))
    return spaces.map((w) => ({ ...w, showcase: this.cache.get(w.id)! }))
  }

  page(w: string, query: { offset?: number; itemId?: string }): ShowcasePage {
    const s = this.s
    s.office(w)
    this.load([w])
    const summary = this.cache.get(w)!
    const start = Math.min(
      query.offset ?? 0,
      Math.max(0, Math.floor((summary.count - 1) / pageSize) * pageSize),
    )
    const rows = s.all<Row & { pageOffset: number }>(
      catalog(s) +
        `,
      target AS (
        SELECT CASE WHEN ? IS NULL THEN ? ELSE (
          SELECT ((o.rank-1)/?)*? FROM ordered o JOIN versions v USING (task_id,kind) WHERE v.id=?
        ) END page_offset
      )
      SELECT ${columns},page_offset
      FROM target JOIN ordered o ON o.rank>page_offset AND o.rank<=page_offset+?
      JOIN versions v USING(task_id,kind) ${names}
      ORDER BY o.rank,v.n`,
      JSON.stringify([w]),
      query.itemId ?? null,
      start,
      pageSize,
      pageSize,
      query.itemId ?? null,
      pageSize,
    )
    ensure(!query.itemId || rows.length, '该产物不存在或不属于当前项目。', 404)
    const offset = rows[0]?.pageOffset ?? start
    const groups: ShowcaseItem[][] = []
    for (const { pageOffset, ...row } of rows) {
      const group = groups.at(-1)
      if (!group || group[0].kind !== row.kind || group[0].taskId !== row.taskId) groups.push([item(row)])
      else group.push(item(row))
    }
    return {
      summary,
      groups,
      offset,
      pageSize,
      nextOffset: offset + pageSize < summary.count ? offset + pageSize : null,
    }
  }

  pin(w: string, body: Pin) {
    const s = this.s
    ensure(s.version >= 17, '请先完成数据库升级。', 503)
    return s.command(w, 'showcase.pin', body, () => {
      ensure(s.office(w).status !== 'archived', '请先恢复办公室。')
      const prev = s.one<{ version: number }>('SELECT version FROM showcase_pins WHERE workspace_id=?', w)
      ensure((prev?.version ?? 0) === body.expectedVersion, '展示屏已有变化，请刷新后重新选择。')
      const selection = body.itemId
        ? s.need<Row>(
            catalog(s) +
              `
        SELECT ${columns} FROM versions v JOIN heads h USING(task_id,kind) ${names} WHERE v.id=?`,
            JSON.stringify([w]),
            body.itemId,
          )
        : null
      // A pin does not grant access or imply acceptance. Recheck the selected
      // attachment now and keep verifying every read through its original API.
      if (selection?.artifactId) new Vault(s).get(w, selection.artifactId)
      if (selection?.generalDigest) {
        const round = readRound(s, w, selection.taskId, selection.round!)
        ensure(delivery(s, round)?.digest === selection.generalDigest, '文字交付内容与记录不符。')
      }
      s.run(
        `INSERT INTO showcase_pins (workspace_id,task_id,run_id,kind,version)
        VALUES (?,?,?,?,1) ON CONFLICT(workspace_id) DO UPDATE SET
        task_id=excluded.task_id,run_id=excluded.run_id,kind=excluded.kind,version=version+1`,
        w,
        selection?.taskId ?? null,
        selection?.runId ?? null,
        selection?.kind ?? null,
      )
      s.event(
        w,
        'showcase.updated',
        selection ? '已将所选产物版本固定到成果展示屏。' : '成果展示屏已恢复自动展示。',
        selection?.taskId,
        selection?.runId,
      )
      return { id: w }
    }).data
  }
}
