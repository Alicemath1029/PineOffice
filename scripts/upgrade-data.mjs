// Test-host preflight. The controller never imports migrations from the
// candidate or opens the application database for writing.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hash } from './self-policy.mjs'

// Pinned from a fresh application of migrations 1..13. Changing a supported
// schema requires a new controller policy and compatibility rehearsal.
export const managedSchemaHash = 'bad8acc781b81cf488842bd60d5d450a6b2f7ebcbef905a12e4bba81bace0fbd'
const schema = 13
const expected = { schema, schemaHash: managedSchemaHash }

export function schemaHash(db) {
  const objects = db.prepare(`SELECT type,name,tbl_name,sql FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name`)
  objects.setReturnArrays(true)
  return createHash('sha256').update(JSON.stringify(objects.all())).digest('hex')
}

export function checkMigration(from, to) {
  for (const side of [from, to]) {
    if (side?.schema !== schema || side.schemaHash !== managedSchemaHash)
      throw new Error('数据版本或结构不兼容，禁止在线迁移、降级或覆盖数据。')
  }
}

// Use an unambiguous per-row encoding. SQLite TEXT can contain NUL and
// INTEGER can exceed JS safe integers. Hash the original bytes and full 64 bits.
function fingerprint(db) {
  const hash = createHash('sha256').update(managedSchemaHash)
  const tables = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
  )
  const columns = db.prepare('SELECT name,type FROM pragma_table_info(?) ORDER BY cid')
  for (const { name } of tables.all()) {
    hash.update(JSON.stringify(name) + '\n')
    const fields = columns
      .all(name)
      .map(({ name: key, type }) => (type === 'TEXT' ? `CAST("${key}" AS BLOB)` : `"${key}"`))
    const rows = db.prepare(`SELECT rowid,${fields.join(',')} FROM "${name}" ORDER BY rowid`)
    rows.setReturnArrays(true)
    rows.setReadBigInts(true)
    for (const row of rows.iterate()) {
      const values = row.map((v) => {
        if (v === null) return null
        if (v instanceof Uint8Array) return 'b' + Buffer.from(v).toString('base64')
        if (typeof v === 'bigint') return 'i' + v
        if (typeof v === 'number') return 'r' + String(v)
        throw new Error('遇到无法核验的数据类型。')
      })
      hash.update(JSON.stringify(values) + '\n')
    }
  }
  return hash.digest('hex')
}

const stat = (path) => lstatSync(path, { throwIfNoEntry: false })
const owned = (s) => s && (!process.getuid || s.uid === process.getuid())
const ordinary = (s) => owned(s) && s.isFile() && s.nlink === 1
const unsafe = '受管演练目录或文件不安全。'
function files(file) {
  for (const ext of ['-journal', '-wal', '-shm']) {
    const side = stat(file + ext)
    if (side && !ordinary(side)) throw new Error(unsafe)
  }
  const info = stat(file)
  if (!ordinary(info)) throw new Error(unsafe)
  return info
}

function open(file, readOnly) {
  const before = files(file)
  const db = new DatabaseSync(file, { readOnly, allowExtension: false })
  try {
    const after = files(file)
    if (before.dev !== after.dev || before.ino !== after.ino) throw new Error(unsafe)
    db.enableDefensive?.(true)
    db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function managed(data) {
  const file = join(data, '.pine-managed.json')
  const marker = stat(file)
  const binding = JSON.stringify({ format: 1, data })
  if (
    !ordinary(marker) ||
    marker.mode & 0o077 ||
    marker.size !== Buffer.byteLength(binding) ||
    readFileSync(file, 'utf8') !== binding
  )
    throw new Error('缺少有效的受管演练目录标记。')
  const maintenance = join(data, 'maintenance')
  const state = stat(maintenance)
  if (state && (!state.isDirectory() || stat(join(maintenance, 'pending.json'))))
    throw new Error('工作室存在待恢复快照。')
  const layer = stat(join(data, 'layerfs'))
  if (
    !owned(layer) ||
    !layer.isDirectory() ||
    layer.mode & 0o077 ||
    !stat(join(data, 'storefront'))?.isDirectory()
  )
    throw new Error(unsafe)
}

function ready(db, data) {
  if (
    db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' ||
    db.prepare('PRAGMA foreign_key_check').get()
  )
    throw new Error('受管数据库完整性或外键校验失败。')
  const root = db
    .prepare(
      `SELECT r.workspace_id AS id, p.initial_id, p.project FROM workspace_roots r
    JOIN version_projects p ON p.origin=r.root_path AND p.identity=r.identity
    WHERE r.root_path=? AND r.sample=1 AND r.access_mode='write' AND r.is_primary=1 AND p.identity='layerfs:'||p.project
    AND r.workspace_id=(SELECT id FROM workspaces ORDER BY rowid LIMIT 1)
    AND (SELECT count(*) FROM workspace_roots)=1 AND (SELECT count(*) FROM version_projects)=1
    AND (SELECT kind FROM workspace_storage WHERE singleton=1)='layerfs'`,
    )
    .get(join(data, 'storefront'))
  if (!root || !/^pine\/p[0-9a-f]{32}$/.test(root.project) || !/^[0-9a-f]{66}$/.test(root.initial_id))
    throw new Error('受管演练数据未就绪或包含额外项目。')
  if (!db.prepare('SELECT 1 FROM emergency_state WHERE singleton=1 AND stopped=0').get())
    throw new Error('紧急停止尚未解除。')
  if (
    db
      .prepare(
        `SELECT 1 FROM runs WHERE followup IS NOT NULL OR status IN
      ('queued','starting','running','waiting_approval','cancelling','unknown')
    UNION ALL SELECT 1 FROM tasks WHERE status='active'
    UNION ALL SELECT 1 FROM approvals WHERE status='pending'
    UNION ALL SELECT 1 FROM project_preview WHERE status='running'
    UNION ALL SELECT 1 FROM workspace_leases WHERE state<>'closed'
    UNION ALL SELECT 1 FROM version_releases l WHERE state='pending' OR
      (state='unknown' AND NOT EXISTS(SELECT 1 FROM release_decisions d WHERE d.revision_id=l.revision_id))
    UNION ALL SELECT 1 FROM branch_cleanups WHERE state='unknown'
    UNION ALL SELECT 1 FROM git_operations WHERE state='unconfirmed'
    UNION ALL SELECT 1 FROM schedules WHERE state='active'
    UNION ALL SELECT 1 FROM goals WHERE status='running'
    LIMIT 1`,
      )
      .get()
  )
    throw new Error('受管演练数据有在途任务或结果待核对。')
  return root.id
}

// The v13 create transaction inserts the office and its command receipt
// atomically. Never infer the outcome from an office name alone.
function writeResult(db, intent) {
  const { commandId, requestDigest } = intent
  const digest = (name) => hash([null, 'create', { commandId, name, roots: [] }])
  const row = db
    .prepare(
      `SELECT c.*, w.name office FROM commands c
    JOIN workspaces w ON w.id=c.workspace_id WHERE command_id=?`,
    )
    .get(commandId)
  if (!row) {
    for (const { name } of db.prepare('SELECT name FROM workspaces').iterate())
      if (digest(name) === requestDigest) throw new Error('同名办公室缺少匹配回执，须保留现场。')
    return { outcome: 'absent' }
  }
  if (
    row.name !== 'create' ||
    row.request_digest !== requestDigest ||
    digest(row.office) !== requestDigest ||
    row.result_json !== JSON.stringify({ id: row.workspace_id })
  )
    throw new Error('写入命令与受管数据不一致。')
  return { outcome: 'committed', workspaceId: row.workspace_id }
}

export function inspectData(data, intent) {
  const dir = stat(data)
  if (!owned(dir) || !dir.isDirectory() || dir.mode & 0o077 || realpathSync(data) !== data)
    throw new Error(unsafe)
  const lock = open(join(data, 'instance.sqlite'), false)
  try {
    try {
      lock.exec('BEGIN EXCLUSIVE')
    } catch {
      throw new Error('受管目录仍被占用或锁不可用。')
    }
    managed(data)
    const db = open(join(data, 'studio.sqlite'), true)
    try {
      db.exec('PRAGMA query_only=ON; BEGIN')
      const actual = {
        schema: db.prepare('PRAGMA user_version').get().user_version,
        schemaHash: schemaHash(db),
      }
      checkMigration(actual, expected)
      const identity = ready(db, data)
      const result = intent ? { write: writeResult(db, intent) } : {}
      return { ...actual, identity, fingerprint: fingerprint(db), ...result }
    } finally {
      db.close()
    }
  } finally {
    lock.close()
  }
}
