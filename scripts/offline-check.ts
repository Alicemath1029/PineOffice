import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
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
import { scan } from '../apps/server/workspace/tree.js'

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
  if (!list.data.items.length) return
  const daemon = z.object({ store: z.literal('pine'), ended: z.literal(true), mounted: z.null() })
  const detail = z.object({
    state: z.literal('ready'),
    op: z.null(),
    workspaces: empty,
    daemons: z.array(daemon).length(1),
  })
  ensure(detail.safeParse(await call('sandbox', 'get', 'host', '--detail')).success, offline)
}

function metadata(db: DatabaseSync, data: string) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  ensure(version >= 11, '仅支持 LayerFS 工作室。')
  validate(db, version)
  ensure(
    db.prepare('SELECT kind FROM workspace_storage WHERE singleton=1').get()?.kind === 'layerfs',
    '仅支持 LayerFS 工作室。',
  )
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

async function checkVersions(call: Call, db: DatabaseSync, version: number) {
  const store = new LayerStore(call)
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
  return { projects: projects.length, versions: snapshots.length }
}

export async function inspect(data: string) {
  ensure(!existsSync(join(data, 'maintenance', 'pending.json')), '已有待恢复快照，请先核对。')
  const db = new DatabaseSync(join(data, 'studio.sqlite'), { readOnly: true, allowExtension: false })
  try {
    db.enableDefensive?.(true)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
    const info = metadata(db, data)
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
    await idle(call)
    const verified = z.object({
      store: z.literal('pine'),
      engine: z.literal('sqlite'),
      status: z.literal('ok'),
      problems_count: z.literal(0),
    })
    ensure(verified.safeParse(await call('store', 'verify', 'pine')).success, mismatch)
    const refs = await checkVersions(call, db, info.version)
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
