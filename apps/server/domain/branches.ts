import { requireRunning } from './emergency.js'
import {
  cleanBranch,
  type BranchRecord,
  type CleanupInput,
  type CleanupPreview,
} from '../../../packages/shared/versions.js'
import { ensure, redact } from '../store/index.js'
import type { VersionStore } from '../workspace/backend.js'
import type { Offices } from './offices.js'

// A branch that ever held a saved version is preserved even if recording
// its revision failed. Closed is proof of normal unmount, not of emptiness.
const records = `SELECT l.run_id,r.root_id,l.branch,l.start_id expected,
    COALESCE(c.state,'eligible') state,c.reason,c.requested_at
  FROM workspace_leases l JOIN runs r ON l.run_id=r.id
  LEFT JOIN branch_cleanups c ON c.run_id=l.run_id
  WHERE r.workspace_id=? AND r.kind='implementation'
    AND r.status IN ('completed','failed','interrupted') AND r.ended_at IS NOT NULL AND r.followup IS NULL
    AND l.state='closed' AND l.commit_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM commands k WHERE k.name='workspace.close'
      AND k.workspace_id=r.workspace_id AND json_extract(k.result_json,'$.runId')=l.run_id)
    AND NOT EXISTS (SELECT 1 FROM revision_checkpoints WHERE branch=l.branch)
    AND NOT EXISTS (SELECT 1 FROM integration_versions WHERE branch=l.branch OR run_id=l.run_id)
    AND NOT EXISTS (SELECT 1 FROM revisions WHERE source_run_id=l.run_id)`

export class Branches {
  constructor(
    private offices: Offices,
    private versions: VersionStore,
  ) {}
  private get s() {
    return this.offices.store
  }
  list(w: string) {
    return this.s.all<BranchRecord>(records + ' ORDER BY r.ended_at DESC', w)
  }
  private target(w: string, run: string, state: 'eligible' | 'unknown') {
    const row = this.s.need<BranchRecord>(records + ' AND l.run_id=?', w, run)
    ensure(row.state === state, '分支清理状态已改变，请刷新。')
    if (state === 'eligible') ensure(this.s.office(w).status === 'active', '请先恢复办公室。')
    const root =
      state === 'unknown'
        ? this.offices.recoveryRoot(w, row.rootId)
        : this.offices.root(w, row.rootId, true)
    const { project } = this.s.need<{ project: string }>(
      `SELECT p.project FROM version_projects p JOIN workspace_leases l ON p.project=l.project
       WHERE p.identity=? AND l.run_id=?`,
      root.identity,
      run,
    )
    ensure(
      /^r[0-9a-f]{32}$/.test(row.branch) && this.offices.backend.acceptsVersion(row.expected),
      '分支身份或版本异常。',
    )
    ensure(
      !this.s.one("SELECT 1 FROM workspace_leases WHERE project=? AND state<>'closed'", project),
      '项目存在待核对或尚未卸载的工作区。',
    )
    return { root, ref: { project, branch: row.branch, commit: row.expected } }
  }
  async preview(w: string, runId: string): Promise<CleanupPreview> {
    requireRunning(this.s)
    const { root, ref } = this.target(w, runId, 'eligible')
    return this.offices.withRoots(w, [root.id], async () => {
      ensure(this.versions.unusedBranch && this.versions.removeBranch, '当前存储不支持分支清理。')
      const branchId = await this.versions.unusedBranch(ref)
      ensure(branchId, '分支已不存在，请核对存储。')
      return { runId, branch: ref.branch, expected: ref.commit, branchId }
    })
  }
  async clean(w: string, input: CleanupInput) {
    const body = cleanBranch.parse(input),
      name = 'branch.cleanup',
      run = body.runId
    const previous = this.s.replay<{ id: string }>(w, name, body)
    if (previous) return this.result(w, previous.id)
    const generation = requireRunning(this.s)
    const { root, ref } = this.target(w, run, 'eligible')
    return this.offices.withRoots(w, [root.id], async () => {
      ensure(this.versions.unusedBranch && this.versions.removeBranch, '当前存储不支持分支清理。')
      ensure(
        body.branch === ref.branch &&
          body.expected === ref.commit &&
          body.branchId === (await this.versions.unusedBranch(ref)),
        '分支已改变，请重新预览。',
      )
      // A crash at any point after this commit permits observation only.
      const intent = this.s.command(w, name, body, () => {
        requireRunning(this.s, generation)
        const latest = this.target(w, run, 'eligible').ref
        ensure(
          latest.project === ref.project && latest.branch === ref.branch && latest.commit === ref.commit,
          '分支已改变，请重新预览。',
        )
        this.s.run(
          `INSERT INTO branch_cleanups(run_id,command_id,actor,branch_id,expected,reason,requested_at,state)
           VALUES(?,?,'local-owner',?,?,?,?,'unknown')`,
          run,
          body.commandId,
          body.branchId,
          body.expected,
          redact(body.reason).slice(0, 500),
          Date.now(),
        )
        this.s.event(
          w,
          'branch.cleanup',
          '所有者已批准清理空分支 · ' + body.branch,
          this.s.job(w, run).taskId,
          run,
        )
        return { id: run }
      })
      if (intent.replay) return this.result(w, run)
      await this.versions.removeBranch(ref, body.branchId, () => requireRunning(this.s, generation))
      ensure((await this.versions.unusedBranch(ref)) === null, '清理结果待核对，不会自动重试。')
      return this.complete(w, run, 'removed')
    })
  }
  private result(w: string, run: string) {
    this.s.job(w, run)
    return this.s.need<{ id: string; state: string }>(
      'SELECT run_id id,state FROM branch_cleanups WHERE run_id=?',
      run,
    )
  }
  private complete(w: string, run: string, state: 'removed' | 'retained') {
    return this.s.transaction(() => {
      ensure(
        this.s.run(
          "UPDATE branch_cleanups SET state=?,checked_at=? WHERE run_id=? AND state='unknown'",
          state,
          Date.now(),
          run,
        ).changes === 1,
        '清理记录已更新。',
      )
      this.s.event(
        w,
        'branch.checked',
        state === 'removed' ? '已核对空分支移除。' : '分支仍存在，保留分支，不重试清理。',
        this.s.job(w, run).taskId,
        run,
      )
      return { id: run, state }
    })
  }
  async reconcile(w: string, run: string) {
    const last = this.result(w, run)
    if (last.state !== 'unknown') return last
    const { root, ref } = this.target(w, run, 'unknown')
    return this.offices.withRecovery(w, root.id, async () => {
      ensure(this.versions.unusedBranch, '当前存储不支持分支核对。')
      const actual = await this.versions.unusedBranch(ref)
      const { branchId } = this.s.need<{ branchId: string }>(
        'SELECT branch_id FROM branch_cleanups WHERE run_id=?',
        run,
      )
      ensure(actual === null || actual === branchId, '分支身份已变化，请先核查版本存储。')
      return this.complete(w, run, actual === null ? 'removed' : 'retained')
    })
  }
}
