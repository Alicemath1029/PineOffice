import { DatabaseSync } from 'node:sqlite'
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { checkInstance, managedSchema, preflightManaged } from './managed.js'
import { migrations } from './migrations.js'
import { bindLegacyReports } from './reports-v1.js'

const invalid = '数据库校验未通过，请恢复最近备份。'
const unknown = '无法识别此工作室的数据库结构，请检查数据目录或恢复备份。'
const unsafe = '数据库和日志必须是当前用户拥有的独立普通文件，不能使用链接。'

// The directory itself has already passed its ownership and mode checks.
// Include SQLite sidecars: SQLite may open them before the first statement.
function fileInfo(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())))
    throw new Error(unsafe)
  return stat
}

function safeFiles(path: string) {
  for (const suffix of ['-journal', '-wal', '-shm']) fileInfo(path + suffix)
  return fileInfo(path)
}

function openPrivate(path: string, readOnly = false) {
  const existing = safeFiles(path)
  if (readOnly && !existing) throw new Error(invalid)
  // Closing a plain fd on an existing SQLite file could release this
  // process's POSIX advisory locks. Only reserve completely new files.
  if (!existing)
    closeSync(
      openSync(path, constants.O_NOFOLLOW | constants.O_RDWR | constants.O_CREAT | constants.O_EXCL, 0o600),
    )
  const opened = existing ?? safeFiles(path)
  if (!opened) throw new Error(unsafe)
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly, allowExtension: false })
    const after = safeFiles(path)
    if (!after || after.dev !== opened.dev || after.ino !== opened.ino) throw new Error(unsafe)
    db.enableDefensive?.(true)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000')
    if (readOnly) db.exec('PRAGMA query_only=ON')
    return db
  } catch (error) {
    db?.close()
    throw error
  }
}

export function lockInstance(data: string, managed = false) {
  if (managed) preflightManaged(data)
  const lock = openPrivate(join(data, 'instance.sqlite'))
  // Avoid blocking the event loop while another local instance owns the lock.
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
  } catch {
    lock.close()
    throw new Error('这间工作室已有服务在运行。请使用原窗口，或选择其他数据目录。')
  }
  try {
    checkInstance(data, managed)
    return lock
  } catch (error) {
    lock.close()
    throw error
  }
}

// The version number alone is not a sufficient identifier. Recreate the
// published schema in memory, including all triggers and explicit indexes.
type Schema = Map<string, string>
const expected = new Map<number, Schema>()
function schema(db: DatabaseSync): Schema {
  const rows = db
    .prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'")
    .all()
  return new Map(
    rows.map((row) => [row.type + '/' + String(row.name), String(row.sql).replace(/\s+/g, ' ').trim()]),
  )
}
function reference(version: number): Schema {
  const cached = expected.get(version)
  if (cached) return cached
  const scratch = new DatabaseSync(':memory:')
  try {
    for (const sql of migrations.slice(0, version)) scratch.exec(sql)
    const result = schema(scratch)
    expected.set(version, result)
    return result
  } finally {
    scratch.close()
  }
}

function currentVersion(db: DatabaseSync) {
  const v = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (v > migrations.length) throw new Error('数据库版本较新，请升级工作室后再打开。')
  if (!Number.isInteger(v) || v < 0) throw new Error(unknown)
  return v
}

export function validate(db: DatabaseSync, version: number) {
  if (currentVersion(db) !== version) throw new Error(invalid)
  const actual = schema(db)
  const known = reference(version)
  for (const [key, definition] of known) if (actual.get(key) !== definition) throw new Error(unknown)
  for (const [key, definition] of actual) {
    if (known.has(key)) continue
    // An interrupted or hand-applied v2 update can leave a conflicting table
    // alongside a valid v1. It must never grant a report association.
    if (version === 1 && key === 'table/reports' && /^CREATE TABLE reports\s*\(/i.test(definition)) continue
    throw new Error(unknown)
  }
  if (
    db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' ||
    db.prepare('PRAGMA foreign_key_check').get()
  )
    throw new Error(invalid)
}

function backup(db: DatabaseSync, data: string, version: number) {
  const temp = mkdtempSync(join(data, '.pine-backup-'))
  const file = join(temp, 'copy.sqlite')
  try {
    const fd = openSync(
      file,
      constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    )
    try {
      db.prepare('VACUUM INTO ?').run(file)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    const copy = openPrivate(file, true)
    try {
      validate(copy, version)
    } finally {
      copy.close()
    }
    let stamp = Date.now()
    const dest = () => join(data, 'backup-v' + version + '-' + stamp + '.sqlite')
    while (lstatSync(dest(), { throwIfNoEntry: false })) stamp++
    renameSync(file, dest())
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function upgrade(db: DatabaseSync, data: string, version: number, target: number) {
  if (version > 0) backup(db, data, version)
  db.exec('BEGIN IMMEDIATE')
  try {
    if (currentVersion(db) !== version) throw new Error(invalid)
    for (let index = version; index < target; index++) {
      db.exec(migrations[index])
      if (index === 1 && version === 1) bindLegacyReports(db, data)
      db.exec('PRAGMA user_version=' + (index + 1))
    }
    validate(db, target)
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export function openStudio(data: string, managed = false) {
  const path = join(data, 'studio.sqlite')
  const original = safeFiles(path)
  let db = openPrivate(path)
  try {
    const version = currentVersion(db)
    // Rehearsal instances share the controller's pinned schema. Only a new
    // managed database may be initialized, never migrate a previous instance.
    const target = managed ? managedSchema : migrations.length
    if (managed && (target > migrations.length || (original && version !== target)))
      throw new Error('受管模式拒绝自动迁移或降级，仅接受数据库 v' + target + '。')
    // Empty initial database files are recoverable after an interrupted first
    // installation. A nonempty unversioned legacy file is never initialized.
    if (!version && original?.size) throw new Error(unknown)
    validate(db, version)
    if (
      managed &&
      original &&
      !db
        .prepare(
          `SELECT 1 FROM workspace_storage
       WHERE kind='layerfs' AND EXISTS(SELECT 1 FROM workspaces)
       AND EXISTS(SELECT 1 FROM workspace_roots WHERE sample=1)
       AND EXISTS(SELECT 1 FROM version_projects)`,
        )
        .get()
    )
      throw new Error('受管测试数据库未完成初始化。')
    db.exec('PRAGMA synchronous=FULL')
    if (version < target) {
      try {
        upgrade(db, data, version, target)
      } catch (error) {
        // SQLite rolls back the entire batch, including all PRAGMA user_version
        // writes. Re-open the original file by name and revalidate before reads.
        if (!version) throw error
        db.close()
        db = openPrivate(path, true)
        validate(db, version)
        return { db, version, readOnly: true }
      }
    }
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
    return { db, version: target, readOnly: false }
  } catch (error) {
    if (db.isOpen) db.close()
    throw error
  }
}
