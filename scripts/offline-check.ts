import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { pendingImports } from '../apps/server/domain/project-import.js'
import { activeSql, ensure } from '../apps/server/store/index.js'
import { openStudio, validate } from '../apps/server/store/database.js'
import { lockRestored } from '../apps/server/store/emergency-schema.js'
import { activeLearning, inventory } from '../apps/server/store/maintenance.js'
import { migrations } from '../apps/server/store/migrations.js'
import {
  layerCLI,
  layerId,
  projectName,
  LayerStore,
  type Call,
} from '../apps/server/workspace/layer-cli.js'
import { scan, scanPreserved } from '../apps/server/workspace/tree.js'
import { workspaceReceipt, exportReceipt } from '../packages/shared/versions.js'

const busy = '请先停止自动推进的研发目标，排空队列和审批，核对未知运行、工作区、分支清理及发布结果。'
const offline = '请确认 LayerFS 已正常卸载，等待守护进程退出后再试。'
const mismatch = '工作室和 LayerFS 的版本记录不一致。'

async function idle(call: Call) {
  const empty = z.array(z.unknown()).length(0)
  const result = z.object({ items: empty, next_cursor: z.null(), not_listed: empty })
  ensure(result.safeParse(await call('workspace', 'list', '--detail')).success, offline)
  const host = z.object({
    sandbox: z.literal('host'),
    state: z.literal('ready'),
    op: z.null(),
    workspaces: empty,
    workspaces_not_listed: z.literal(false),
  })
  const list = z
    .object({ items: z.array(host).max(1), next_cursor: z.null() })
    .safeParse(await call('sandbox', 'list', '--detail'))
  ensure(list.success, offline)
  if (!list.data.items.length) return false
  const daemon = z.object({ store: z.literal('pine'), ended: z.literal(true), mounted: z.null() })
  const detail = z.object({
    state: z.literal('ready'),
    op: z.null(),
    workspaces: empty,
    daemons: z.array(daemon).length(1),
  })
  ensure(detail.safeParse(await call('sandbox', 'get', 'host', '--detail')).success, offline)
  return true
}

function metadata(db: DatabaseSync, data: string) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  ensure(version >= 11, '仅支持 LayerFS 工作室。')
  validate(db, version)
  ensure(
    db.prepare('SELECT kind FROM workspace_storage WHERE singleton=1').get()?.kind === 'layerfs',
    '仅支持 LayerFS 工作室。',
  )
  ensure(!pendingImports(db).length, '请先在本机版本中心核对未完成的导入。')
  const closed =
    version >= 12
      ? ' AND NOT EXISTS(SELECT 1 FROM release_decisions d WHERE d.revision_id=l.revision_id)'
      : ''
  ensure(!activeLearning(db), '请先撤回生效中的改进策略，等待所有试用记录核对完成。')
  ensure(
    !db
      .prepare(
        `SELECT 1 FROM runs WHERE status IN ${activeSql} OR followup IS NOT NULL
    UNION ALL SELECT 1 FROM approvals WHERE status='pending'
    UNION ALL SELECT 1 FROM project_preview WHERE status='running'
    UNION ALL SELECT 1 FROM workspace_leases WHERE state<>'closed'
    UNION ALL SELECT 1 FROM version_releases l WHERE state IN ('pending','unknown') ${closed}
    ${version >= 12 ? "UNION ALL SELECT 1 FROM branch_cleanups WHERE state='unknown'" : ''}
    ${version >= 13 ? "UNION ALL SELECT 1 FROM goals WHERE status='running'" : ''}
    LIMIT 1`,
      )
      .get(),
    busy,
  )
  ensure(
    db.prepare('SELECT 1 FROM version_projects WHERE origin=?').get(join(data, 'storefront')),
    '请在工作室原绝对路径创建和还原备份。',
  )
  ensure(
    !db
      .prepare(
        `SELECT 1 FROM workspace_roots r WHERE NOT EXISTS
    (SELECT 1 FROM version_projects p WHERE p.origin=r.root_path AND p.identity=r.identity)`,
      )
      .get(),
    mismatch,
  )
  return { version, evidence: inventory(db) }
}

export async function reviewedWorkspaces(db: DatabaseSync, store: LayerStore) {
  const reviewed = new Map<string, string>()
  const snapshots: { project: string; branch: string; commit_id: string; digest: string }[] = []
  const invalid = '工作区结案回执、租约或分支不一致。'
  // A receipt and its audit event are written in one transaction. Start
  // from every command, so a missing lease cannot silently drop a receipt.
  const rows = db
    .prepare("SELECT workspace_id,result_json FROM commands WHERE name='workspace.close'")
    .all()
  const events = db.prepare("SELECT workspace_id,run_id FROM events WHERE type='workspace.closed'").all()
  const pending = new Set(events.map((e) => e.workspace_id + '/' + e.run_id))
  ensure(rows.length === events.length && pending.size === rows.length, invalid)
  if (!rows.length) return { reviewed, snapshots } // Includes v11, before branch_cleanups.
  const lease = db.prepare(`SELECT l.project,l.commit_id,i.commit_id integrated,v.tree_hash
    FROM runs r JOIN workspace_leases l ON l.run_id=r.id
    JOIN workspace_roots d ON d.workspace_id=r.workspace_id AND d.id=r.root_id
    JOIN version_projects p ON p.project=l.project AND p.identity=d.identity AND p.origin=d.root_path
    LEFT JOIN integration_versions i ON i.run_id=r.id
    LEFT JOIN revisions v ON v.source_run_id=r.id
    WHERE r.workspace_id=? AND r.id=? AND r.kind='implementation'
      AND r.status IN ('failed','completed','interrupted') AND r.ended_at IS NOT NULL AND r.followup IS NULL
      AND l.branch=? AND l.start_id=? AND l.state='closed'
      AND NOT EXISTS(SELECT 1 FROM branch_cleanups c WHERE c.run_id=r.id)`)
  for (const row of rows) {
    const receipt = workspaceReceipt.safeParse(JSON.parse(String(row.result_json)))
    ensure(receipt.success, invalid)
    const { runId, branch, expected, branchId, observedHead, observedTree, directory } = receipt.data
    const key = row.workspace_id + '/' + runId
    ensure(pending.delete(key), invalid)
    const item = lease.get(row.workspace_id, runId, branch, expected)
    ensure(
      item &&
        (item.commit_id === null || item.commit_id === observedHead) &&
        (item.tree_hash === null || item.tree_hash === observedTree) &&
        (item.integrated === null || observedHead !== null),
      invalid,
    )
    const project = projectName.parse(item.project)
    const head = await store.detachedBranch({ project, branch, commit: expected })
    ensure((head?.id ?? null) === branchId && (head?.commit ?? null) === observedHead, invalid)
    if (observedHead && observedTree)
      snapshots.push({ project, branch, commit_id: observedHead, digest: observedTree })
    if (directory) reviewed.set('copies/' + key, directory)
  }
  return { reviewed, snapshots }
}

async function checkVersions(call: Call, db: DatabaseSync, version: number) {
  const store = new LayerStore(call)
  for (const row of db.prepare("SELECT result_json FROM commands WHERE name='import.absent'").all()) {
    const project = projectName.parse(JSON.parse(String(row.result_json)).project)
    if (await store.hasProject(project)) {
      ensure(
        db
          .prepare(
            `SELECT 1 FROM commands c JOIN version_projects p ON p.project=json_extract(c.result_json,'$.project')
        AND p.initial_id=json_extract(c.result_json,'$.initialId')
        WHERE c.name='import.result' AND p.project=? AND json_extract(c.result_json,'$.review.stored')=?`,
          )
          .get(project, JSON.parse(String(row.result_json)).digest),
        '已关闭的导入出现迟到项目，请先人工核对。',
      )
    }
  }
  const projects = db.prepare('SELECT project,identity,initial_id FROM version_projects').all()
  ensure(projects.length, mismatch)
  for (const row of projects) {
    const project = projectName.parse(row.project)
    ensure(row.identity === 'layerfs:' + project, mismatch)
    await store.head(project)
    const initial = layerId.parse(row.initial_id)
    z.object({ commit: z.literal(initial) }).parse(
      await call('commit', 'get', project, initial, '--detail'),
    )
  }
  const snapshots = db
    .prepare(
      `SELECT c.project,c.branch,c.commit_id,v.tree_hash digest
      FROM revision_checkpoints c JOIN revisions v ON v.id=c.revision_id
    UNION SELECT c.project,'main',l.published,v.tree_hash
      FROM version_releases l JOIN revision_checkpoints c USING(revision_id)
      JOIN revisions v ON v.id=c.revision_id WHERE l.state='published'
    ${
      version >= 12
        ? `UNION SELECT project,branch,commit_id,digest FROM integration_versions
      UNION SELECT c.project,'main',d.observed_main,d.observed_tree FROM release_decisions d
      JOIN revision_checkpoints c USING(revision_id)`
        : ''
    }`,
    )
    .all()
  const closures = await reviewedWorkspaces(db, store)
  // Preserve the manifest's UNION count when a reviewed head was also delivered.
  const key = (r: Record<string, unknown>) => JSON.stringify([r.project, r.branch, r.commit_id, r.digest])
  const known = new Set(snapshots.map(key))
  for (const row of closures.snapshots) if (!known.has(key(row))) snapshots.push(row)
  // Export fixed references into a private, disposable directory. We never
  // mount, change a branch or remove anything under the source data path.
  for (const row of snapshots) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pine-version-check-')))
    try {
      const out = join(dir, 'tree')
      await store.export(
        { project: String(row.project), branch: String(row.branch), commit: String(row.commit_id) },
        out,
      )
      ensure((await scan(out)).digest === row.digest, mismatch)
    } finally {
      rmSync(dir, { recursive: true })
    }
  }
  return { projects: projects.length, versions: snapshots.length, reviewed: closures.reviewed }
}

export async function reviewedExports(db: DatabaseSync, data: string) {
  const invalid = '请先在版本中心核对已转存的导出副本、目录和回执。'
  const rows = db.prepare("SELECT workspace_id,result_json FROM commands WHERE name='export.close'").all()
  const pending = db
    .prepare("SELECT workspace_id,result_json FROM commands WHERE name='export.preserve'")
    .all()
  const events = db.prepare("SELECT workspace_id,run_id FROM events WHERE type='export.closed'").all()
  ensure(events.length === rows.length && pending.length === rows.length, invalid)
  const opened = new Set(
    pending.map((row) => {
      const plan = JSON.parse(String(row.result_json))
      return JSON.stringify([row.workspace_id, plan.runId, plan.archive, plan.purpose, plan.digest])
    }),
  )
  const closed = new Set(events.map((row) => row.workspace_id + '/' + row.run_id))
  const run = db.prepare(
    "SELECT 1 FROM runs WHERE workspace_id=? AND id=? AND mode=? AND kind<>'implementation' AND status IN ('failed','completed','interrupted') AND ended_at IS NOT NULL AND followup IS NULL",
  )
  for (const row of rows) {
    const receipt = exportReceipt.safeParse(JSON.parse(String(row.result_json)))
    ensure(receipt.success, invalid)
    const { runId, purpose, archive, digest, entries } = receipt.data
    ensure(
      opened.delete(JSON.stringify([row.workspace_id, runId, archive, purpose, digest])) &&
        closed.delete(row.workspace_id + '/' + runId) &&
        run.get(row.workspace_id, runId, purpose),
      invalid,
    )
    const saved = await scanPreserved(join(data, 'preserved', archive, runId))
    ensure(saved.digest === digest && saved.entries.size === entries, invalid)
  }
}

export async function reviewArchivedExports(data: string, payload: string) {
  const db = new DatabaseSync(join(data, 'studio.sqlite'), { readOnly: true, allowExtension: false })
  try {
    db.enableDefensive?.(true)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
    await reviewedExports(db, payload)
  } finally {
    db.close()
  }
}

export async function inspect(data: string) {
  ensure(!existsSync(join(data, 'maintenance', 'pending.json')), '已有待恢复快照，请先核对。')
  const db = new DatabaseSync(join(data, 'studio.sqlite'), { readOnly: true, allowExtension: false })
  try {
    db.enableDefensive?.(true)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
    const info = metadata(db, data)
    await reviewedExports(db, data)
    const root = join(data, 'layerfs')
    const call = layerCLI(root)
    const home = z.object({
      home: z.literal(join(root, 'home')),
      state: z.literal('ready'),
      version: z.string().regex(/^v?2\.0\.1(?:\+.*)?$/),
    })
    ensure(
      home.safeParse(await call('home', 'get', '--detail')).success,
      '请检查 LayerFS 2.0.1 及其本机目录。',
    )
    const ended = await idle(call)
    const verified = z.object({
      store: z.literal('pine'),
      engine: z.literal('sqlite'),
      status: z.literal('ok'),
      problems_count: z.literal(0),
    })
    ensure(verified.safeParse(await call('store', 'verify', 'pine')).success, mismatch)
    const refs = await checkVersions(call, db, info.version)
    // LayerFS 2.0.1 can append final worker logs after the host daemon reports ended.
    if (ended) await sleep(1500)
    await idle(call)
    return { ...info, ...refs }
  } finally {
    db.close()
  }
}

// There is no current database at an offline restore destination. Even a
// correctly signed archive cannot attest to later stops or model usage.
// Migrate behind the startup guard and require explicit operator release.
export function secureRestore(data: string) {
  const { db, version, readOnly } = openStudio(data)
  try {
    ensure(!readOnly && version === migrations.length, '还原后升级未完成，保留启动阻断。')
    db.exec('BEGIN IMMEDIATE')
    try {
      metadata(db, data)
      db.exec(`UPDATE accounts SET disabled_at=CAST(unixepoch()*1000 AS INTEGER) WHERE disabled_at IS NULL;
        UPDATE schedules SET state='cancelled',reason='恢复备份后需重新授权',version=version+1 WHERE state='active';`)
      lockRestored(db)
      ensure(
        db.prepare('SELECT stopped FROM emergency_state WHERE singleton=1').get()?.stopped === 1,
        '未能锁定派单，保留启动阻断。',
      )
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
    validate(db, version)
    return version
  } finally {
    db.close()
  }
}
