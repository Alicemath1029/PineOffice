import {
  constants,
  closeSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type {
  MaintenanceInput,
  MaintenanceState,
  CleanupInfo,
  BackupInfo,
} from '../../../packages/shared/maintenance.js'
import type { Offices } from '../domain/offices.js'
import { MiB } from '../checkout/io.js'

import { openStudio, lockInstance } from './database.js'
import { activeSql, ensure, Problem, sha, uid } from './index.js'

const sqlite = 'studio.sqlite',
  meta = 'manifest.json',
  secret = 'local.key',
  request = 'pending.json',
  report = 'result.json'
const unsafe = '备份、证据或工作室目录无法核实，已停止操作。'
const busy =
  '请先停止自动推进的研发目标和生效中的改进策略，等待所有办公室任务、交接、审批、预览和版本操作结束，核对结果未知的运行。'
const stale = '数据或清理范围已改变，请刷新明细后再确认。'
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const manifest = z.strictObject({
  id: z.uuid(),
  version: z.int().positive(),
  createdAt: z.int().positive(),
  kind: z.enum(['manual', 'rollback']),
  files: z.int().nonnegative(),
  bytes: z.int().positive(),
  offices: z.int().positive(),
  hash: digest,
})
const pending = z.strictObject({ id: z.uuid(), hash: digest, seq: z.int().nonnegative() })
const result = z.strictObject({ message: z.string().max(400) })
type Manifest = z.infer<typeof manifest>
type Item = { path: string; digest: string }

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
function owned(path: string, privateMode = false) {
  const item = stat(path)
  ensure(
    item?.isDirectory() &&
      realpathSync(path) === path &&
      (!process.getuid || item.uid === process.getuid()) &&
      (!privateMode || (item.mode & 0o077) === 0),
    unsafe,
  )
  return path
}
function folder(parent: string, name: string, create = false) {
  const path = join(parent, name)
  if (create && !stat(path)) mkdirSync(path, { mode: 0o700 })
  return owned(path, true)
}
function write(path: string, bytes: Buffer | string) {
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_EXCL | constants.O_CREAT,
    0o600,
  )
  try {
    writeFileSync(fd, bytes)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
function file<T>(path: string, limit: number, fn: (fd: number, size: number) => T): T {
  ensure(realpathSync(path) === path, unsafe)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = fstatSync(fd)
    ensure(
      before.isFile() &&
        before.nlink === 1 &&
        before.size > 0 &&
        before.size <= limit &&
        (!process.getuid || before.uid === process.getuid()),
      unsafe,
    )
    const value = fn(fd, before.size)
    const after = fstatSync(fd)
    ensure(after.size === before.size && after.ctimeMs === before.ctimeMs, unsafe)
    return value
  } finally {
    closeSync(fd)
  }
}
function read(path: string, limit = 8192) {
  return file(path, limit, (fd) => readFileSync(fd))
}
function databaseHash(path: string, destination?: string) {
  return file(path, 8 * 1024 * MiB, (fd, size) => {
    const hash = createHash('sha256')
    const out = destination
      ? openSync(
          destination,
          constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_EXCL | constants.O_CREAT,
          0o600,
        )
      : undefined
    try {
      const chunk = Buffer.alloc(256 * 1024)
      let pos = 0
      while (pos < size) {
        const n = readSync(fd, chunk, 0, Math.min(chunk.length, size - pos), pos)
        ensure(n > 0, unsafe)
        pos += n
        hash.update(chunk.subarray(0, n))
        if (out !== undefined) writeFileSync(out, chunk.subarray(0, n))
      }
      if (out !== undefined) fsyncSync(out)
      return { hash: hash.digest('hex'), size }
    } finally {
      if (out !== undefined) closeSync(out)
    }
  })
}
type Archive = { data: string; base: string; backups: string; key: Buffer }
function archive(data: string, create = false): Archive | undefined {
  owned(data, true)
  if (!create && !stat(join(data, 'maintenance'))) return
  const base = folder(data, 'maintenance', create)
  const backups = folder(base, 'backups', create)
  if (create && !stat(join(base, secret))) write(join(base, secret), randomBytes(32))
  const key = read(join(base, secret), 32)
  ensure(key.length === 32, unsafe)
  return { data, base, backups, key }
}
const mac = (store: Archive, domain: string, text: string) =>
  createHmac('sha256', store.key)
    .update(domain + '\n' + text)
    .digest()
function seal(store: Archive, path: string, domain: string, payload: object) {
  const text = JSON.stringify(payload)
  const temp = join(store.base, uid() + '.part')
  try {
    write(temp, JSON.stringify({ text, tag: mac(store, domain, text).toString('hex') }))
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}
function verify<T>(store: Archive, path: string, domain: string, schema: z.ZodType<T>) {
  const { text, tag } = z
    .strictObject({ text: z.string(), tag: digest })
    .parse(JSON.parse(read(path).toString()))
  ensure(timingSafeEqual(Buffer.from(tag, 'hex'), mac(store, domain, text)), unsafe)
  return schema.parse(JSON.parse(text))
}
function summary(store: Archive, id: string) {
  const root = folder(store.backups, z.uuid().parse(id))
  const info = verify(store, join(root, meta), meta, manifest)
  ensure(info.id === id, unsafe)
  return { root, info }
}
const count = (db: DatabaseSync, table: 'workspaces' | 'tasks' | 'artifacts') =>
  Number(db.prepare('SELECT count(*) n FROM ' + table).get()!.n)
const seq = (db: DatabaseSync) => Number(db.prepare('SELECT coalesce(max(seq),0) n FROM events').get()!.n)
function hasTable(db: DatabaseSync, name: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
}
// A deadline alone cannot settle an in-flight observation. Inspect both
// records even if the queue is idle or the policy has already been revoked.
export function activeLearning(db: DatabaseSync) {
  return (
    hasTable(db, 'learning_proposals') &&
    !!db
      .prepare(
        `SELECT 1 FROM learning_proposals WHERE status IN ('trial','adopted')
      UNION ALL SELECT 1 FROM learning_uses WHERE outcome='pending' LIMIT 1`,
      )
      .get()
  )
}
function running(db: DatabaseSync) {
  return (
    activeLearning(db) ||
    (hasTable(db, 'goals') && !!db.prepare("SELECT 1 FROM goals WHERE status='running' LIMIT 1").get()) ||
    !!db.prepare("SELECT 1 FROM approvals WHERE status='pending' LIMIT 1").get() ||
    !!db
      .prepare('SELECT 1 FROM runs WHERE status IN ' + activeSql + ' OR followup IS NOT NULL LIMIT 1')
      .get() ||
    (hasTable(db, 'project_preview') &&
      !!db.prepare("SELECT 1 FROM project_preview WHERE status='running' LIMIT 1").get())
  )
}

// The signed DB is the sole inventory. No directory traversal, Git repository,
// home directory, application token or unreferenced worktree is ever copied.
export function inventory(db: DatabaseSync) {
  const files: Item[] = []
  const rows = db
    .prepare(
      'SELECT a.relative_path,a.digest,t.workspace_id FROM artifacts a JOIN revisions v ON v.id=a.revision_id JOIN tasks t ON t.id=v.task_id',
    )
    .all()
  ensure(rows.length === count(db, 'artifacts'), unsafe)
  for (const row of rows) {
    const path = String(row.relative_path)
    ensure(
      /^artifacts\/[A-Za-z0-9_-]{1,90}\/[A-Za-z0-9_-]{1,90}\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:patch|txt|png)$/.test(
        path,
      ) && path.split('/')[1] === row.workspace_id,
      unsafe,
    )
    files.push({ path, digest: digest.parse(row.digest) })
  }
  if (hasTable(db, 'project_preview')) {
    for (const row of db
      .prepare("SELECT workspace_id,id,results FROM project_preview WHERE status='completed'")
      .all()) {
      ensure(
        /^[A-Za-z0-9_-]{1,90}$/.test(String(row.workspace_id)) && z.uuid().safeParse(row.id).success,
        unsafe,
      )
      for (const item of JSON.parse(String(row.results))) {
        if (!item.screenshot) continue
        ensure(/^(?:page[2-4]\.)?(?:desktop|mobile)$/.test(item.name), unsafe)
        files.push({
          path: 'previews/' + row.workspace_id + '/' + row.id + '/' + item.name + '.png',
          digest: digest.parse(item.digest),
        })
      }
    }
  }
  ensure(new Set(files.map((f) => f.path)).size === files.length, unsafe)
  return files
}
function checkContents(root: string, files: Item[]) {
  const allowed = new Set([sqlite, meta])
  for (const item of files) {
    for (let path = item.path; path !== '.'; path = dirname(path)) allowed.add(path)
  }
  function walk(path: string) {
    for (const name of readdirSync(path)) {
      const child = join(path, name)
      ensure(allowed.has(relative(root, child)), '快照目录中出现额外文件，请先移出并重新校验。')
      if (stat(child)?.isDirectory()) walk(child)
    }
  }
  walk(root)
}
function copyAssets(db: DatabaseSync, source: string, target: string, check = false) {
  let bytes = 0
  const files = inventory(db)
  if (check) checkContents(source, files)
  for (const item of files) {
    const content = read(join(source, item.path), 12 * MiB)
    ensure(sha(content) === item.digest, '交付证据或预览截图的摘要不匹配，已停止操作。')
    if (target) {
      const parts = item.path.split('/')
      let current = target
      for (const dir of parts.slice(0, -1)) current = folder(current, dir, true)
      const out = join(target, item.path)
      if (stat(out))
        ensure(sha(read(out, 12 * MiB)) === item.digest, '现有证据与备份路径冲突，已保留当前内容。')
      else write(out, content)
    }
    bytes += content.length
  }
  return { bytes, files: files.length }
}
function snapshot(store: Archive, db: DatabaseSync, kind: Manifest['kind']) {
  ensure(!running(db), busy)
  const staged = mkdtempSync(join(store.base, 'save-'))
  const id = uid()
  try {
    const path = join(staged, sqlite)
    const fd = openSync(
      path,
      constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    )
    try {
      db.prepare('VACUUM INTO ?').run(path)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    const { size, hash } = databaseHash(path)
    const { bytes, files } = copyAssets(db, store.data, staged)
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
    const item = {
      id,
      kind,
      createdAt: Date.now(),
      bytes: bytes + size,
      files,
      version,
      hash,
      offices: count(db, 'workspaces'),
    }
    seal(store, join(staged, meta), meta, manifest.parse(item))
    renameSync(staged, join(store.backups, id))
    return item
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
}
function checked<T>(store: Archive, id: string, run: (stage: string, info: Manifest) => T) {
  const { root, info } = summary(store, id)
  const stage = mkdtempSync(join(store.base, 'check-'))
  try {
    const path = join(stage, sqlite)
    const { hash, size } = databaseHash(join(root, sqlite), path)
    ensure(hash === info.hash, '备份数据库摘要不匹配。')
    const db = new DatabaseSync(path, { readOnly: true, allowExtension: false })
    try {
      db.enableDefensive?.(true)
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
      ensure(
        db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check === 'ok' &&
          !db.prepare('PRAGMA foreign_key_check').get(),
        unsafe,
      )
      ensure(db.prepare('PRAGMA user_version').get()?.user_version === info.version && !running(db), unsafe)
      const { bytes, files } = copyAssets(db, root, stage, true)
      ensure(size + bytes === info.bytes && files === info.files, unsafe)
    } finally {
      db.close()
    }
    return run(stage, info)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

// Both databases have passed the same schema check and migration. Compare
// in primary-key order because VACUUM INTO need not preserve implicit rowids.
function sameRows(current: DatabaseSync, backup: DatabaseSync, table: string, filter = '') {
  // TEXT returned as a JS string can be truncated at embedded NULs. Compare
  // the original bytes and preserve the full range of SQLite integers.
  const columns = current
    .prepare('SELECT name,type,pk FROM pragma_table_info(?) ORDER BY pk,cid')
    .all(table)
  const fields = columns.map(({ name, type }) =>
    type === 'TEXT' ? `CAST("${name}" AS BLOB)` : `"${name}"`,
  )
  const order = columns.filter((c) => c.pk).map((c) => `"${c.name}"`)
  ensure(order.length, unsafe)
  const query = (db: DatabaseSync) => {
    const statement = db.prepare(
      `SELECT ${fields.join(',')} FROM ${table} ${filter} ORDER BY ${order.join(',')}`,
    )
    statement.setReadBigInts(true)
    return statement.iterate()
  }
  const saved = query(backup)
  try {
    for (const row of query(current)) {
      const item = saved.next()
      if (item.done || !isDeepStrictEqual(row, item.value)) return false
    }
    return saved.next().done
  } finally {
    saved.return?.()
  }
}

function checkHistory(current: DatabaseSync, backup: DatabaseSync) {
  // An unassigned request has no task yet. A cleared desk still remembers its
  // owner. Protect these and the exact replay receipts at both restore gates.
  if (hasTable(current, 'project_spaces'))
    ensure(
      sameRows(current, backup, 'project_spaces') &&
        sameRows(current, backup, 'project_desks') &&
        sameRows(
          current,
          backup,
          'commands',
          `WHERE name IN ('/initial-request','/assemble','/space/clear')
             OR (name='create' AND workspace_id IN (SELECT workspace_id FROM project_spaces))`,
        ),
      '按需组队的需求、工位或命令回执与快照不同，不能回退这些记录。',
    )
  if (hasTable(current, 'showcase_pins'))
    ensure(
      sameRows(current, backup, 'showcase_pins') &&
        sameRows(current, backup, 'commands', "WHERE name='showcase.pin'"),
      '成果展示屏或命令回执与快照不同，不能回退这些记录。',
    )
  // Personal filters are deliberately absent from the shared event stream.
  if (hasTable(current, 'filter_views'))
    ensure(
      sameRows(current, backup, 'filter_views') &&
        sameRows(current, backup, 'commands', "WHERE name GLOB 'filter-views/*'"),
      '个人筛选视图或命令回执与快照不同，不能回退这些记录。',
    )
  // A managed project regains local access from these rows on startup.
  // A detached root and an attached read-only root can have the same mode.
  ensure(
    sameRows(current, backup, 'workspace_roots') && sameRows(current, backup, 'detached_roots'),
    '项目授权或移除状态与快照不同，不能回退这些记录。',
  )
  // Rewinding the current policy could make a previously invalidated
  // delivery publishable again. Frozen run policies alone cannot prevent it.
  ensure(
    sameRows(current, backup, 'project_config') &&
      sameRows(current, backup, 'project_isolation') &&
      sameRows(current, backup, 'commands', "WHERE name='isolation' OR name GLOB 'project.configure/*'"),
    '项目验收方案、隔离要求或配置命令回执与快照不同，不能回退这些记录。',
  )
  // The Git intent and command receipt commit before the external operation.
  // An interruption there leaves no new workspace event to advance seq().
  ensure(
    sameRows(current, backup, 'git_operations') &&
      sameRows(
        current,
        backup,
        'commands',
        "WHERE command_id IN (SELECT id FROM git_operations) OR name GLOB 'git:*'",
      ),
    'Git 操作记录或命令回执与快照不同，不能回退这些记录。',
  )
  // Database snapshots do not contain the external version store. Never
  // rewind away a publication receipt or lose track of an outstanding mount.
  for (const table of [
    'version_projects',
    'workspace_leases',
    'revision_checkpoints',
    'version_releases',
    'run_inputs',
    'integration_requests',
    'integration_reviews',
    'integration_versions',
    'quality_policies',
    'quality_suites',
    'quality_receipts',
    'legacy_implementations',
    'branch_cleanups',
    'release_decisions',
  ]) {
    ensure(sameRows(current, backup, table), 'LayerFS 版本记录与快照不同，请停机后恢复整套数据。')
  }
  ensure(
    sameRows(
      current,
      backup,
      'commands',
      `WHERE name='workspace.close' OR command_id IN
       (SELECT command_id FROM branch_cleanups UNION ALL SELECT command_id FROM release_decisions)`,
    ),
    '工作区核对、分支清理或发布裁决的命令回执与快照不同，不能回退这些记录。',
  )
  // Text deliveries have no revision_checkpoints. Protect their source
  // answers, plans, owner decisions and replay receipts at both restore checks.
  ensure(
    sameRows(current, backup, 'general_rounds') &&
      sameRows(current, backup, 'general_steps') &&
      sameRows(current, backup, 'general_deliveries') &&
      sameRows(current, backup, 'tasks', 'WHERE id IN (SELECT task_id FROM general_rounds)') &&
      sameRows(current, backup, 'runs', "WHERE mode='general'") &&
      sameRows(current, backup, 'commands', "WHERE name GLOB 'general.*'"),
    '通用任务的分工、答复、交付或命令回执与快照不同，不能回退这些记录。',
  )
  // A stopped goal may have no active runs. Never allow a prior generation,
  // spent budget or an earlier emergency state to replace today's records.
  for (const table of [
    'emergency_state',
    'emergency_actions',
    'goals',
    'goal_plans',
    'goal_nodes',
    'goal_attempts',
    'goal_jobs',
    'goal_events',
    'project_budget',
    'model_runs',
  ]) {
    ensure(sameRows(current, backup, table), '紧急停止、研发目标或预算用量与快照不同，不能回退这些记录。')
  }
  for (const table of ['learning_proposals', 'learning_events', 'learning_uses']) {
    ensure(sameRows(current, backup, table), '改进策略、审批或试用记录与快照不同，不能回退这些记录。')
  }
  // The immutable audit stores the command ID. Its request digest and
  // idempotent response live in the shared command table.
  ensure(
    sameRows(current, backup, 'commands', 'WHERE command_id IN (SELECT command_id FROM learning_events)'),
    '改进策略的审批命令与快照不同，不能回退这些记录。',
  )
  ensure(
    sameRows(
      current,
      backup,
      'commands',
      `WHERE name IN ('usage.reconcile','project.write')
       OR name GLOB 'import.*' OR name GLOB 'export.*'`,
    ),
    '历史核账、项目授权、导入或导出副本回执与快照不同，不能回退这些记录。',
  )
}
// Publish only one atomic file replacement. Evidence paths are immutable and
// content-addressed by the snapshot DB. Missing files can be safely appended
// first; a crash never makes the old DB point at a replaced or removed file.
function restore(store: Archive, current: DatabaseSync) {
  const path = join(store.base, request)
  const plan = verify(store, path, request, pending)
  ensure(!running(current) && seq(current) === plan.seq, stale)
  return checked(store, plan.id, (stage, info) => {
    ensure(info.hash === plan.hash, unsafe)
    const loaded = openStudio(stage)
    try {
      ensure(!loaded.readOnly && !running(loaded.db), unsafe)
      checkHistory(current, loaded.db)
      if (hasTable(loaded.db, 'accounts'))
        loaded.db.exec(
          'UPDATE accounts SET disabled_at=CAST(unixepoch()*1000 AS INTEGER) WHERE disabled_at IS NULL',
        )
      if (hasTable(loaded.db, 'schedules'))
        loaded.db.exec(
          "UPDATE schedules SET state='cancelled',reason='恢复备份后需重新授权',version=version+1 WHERE state='active'",
        )
      copyAssets(loaded.db, stage, store.data)
      const rollback = snapshot(store, current, 'rollback')
      loaded.db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE')
      current.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE')
      loaded.db.close()
      current.close()
      for (const dir of [stage, store.data]) {
        ensure(!['-wal', '-shm', '-journal'].some((suffix) => stat(join(dir, sqlite) + suffix)), unsafe)
      }
      renameSync(join(stage, sqlite), join(store.data, sqlite))
      return (
        '已恢复本机快照。原数据保存在回滚快照 ' + rollback.id.slice(0, 8) + '，旧访问凭据和计划任务已停用。'
      )
    } finally {
      if (loaded.db.isOpen) loaded.db.close()
    }
  })
}
export async function applyRestore(data: string) {
  if (!stat(data) || !stat(join(data, 'maintenance', request))) return
  ensure(!stat(data)?.isSymbolicLink(), unsafe)
  const target = owned(realpathSync(data), true)
  ensure(target !== sep && target !== realpathSync(homedir()) && stat(join(target, sqlite)), unsafe)
  const lock = lockInstance(target)
  try {
    const store = archive(target)!
    const path = join(store.base, request)
    if (!stat(path)) return
    let message = '未恢复备份。请核对快照完整性，确认没有新增活动后再试。'
    const current = openStudio(target)
    try {
      ensure(!current.readOnly, unsafe)
      message = restore(store, current.db)
    } catch (error) {
      if (error instanceof Problem) message = '未恢复备份。' + error.message
    } finally {
      if (current.db.isOpen) current.db.close()
    }
    // Removing the pending request makes a rejected plan recoverable and
    // prohibits an unattended retry on every subsequent startup.
    unlinkSync(path)
    seal(store, join(store.base, report), report, { message })
  } finally {
    lock.close()
  }
}

function history(store: Archive | undefined) {
  const backups: BackupInfo[] = []
  let unavailable = 0
  if (store)
    for (const id of readdirSync(store.backups)) {
      if (!z.uuid().safeParse(id).success) continue
      try {
        const { hash: _, ...info } = summary(store, id).info
        backups.push(info)
      } catch {
        unavailable++
      }
    }
  backups.sort((a, b) => b.createdAt - a.createdAt)
  const scheduled =
    store && stat(join(store.base, request))
      ? verify(store, join(store.base, request), request, pending).id
      : null
  const last =
    store && stat(join(store.base, report))
      ? verify(store, join(store.base, report), report, result).message
      : ''
  const latest = backups.find((item) => item.kind === 'rollback')
  const candidates: CleanupInfo[] = backups
    .slice(3)
    .filter((item) => item !== latest && item.id !== scheduled)
    .map((item) => ({
      id: 'backup:' + item.id,
      kind: 'backup',
      createdAt: item.createdAt,
      bytes: item.bytes,
      label: (item.kind === 'rollback' ? '旧回滚快照 ' : '旧手动快照 ') + item.id.slice(0, 8),
    }))
  return { backups, unavailable, pending: scheduled, last, candidates }
}
function treeSize(path: string, worktree = false) {
  let total = 0
  for (const name of readdirSync(path)) {
    const info = stat(join(path, name))
    if (name.toLowerCase() === '.git') ensure(worktree && info?.isFile(), unsafe)
    ensure(info && (info.isDirectory() || (info.isFile() && info.nlink === 1)), unsafe)
    total += info.isFile() ? info.size : treeSize(join(path, name))
  }
  return total
}
type Copy = { item: CleanupInfo; rootId: string; root: string; cwd: string }
async function orphaned(offices: Offices, w: string): Promise<Copy[]> {
  const s = offices.store,
    found: Copy[] = []
  if (offices.backend.versions) return found
  const { managed } = await import('../checkout/git.js')
  const parent = join(s.data, 'copies', w)
  if (!stat(parent)) return found
  owned(parent)
  for (const name of readdirSync(parent)) {
    const id = name.replace(/^verify-/, '')
    if (!z.uuid().safeParse(id).success || s.one('SELECT 1 FROM runs WHERE id=?', id)) continue
    try {
      const cwd = owned(join(parent, name)),
        meta = owned(cwd + '.pine')
      const createdAt = Math.floor(stat(cwd)!.mtimeMs)
      if (createdAt > Date.now() - 24 * 3600_000) continue
      const copy = await managed(cwd)
      const root = s.need<{ id: string }>(
        'SELECT id FROM workspace_roots WHERE workspace_id=? AND root_path=?',
        w,
        copy.root,
      )
      offices.root(w, root.id)
      found.push({
        rootId: root.id,
        root: copy.root,
        cwd,
        item: {
          id: 'copy:' + id,
          kind: 'copy',
          label: '无运行关联的临时副本 ' + id.slice(0, 8),
          createdAt,
          bytes: treeSize(cwd, true) + treeSize(meta),
        },
      })
    } catch {
      /* Unavailable, ambiguous or damaged copies remain untouched. */
    }
  }
  return found
}
export class Maintenance {
  private locked = false
  constructor(private readonly offices: Offices) {}
  private get s() {
    return this.offices.store
  }
  private idle() {
    ensure(!this.offices.busy && !running(this.s.db), busy)
  }
  private async details(w: string) {
    const s = this.s
    s.office(w)
    const state = history(archive(s.data))
    const copies = await orphaned(this.offices, w)
    const candidates = [...state.candidates, ...copies.map((entry) => entry.item)]
    const snapshot: MaintenanceState = {
      ...state,
      candidates,
      offices: count(s.db, 'workspaces'),
      tasks: count(s.db, 'tasks'),
      evidence: count(s.db, 'artifacts'),
      busy: this.offices.busy || running(s.db),
      token: sha(JSON.stringify([w, seq(s.db), state, candidates])),
    }
    return { snapshot, copies }
  }
  async state(w: string) {
    return (await this.details(w)).snapshot
  }
  async run(w: string, input: MaintenanceInput) {
    const s = this.s,
      op = 'maintenance'
    s.office(w)
    const prior = s.replay<{ message: string }>(w, op, input)
    if (prior) return prior
    ensure(!this.locked, '正在处理其他数据维护请求。')
    this.locked = true
    try {
      const { snapshot: view, copies } = await this.details(w)
      if ('token' in input) ensure(view.token === input.token, stale)
      if (input.action !== 'cancel' && input.action !== 'verify') this.idle()
      const store = archive(s.data, true)!
      const next = join(store.base, request)
      let message: string
      if (input.action === 'cancel') {
        ensure(view.pending === input.id, stale)
        unlinkSync(next)
        message = '已取消下次启动时的恢复。'
      } else if (input.action === 'verify') {
        checked(store, input.id, () => undefined)
        return { message: '已核对快照签名、数据库、交付证据与预览截图，内容完整。' }
      } else {
        ensure(!view.pending, '已有待恢复快照，请先取消恢复。')
        if (input.action === 'create') {
          const backup = snapshot(store, s.db, 'manual')
          message = '本机快照 ' + backup.id.slice(0, 8) + ' 已保存，共 ' + backup.files + ' 份证据与截图。'
        } else if (input.action === 'restore') {
          const hash = checked(store, input.id, (stage, info) => {
            const loaded = openStudio(stage)
            try {
              ensure(!loaded.readOnly && !running(loaded.db), unsafe)
              checkHistory(s.db, loaded.db)
            } finally {
              loaded.db.close()
            }
            return info.hash
          })
          message = '已安排下次启动时恢复全部办公室。请停止其他操作，关闭并重新启动工作室。'
          const receipt = s.command(w, op, input, () => {
            s.event(w, 'maintenance.restore', message)
            seal(store, next, request, { id: input.id, hash, seq: seq(s.db) })
            return { message }
          })
          return receipt.data
        } else {
          const ids = new Set(input.items)
          const targets = view.candidates.filter((item) => ids.has(item.id))
          ensure(targets.length === ids.size && ids.size === input.items.length, stale)
          const remove = copies.filter((copy) => ids.has(copy.item.id))
          const snapshots = targets
            .filter((item) => item.kind === 'backup')
            .map((item) => item.id.slice('backup:'.length))
          for (const id of snapshots) checked(store, id, () => undefined)
          if (remove.length)
            await this.offices.withRoots(w, [...new Set(remove.map((item) => item.rootId))], async () => {
              for (const item of remove) {
                ensure(!s.one('SELECT 1 FROM runs WHERE id=?', item.item.id.slice(5)), stale)
                await (await import('../checkout/git.js')).cleanup(item.root, item.cwd)
              }
            })
          for (const id of snapshots) {
            const { root } = summary(store, id)
            ensure(dirname(root) === store.backups && relative(store.backups, root) === id, unsafe)
            rmSync(root, { recursive: true })
          }
          message = '已清理 ' + targets.length + ' 项旧快照或无关联副本。'
        }
      }
      return s.command(w, op, input, () => {
        s.event(w, 'maintenance.' + input.action, message)
        return { message }
      }).data
    } finally {
      this.locked = false
    }
  }
}
