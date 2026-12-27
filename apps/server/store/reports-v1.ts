import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

// The labels and serialization here belong to the v1 report format. Do not
// import current UI translations or assume a report refers to the latest run.
const labels: Record<string, string> = {
  mobile: '手机端 · 390 × 844',
  desktop: '桌面端 · 1440 × 900',
  rebuild: '补丁重建',
}
const outcomes: Record<string, string> = { passed: '通过', failed: '未通过', error: '环境异常' }
const safeId = /^[a-zA-Z0-9_-]{1,90}$/

interface Legacy {
  id: string
  relative_path: string
  digest: string
  run_id: string
  workspace_id: string
  title: string
  acceptance_json: string
  task_id: string
  revision_id: string
  files_json: string
  base_commit: string
  tree_hash: string
  attempt: number
}
interface Check {
  case_id: string
  status: string
  summary: string
}

function readReport(data: string, row: Legacy) {
  if (!safeId.test(row.workspace_id) || !safeId.test(row.run_id)) return
  const expected = join('artifacts', row.workspace_id, row.run_id, 'report.txt')
  if (row.relative_path !== expected) return
  const file = join(data, expected)
  try {
    if (realpathSync(file) !== file) return
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > 12 * 1024 * 1024) return
      const bytes = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const read = readSync(fd, bytes, offset, bytes.length - offset, offset)
        if (!read) return
        offset += read
      }
      if (bytes.includes(0) || createHash('sha256').update(bytes).digest('hex') !== row.digest) return
      return bytes
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return
    throw error
  }
}

function legacyText(row: Legacy, suite: string, checks: Check[]) {
  const required: unknown = JSON.parse(row.acceptance_json)
  const files: unknown = JSON.parse(row.files_json)
  if (!Array.isArray(required) || !required.length || !required.every((name) => typeof name === 'string'))
    return
  if (!Array.isArray(files) || !files.every((file) => typeof file === 'string')) return
  const passed = required.every((name) => checks.some((c) => c.case_id === name && c.status === 'passed'))
  const summary = passed ? '验收项目已通过，请复核补丁。' : '验收项目未通过，请查看证据后返工。'
  return [
    row.title,
    '基线 ' + row.base_commit,
    '版本 ' + row.tree_hash,
    '验证 ' + suite,
    summary,
    ...checks.map((c) => (labels[c.case_id] ?? c.case_id) + ' · ' + outcomes[c.status] + '　' + c.summary),
    '变更文件',
    ...files,
  ].join('\n')
}

/**
 * Keep every existing artifact in the vault, even when it is missing or its
 * provenance is ambiguous. Only byte-for-byte verified v1 reports are eligible
 * as acceptance evidence. Rejected reports require a fresh verification.
 */
export function bindLegacyReports(db: DatabaseSync, data: string) {
  const reports = db.prepare(`SELECT a.id,a.relative_path,a.digest,a.run_id,a.revision_id,
        t.title,t.workspace_id,t.acceptance_json,v.task_id,v.base_commit,v.tree_hash,v.files_json,r.attempt
      FROM artifacts a
      JOIN revisions v ON a.revision_id=v.id
      JOIN tasks t ON t.id=v.task_id
      JOIN runs r ON r.id=a.run_id AND r.revision_id=v.id AND r.task_id=t.id
        AND r.workspace_id=t.workspace_id AND r.base=v.base_commit
      JOIN runs source ON source.id=v.source_run_id AND source.task_id=t.id
        AND source.workspace_id=t.workspace_id AND source.base=v.base_commit
      WHERE a.kind='report' AND r.kind='review' AND r.mode='report' AND r.status='completed'
        AND source.kind='implementation' AND source.status='completed'`)
  const suite = db.prepare(`SELECT id FROM runs WHERE id=? AND task_id=? AND workspace_id=?
    AND revision_id=? AND base=? AND kind='verification' AND mode='verify'
    AND status='completed' AND attempt<?`)
  const checks = db.prepare('SELECT * FROM checks WHERE run_id=? AND revision_id=?')
  const associations = new Map<string, string | null>()
  for (const row of reports.iterate() as unknown as Iterable<Legacy>) {
    const bytes = readReport(data, row)
    if (!bytes) continue
    const prefix = [row.title, '基线 ' + row.base_commit, '版本 ' + row.tree_hash, '验证 '].join('\n')
    const content = bytes.toString('utf8')
    if (!content.startsWith(prefix)) continue
    const suiteId = content.slice(prefix.length, content.indexOf('\n', prefix.length))
    if (
      !safeId.test(suiteId) ||
      !suite.get(suiteId, row.task_id, row.workspace_id, row.revision_id, row.base_commit, row.attempt)
    )
      continue
    const entries = checks.all(suiteId, row.revision_id) as unknown as Check[]
    if (!entries.length) continue
    const expected = legacyText(row, suiteId, entries)
    if (!expected || !bytes.equals(Buffer.from(expected))) continue
    associations.set(suiteId, associations.has(suiteId) ? null : row.id)
  }
  const insert = db.prepare('INSERT INTO reports(artifact_id,suite_id) VALUES (?,?)')
  for (const [suiteId, artifactId] of associations) if (artifactId !== null) insert.run(artifactId, suiteId)
}
