import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { ImportReview } from '../../../packages/shared/index.js'
import { ensure, sha, uid, redact, type Store } from '../store/index.js'
import type { WorkspaceBackend, VersionStore } from '../workspace/backend.js'
import { scan } from '../workspace/tree.js'
import type { PendingImport, ImportDecision } from '../../../packages/shared/versions.js'
import type { DatabaseSync } from 'node:sqlite'
import type { Grant, Offices } from './offices.js'

type Project = { identity: string; project: string; initialId: string }
type Selection = { w: string; input: { commandId: string; review?: ImportReview & { confirmed: true } } }

export function nativeProject(s: Store, origin: string) {
  const row = s.one<Project>(
    'SELECT identity,project,initial_id FROM version_projects WHERE origin=?',
    origin,
  )
  if (row) ensure(row.identity === 'layerfs:' + row.project, '版本项目身份不一致。')
  return row
}

// An old or interrupted picker can leave an unregistered version. Compare a
// private export and a fresh staged input, without replacing either tree.
async function reviewImport(
  s: Store,
  versions: VersionStore,
  root: string,
  row: Project,
): Promise<ImportReview> {
  const { project, initialId } = row
  ensure((await versions.head(project)) === initialId, '未登记项目的正式版本已改变，请先核对存储记录。')
  const temp = await mkdtemp(join(s.data, 'observe-'))
  try {
    const stage = join(temp, 'stage'),
      saved = join(temp, 'saved')
    await mkdir(stage, { mode: 0o700 })
    await versions.export({ project, branch: 'main', commit: initialId }, saved)
    const prior = await scan(saved)
    const current = await scan(root, stage, true)
    ensure((await versions.head(project)) === initialId, '未登记项目的正式版本已改变，请重新核对。')
    return { project, initialId, stored: prior.digest, current: current.digest }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

// A successful import alone does not authorize a later grant. A picker must
// have completed its separate office command, even after a process restart.
function prepared(s: Store, origin: string, row: Project) {
  return s.one(
    `SELECT 1 FROM commands c WHERE c.name='import.result'
       AND json_extract(c.result_json,'$.origin')=? AND json_extract(c.result_json,'$.identity')=?
       AND json_extract(c.result_json,'$.initialId')=?
       AND (json_extract(c.result_json,'$.cli')=1 OR EXISTS(
         SELECT 1 FROM commands p WHERE p.command_id=json_extract(c.result_json,'$.request')
           AND p.name='pick' AND p.workspace_id=c.workspace_id AND json_extract(p.result_json,'$.id')=?))`,
    origin,
    row.identity,
    row.initialId,
    'root_' + sha(row.identity).slice(0, 24),
  )
}

export async function projectIdentity(
  s: Store,
  backend: WorkspaceBackend,
  root: string,
  grant: Grant,
  sample: boolean,
  registered: string | undefined,
  guard: () => void,
  selection?: Selection,
): Promise<string | { review: ImportReview | null }> {
  const versions = backend.versions
  const approval = selection?.input.review
  if (!versions || sample) {
    ensure(!approval, '仅能核对本机导入项目。')
    return backend.identify(root, grant.source, guard)
  }
  const existing = nativeProject(s, root)
  const origin = sha(root)
  if (registered || (existing && prepared(s, origin, existing))) {
    ensure(!approval, '原目录或登记状态已改变，请重新核对。')
    ensure(
      existing && (!registered || existing.identity === registered),
      '项目存储记录丢失，请从完整备份恢复。',
    )
    return existing.identity
  }
  const owner =
    selection?.w ?? s.need<{ id: string }>('SELECT id FROM workspaces ORDER BY rowid LIMIT 1').id
  const request = selection?.input.commandId ?? uid()
  const ref = { origin, request, cli: !selection, write: grant.write }
  let pending = s.one<{ project: string; digest: string; id: string; request: string }>(
    `SELECT command_id id,json_extract(result_json,'$.request') request,json_extract(result_json,'$.project') project,json_extract(result_json,'$.digest') digest
     FROM commands WHERE name='import.intent' AND json_extract(result_json,'$.origin')=? ORDER BY rowid DESC LIMIT 1`,
    origin,
  )
  if (
    pending &&
    !existing &&
    s.one(
      "SELECT 1 FROM commands WHERE name='import.absent' AND json_extract(result_json,'$.intentId')=?",
      pending.id,
    )
  ) {
    if (!selection) return { review: null }
    ensure(versions.hasProject, '存储不支持核对导入状态。')
    if (!(await versions.hasProject(pending.project))) {
      ensure(request !== pending.request, '原导入已经关闭，请另行发起。')
      pending = undefined
    }
    guard()
  }
  if (existing || pending) {
    if (!selection) return { review: null }
    // Never retry project init after a lost response. Query the exact project
    // recorded before the call, and require the staged digest to match.
    if (!existing && versions.hasProject)
      ensure(
        await versions.hasProject(pending!.project),
        '尚未找到已创建的项目，请在本机版本中心核对未完成的导入。',
      )
    const row = existing ?? {
      project: pending!.project,
      identity: 'layerfs:' + pending!.project,
      initialId: await versions.head(pending!.project),
    }
    const review = await reviewImport(s, versions, root, row)
    guard()
    ensure(
      !pending || (pending.project === row.project && review.stored === pending.digest),
      '导入意图与存储内容不一致，请保留现场。',
    )
    if (!approval) return { review }
    ensure(
      isDeepStrictEqual(approval, { ...review, confirmed: true }),
      '原目录或历史版本已改变，请重新核对。',
    )
    return s.command(owner, 'import.result', { commandId: uid() }, () => {
      if (!existing)
        s.run(
          'INSERT INTO version_projects(origin,project,identity,initial_id) VALUES(?,?,?,?)',
          root,
          row.project,
          row.identity,
          row.initialId,
        )
      return { ...ref, ...row, review }
    }).data.identity
  }
  ensure(!approval, '原目录或登记状态已改变，请重新核对。')
  const identity = await backend.identify(root, grant.source, guard, (project, digest) => {
    s.command(owner, 'import.intent', { commandId: uid() }, () => ({ ...ref, project, digest }))
  })
  const row = nativeProject(s, root)
  ensure(row && row.identity === identity, '未找到导入记录。')
  s.command(owner, 'import.result', { commandId: uid() }, () => ({ ...ref, ...row }))
  return identity
}

export function pendingImports(db: DatabaseSync, w?: string): PendingImport[] {
  return db
    .prepare(
      `SELECT a.command_id "intentId",json_extract(a.result_json,'$.project') project,
    json_extract(a.result_json,'$.digest') digest FROM commands a
    WHERE a.name='import.intent' AND (? IS NULL OR a.workspace_id=?)
    AND NOT EXISTS (SELECT 1 FROM commands b WHERE b.name='import.absent'
      AND b.workspace_id=a.workspace_id AND json_extract(b.result_json,'$.intentId')=a.command_id
      AND json_extract(b.result_json,'$.digest')=json_extract(a.result_json,'$.digest')
      AND json_extract(b.result_json,'$.project')=json_extract(a.result_json,'$.project'))
    AND NOT EXISTS (SELECT 1 FROM commands b JOIN version_projects p
      ON p.project=json_extract(b.result_json,'$.project') AND p.initial_id=json_extract(b.result_json,'$.initialId')
      WHERE b.name='import.result' AND p.project=json_extract(a.result_json,'$.project')
      AND json_extract(b.result_json,'$.origin')=json_extract(a.result_json,'$.origin'))`,
    )
    .all(w ?? null, w ?? null) as PendingImport[]
}

export async function confirmMissingImport(o: Offices, w: string, input: ImportDecision) {
  const s = o.store,
    name = 'import.absent'
  const prior = s.replay<PendingImport>(w, name, input)
  if (prior) return prior
  const check = () => {
    ensure(!o.busy && input.settled && input.confirmed, '请先确认导入进程已经停止。')
    const item = pendingImports(s.db, w).find((row) => row.intentId === input.intentId)
    ensure(
      item &&
        item.project === input.project &&
        item.digest === input.digest &&
        !s.one('SELECT 1 FROM version_projects WHERE project=?', input.project),
      '导入状态已变化，请重新核对。',
    )
  }
  check()
  const versions = o.backend.versions
  ensure(
    versions?.hasProject && !(await versions.hasProject(input.project)),
    '已找到项目，请在办公室设置中重新选择原目录核对内容。',
  )
  return s.command(w, name, input, () => {
    check()
    s.event(w, 'import.closed', '本机所有者确认导入未创建项目，已结束核对。')
    return {
      intentId: input.intentId,
      project: input.project,
      digest: input.digest,
      reason: redact(input.reason),
      actor: 'local-owner',
      decidedAt: Date.now(),
    }
  }).data
}
