import { lstatSync, readdirSync, realpathSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  type ExportDecision,
  type ExportState,
  type ExportReceipt,
  exportReceipt,
} from '../../../packages/shared/versions.js'
import { directoryStamp, isMissing } from '../checkout/io.js'
import { ensure, sha, uid, redact, type DbRun } from '../store/index.js'
import { scanPreserved } from '../workspace/tree.js'
import { workDir } from './control.js'
import type { Scheduler } from './scheduler.js'

const changed = '导出副本的位置、内容或身份已变化，请重新核对。'
const unsafe = '目录归属、挂载或链接异常，请先在本机核对现场。'
const name = 'export.close'
const intent = 'export.preserve'

function stat(path: string) {
  try {
    return lstatSync(path, { bigint: true })
  } catch (e) {
    if (!isMissing(e)) throw e
  }
}

function folder(data: string, path: string) {
  const st = stat(path)
  ensure(
    st &&
      st.isDirectory() &&
      st.dev === stat(data)?.dev &&
      (!process.getuid || st.uid === BigInt(process.getuid())) &&
      realpathSync.native(path) === path,
    unsafe,
  )
  return { node: sha([st.dev, st.ino].join('/')), stamp: directoryStamp(st) }
}

function purpose(run: DbRun) {
  ensure(
    run.kind !== 'implementation' && (run.mode === 'read' || run.mode === 'verify'),
    '仅能核对只读和验证副本。',
  )
  return run.mode
}

export class ExportRecovery {
  constructor(private queue: Scheduler) {}
  private get s() {
    return this.queue.s
  }
  record(run: DbRun, event: 'open' | 'release') {
    if (!this.queue.offices.backend.versions || !['read', 'verify'].includes(run.mode)) return
    const cwd = workDir(this.s, run)
    const node = event === 'open' ? folder(this.s.data, cwd).node : undefined
    if (event === 'release' && (stat(cwd) || !this.receipt(run, 'export.open'))) return
    this.s.command(run.workspaceId, 'export.' + event, { commandId: uid() }, () => ({
      runId: run.id,
      purpose: purpose(run),
      node,
      at: Date.now(),
    }))
  }
  private receipt(run: DbRun, type: string) {
    const row = this.s.one<{ resultJson: string }>(
      "SELECT result_json FROM commands WHERE workspace_id=? AND name=? AND json_extract(result_json,'$.runId')=?",
      run.workspaceId,
      type,
      run.id,
    )
    if (row)
      return JSON.parse(row.resultJson) as {
        archive: string
        digest: string
        node: string
        parent: string
        purpose: string
      }
  }
  private ready(run: DbRun) {
    return (
      !!run.endedAt &&
      ['failed', 'completed', 'interrupted'].includes(run.status) &&
      !run.followup &&
      !this.queue.inFlight(run.id)
    )
  }
  list(w: string): ExportState {
    const s = this.s
    s.office(w)
    const dir = join(s.data, 'copies', w)
    const ids = new Set<string>()
    if (stat(dir)) {
      folder(s.data, dir)
      for (const file of readdirSync(dir)) if (z.uuid().safeParse(file).success) ids.add(file)
    }
    const closed: ExportReceipt[] = []
    for (const row of s.all<{ name: string; resultJson: string }>(
      "SELECT name,result_json FROM commands WHERE workspace_id=? AND name IN ('export.preserve','export.close') ORDER BY rowid DESC",
      w,
    )) {
      const result = JSON.parse(row.resultJson)
      if (row.name === intent) ids.add(result.runId)
      else closed.push(exportReceipt.parse(result))
    }
    for (const row of closed) ids.delete(row.runId)
    const pending: ExportState['pending'] = []
    for (const runId of ids) {
      const run = s.one<DbRun>(
        "SELECT * FROM runs WHERE workspace_id=? AND id=? AND mode IN ('read','verify')",
        w,
        runId,
      )
      if (run && !this.queue.inFlight(run.id))
        pending.push({ runId, purpose: purpose(run), ready: this.ready(run) })
    }
    return { pending, closed }
  }
  private target(w: string, id: string) {
    const run = this.s.job(w, id)
    purpose(run)
    ensure(this.ready(run), '请先确认执行器已停止并核对运行。')
    ensure(
      !this.receipt(run, name) &&
        !this.receipt(run, 'export.release') &&
        !this.s.one('SELECT 1 FROM workspace_leases WHERE run_id=?', id),
      '该目录已释放或属于写入租约，请核对现场。',
    )
    const root =
      run.readRootId ??
      this.s.need<{ rootId: string }>(
        'SELECT r.root_id FROM revisions v JOIN runs r ON r.id=v.source_run_id WHERE v.id=? AND r.workspace_id=?',
        run.revisionId,
        w,
      ).rootId
    this.queue.offices.recoveryRoot(w, root)
    return { run, root }
  }
  private locate(run: DbRun) {
    const { data } = this.s
    const plan = this.receipt(run, intent)
    const source = workDir(this.s, run)
    const parent = plan && join(data, 'preserved', z.uuid().parse(plan.archive))
    if (parent) {
      ensure(folder(data, parent).node === plan!.parent, changed)
      ensure(
        readdirSync(parent).every((file) => file === run.id),
        changed,
      )
    }
    const dest = parent && join(parent, run.id)
    const preserved = !!dest && !!stat(dest)
    ensure(!!stat(source) !== preserved, changed)
    const path = preserved ? dest! : source
    const info = folder(data, path)
    const owner = plan ?? this.receipt(run, 'export.open')
    ensure(!owner || (owner.node === info.node && owner.purpose === purpose(run)), changed)
    return { path, source, dest, plan, preserved, ...info }
  }
  private async observe(run: DbRun) {
    const before = this.locate(run)
    const { digest, entries } = await scanPreserved(before.path)
    ensure(!before.plan || before.plan.digest === digest, changed)
    ensure(isDeepStrictEqual(this.locate(run), before), changed)
    return {
      runId: run.id,
      purpose: purpose(run),
      directory: before.stamp,
      digest,
      entries: entries.size,
      preserved: before.preserved,
    }
  }
  async preview(w: string, id: string) {
    const { run, root } = this.target(w, id)
    return this.queue.offices.withRecovery(w, root, () => this.observe(run))
  }
  private reserve(run: DbRun, decision: ExportDecision) {
    const { data } = this.s
    const dir = join(data, 'preserved')
    if (!stat(dir)) mkdirSync(dir, { mode: 0o700 })
    folder(data, dir)
    const archive = uid()
    const dest = join(dir, archive)
    mkdirSync(dest, { mode: 0o700 })
    const parent = folder(data, dest).node
    const node = this.locate(run).node
    this.s.command(run.workspaceId, intent, { commandId: uid() }, () => ({
      runId: run.id,
      purpose: purpose(run),
      archive,
      parent,
      node,
      digest: decision.digest,
      directory: decision.directory,
      request: decision.commandId,
      reason: redact(decision.reason),
      actor: 'local-owner',
      requestedAt: Date.now(),
    }))
  }
  async preserve(w: string, decision: ExportDecision) {
    const s = this.s
    const prior = s.replay<ExportReceipt>(w, name, decision)
    if (prior) return prior
    const { run, root } = this.target(w, decision.runId)
    return this.queue.offices.withRecovery(w, root, async () => {
      const { commandId: _, reason, confirmed, settled, ...expected } = decision
      ensure(confirmed && settled && isDeepStrictEqual(await this.observe(run), expected), changed)
      this.target(w, run.id)
      if (!this.receipt(run, intent)) this.reserve(run, decision)
      const current = this.locate(run)
      ensure(
        current.stamp === decision.directory && current.plan?.digest === decision.digest && current.dest,
        changed,
      )
      // A previous process may have exited between the rename and its receipt.
      // Never move twice. Only use the exclusive directory reserved by this intent.
      if (!current.preserved) {
        ensure(!stat(current.dest), changed)
        renameSync(current.source, current.dest)
      }
      const after = await this.observe(run)
      ensure(after.preserved && after.digest === decision.digest, changed)
      return s.command(w, name, decision, () => {
        this.target(w, run.id)
        ensure(this.locate(run).stamp === after.directory, changed)
        s.event(w, 'export.closed', '本机所有者已隔离转存导出副本。', run.taskId, run.id)
        return exportReceipt.parse({
          ...after,
          archive: current.plan!.archive,
          reason: redact(reason),
          actor: 'local-owner',
          decidedAt: Date.now(),
        })
      }).data
    })
  }
}
