import { isDeepStrictEqual } from 'node:util'
import { lstat, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  closeWorkspace,
  type WorkspaceDecision,
  type WorkspacePreview,
  type WorkspaceReceipt,
} from '../../../packages/shared/versions.js'
import { directoryStamp, isMissing } from '../checkout/io.js'
import { ensure, redact } from '../store/index.js'
import type { VersionStore } from '../workspace/backend.js'
import { scan } from '../workspace/tree.js'
import { workDir } from './control.js'
import type { Offices } from './offices.js'

const changed = '工作区、分支或核对记录已变化，请重新核对。'
const name = 'workspace.close'

// Never unmount, remove or modify the original directory. A dead daemon can
// disappear from the listing while the mount is still visible to the host.
async function checkDirectory(cwd: string) {
  const parent = dirname(cwd)
  const unsafe = '原工作区仍有挂载、文件或目录身份异常，请先人工保全现场并正常卸载。'
  ensure((await realpath(parent)) === parent, unsafe)
  const st = await lstat(cwd, { bigint: true }).catch((e) => {
    if (!isMissing(e)) throw e
    return null
  })
  if (!st) return null
  ensure(
    st.isDirectory() &&
      st.dev === (await lstat(parent, { bigint: true })).dev &&
      (await realpath(cwd)) === cwd &&
      !(await readdir(cwd)).length,
    unsafe,
  )
  return directoryStamp(st)
}

export class WorkspaceRecovery {
  constructor(
    private offices: Offices,
    private versions: VersionStore,
  ) {}
  private target(w: string, id: string) {
    const s = this.offices.store
    const run = s.job(w, id)
    ensure(
      run.rootId &&
        run.kind === 'implementation' &&
        run.endedAt &&
        !run.followup &&
        ['failed', 'completed', 'interrupted'].includes(run.status),
      '请先确认执行器已停止并核对运行。',
    )
    const root = this.offices.recoveryRoot(w, run.rootId)
    const lease = s.need<{
      project: string
      branch: string
      startId: string
      commitId: string | null
      saved: string | null
      integratedTree: string | null
      digest: string | null
    }>(
      `SELECT l.project,l.branch,l.start_id,l.commit_id,i.commit_id saved,i.digest integrated_tree,v.tree_hash digest
       FROM workspace_leases l JOIN version_projects p ON p.project=l.project
       LEFT JOIN integration_versions i ON i.run_id=l.run_id
       LEFT JOIN revisions v ON v.source_run_id=l.run_id
       WHERE l.run_id=? AND l.state='retained' AND p.identity=?
         AND NOT EXISTS (SELECT 1 FROM branch_cleanups c WHERE c.run_id=l.run_id)`,
      id,
      root.identity,
    )
    return { root, run, lease }
  }

  private async observe(w: string, id: string): Promise<WorkspacePreview> {
    const { run, lease } = this.target(w, id)
    const { project, branch, startId: expected, commitId } = lease
    const ref = { project, branch, commit: expected }
    const store = this.versions
    ensure(store.detachedBranch, '当前存储不支持工作区核对。')
    const head = await store.detachedBranch(ref)
    ensure(!commitId || head?.commit === commitId, '已保存的分支与检查点不符。')
    ensure(head || (!lease.saved && !lease.digest), '已有交付或集成的分支不能缺失。')
    const cwd = workDir(this.offices.store, run)
    const directory = await checkDirectory(cwd)
    let observedTree = null
    if (head) {
      const dir = await mkdtemp(join(this.offices.store.data, 'observe-'))
      try {
        const tree = join(dir, 'source')
        await store.export({ ...ref, commit: head.commit }, tree)
        observedTree = (await scan(tree)).digest
        ensure(!lease.digest || lease.digest === observedTree, '分支与原交付内容不符。')
        if (lease.saved) {
          const integrated = join(dir, 'integrated')
          await store.export({ ...ref, commit: lease.saved }, integrated)
          ensure((await scan(integrated)).digest === lease.integratedTree, '原集成版本的内容不符。')
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
    ensure(
      isDeepStrictEqual(await store.detachedBranch(ref), head) && directory === (await checkDirectory(cwd)),
      changed,
    )
    return {
      runId: id,
      branch,
      expected,
      branchId: head?.id ?? null,
      observedHead: head?.commit ?? null,
      observedTree,
      directory,
    }
  }

  async preview(w: string, id: string) {
    const { root } = this.target(w, id)
    return this.offices.withRecovery(w, root.id, () => this.observe(w, id))
  }
  async close(w: string, input: WorkspaceDecision) {
    const body = closeWorkspace.parse(input)
    const s = this.offices.store
    const prior = s.replay<WorkspaceReceipt>(w, name, body)
    if (prior) return prior
    const { root, lease, run } = this.target(w, body.runId)
    return this.offices.withRecovery(w, root.id, async () => {
      const observed = await this.observe(w, run.id)
      const { commandId, confirmed, settled, reason, ...preview } = body
      ensure(isDeepStrictEqual(preview, observed), changed)
      // Commit only the observation and closure. Never manufacture a
      // revision or convert a failed operation to a successful run.
      return s.command<WorkspaceReceipt>(w, name, body, () => {
        const current = this.target(w, run.id)
        ensure(current.root.id === root.id && isDeepStrictEqual(current.lease, lease), changed)
        ensure(
          s.run("UPDATE workspace_leases SET state='closed' WHERE run_id=? AND state='retained'", run.id)
            .changes === 1,
          changed,
        )
        s.event(w, 'workspace.closed', '所有者已核对工作区并关闭租约 · ' + lease.branch, run.taskId, run.id)
        return {
          ...observed,
          actor: 'local-owner',
          reason: redact(reason).slice(0, 500),
          decidedAt: Date.now(),
        }
      }).data
    })
  }
}
