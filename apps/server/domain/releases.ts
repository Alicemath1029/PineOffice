import { requireRunning, requireSettledWorkspace } from './emergency.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ensure, redact } from '../store/index.js'
import type { Offices } from './offices.js'
import type { Vault } from './evidence.js'
import { VersionConflict, checkpoint, type Checkpoint, type VersionStore } from '../workspace/backend.js'
import { scan } from '../workspace/tree.js'
import {
  decideRelease,
  type DecisionInput,
  type DecisionPreview,
  type ReleaseInput,
  type Release,
  type WorkspaceReceipt,
  type VersionState,
} from '../../../packages/shared/versions.js'
import { Branches } from './branches.js'
import { GoalStore } from './goal-store.js'
import { GoalEvidence } from './goal-evidence.js'
import { validateGraph } from './goal-plan.js'

// SQLite records the intent before the external compare-and-set. A lost answer
// must not trigger an automatic second publish, or be inferred from an old head.
export class Releases {
  readonly branches: Branches
  constructor(
    private offices: Offices,
    private vault: Vault,
    private versions: VersionStore,
  ) {
    this.branches = new Branches(offices, versions)
  }
  private get s() {
    return this.offices.store
  }
  private goalBlocks(w: string, taskId?: string) {
    if (this.s.version < 13) return []
    return this.s
      .all<{ taskId: string }>(
        `SELECT n.task_id FROM goal_nodes n JOIN goals g ON g.id=n.goal_id
         JOIN tasks t ON t.id=n.task_id
         JOIN goal_plans p ON p.goal_id=n.goal_id AND p.generation=n.generation
         WHERE t.workspace_id=? AND t.status='accepted'
         AND (g.status<>'completed' OR n.generation<>g.generation OR n.status<>'passed'
              OR n.revision_id IS NOT t.current_revision_id
              OR (json_extract(p.scope_json,'$.project.engineering') IS NOT NULL AND NOT EXISTS(
                SELECT 1 FROM json_each(p.plan_json,'$.nodes') step
                WHERE json_extract(step.value,'$.review')=1 AND json_extract(step.value,'$.dependsOn[0]')=n.node_key)))` +
          (taskId ? ' AND t.id=?' : ''),
        w,
        ...(taskId ? [taskId] : []),
      )
      .map((row) => row.taskId)
  }
  list(w: string): VersionState {
    this.s.office(w)
    const blockedTasks = this.goalBlocks(w)
    const branches = this.s.version >= 12 ? this.branches.list(w) : []
    const recovered = this.s
      .all<{ resultJson: string }>(
        "SELECT result_json FROM commands WHERE workspace_id=? AND name='workspace.close' ORDER BY rowid DESC",
        w,
      )
      .map((row) => JSON.parse(row.resultJson) as WorkspaceReceipt)
    const records =
      this.s.version >= 12
        ? `SELECT l.revision_id,l.expected,l.published,l.requested_at,
          CASE WHEN d.revision_id IS NULL THEN l.state ELSE 'closed' END state,
          d.reason,d.observed_main,d.decided_at
         FROM version_releases l LEFT JOIN release_decisions d ON d.revision_id=l.revision_id`
        : 'SELECT l.* FROM version_releases l'
    return {
      ...(blockedTasks.length ? { blockedTasks } : {}),
      ...(branches.length ? { branches } : {}),
      ...(recovered.length ? { recovered } : {}),
      releases: this.s.all<Release>(
        records +
          ' JOIN revisions v ON l.revision_id=v.id JOIN tasks t ON t.id=v.task_id WHERE t.workspace_id=? ORDER BY requested_at DESC',
        w,
      ),
      retained: this.s.all(
        "SELECT l.run_id,l.branch,l.state FROM workspace_leases l JOIN runs r ON l.run_id=r.id WHERE r.workspace_id=? AND (l.state='retained' OR (l.state<>'closed' AND r.status='unknown'))",
        w,
      ),
    }
  }
  private verifyReviews(w: string, taskId: string, revision: string) {
    const s = this.s
    if (s.version < 13) return
    const bindings = s.all<{ goalId: string; generation: number }>(
      'SELECT goal_id,generation FROM goal_nodes WHERE task_id=?',
      taskId,
    )
    for (const binding of bindings) {
      const g = new GoalStore(s, () => {}).current(w, binding.goalId)
      if (!g.scope.project.engineering) continue
      validateGraph(g.plan)
      const source = g.nodes.find((n) => n.delivery && n.taskId === taskId)
      const reviews = g.nodes.filter((n) => n.review && n.dependsOn[0] === source?.key)
      ensure(
        g.status === 'completed' &&
          g.generation === binding.generation &&
          source?.revisionId === revision &&
          reviews.length,
        '工程交付缺少对应的独立审查。',
      )
      const evidence = new GoalEvidence(s, this.vault)
      evidence.validateContinuation(g)
      for (const review of reviews) evidence.output(g, review)
    }
  }
  private accepted(w: string, id: string, action: 'download' | 'publish' | 'recover', fresh = false) {
    const s = this.s
    const { taskId } = s.need<{ taskId: string }>(
      'SELECT v.task_id FROM revisions v JOIN tasks t ON t.id=v.task_id WHERE t.workspace_id=? AND v.id=?',
      w,
      id,
    )
    const task = s.task(w, taskId)
    ensure(task.status === 'accepted' && task.currentRevisionId === id, '仅支持当前已验收的版本。')
    if (action === 'publish' && fresh) {
      ensure(
        !this.goalBlocks(w, taskId).length,
        '请先确认关联研发目标完成。旧计划的候选须另建工单重新验收。',
      )
      this.verifyReviews(w, taskId, id)
    }
    const rev = s.revision(task.id, id)
    const ref = checkpoint(s, id)
    ensure(ref && rev.sourceRunId, '没有可交付的检查点。')
    const job = s.job(w, rev.sourceRunId)
    ensure(job.rootId, '缺少版本所属项目。')
    const root =
      action === 'recover'
        ? this.offices.recoveryRoot(w, job.rootId)
        : this.offices.root(w, job.rootId, action === 'publish')
    ensure(
      s.one('SELECT 1 FROM version_projects WHERE identity=? AND project=?', root.identity, ref.project),
      '项目身份不匹配。',
    )
    this.vault.validate(w, task, id, fresh)
    return { task, rev, ref, root }
  }
  private async readTree<T>(ref: Checkpoint, fn: (cwd: string, digest: string) => Promise<T>) {
    const dir = await mkdtemp(join(this.s.data, 'release-'))
    try {
      const cwd = join(dir, 'source')
      await this.versions.export(ref, cwd)
      return await fn(cwd, (await scan(cwd)).digest)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  async withTree<T>(ref: Checkpoint, digest: string, fn: (cwd: string) => Promise<T>) {
    return this.readTree(ref, async (cwd, observed) => {
      ensure(observed === digest, '导出文件与验收版本不符。')
      return fn(cwd)
    })
  }
  async download<T>(w: string, id: string, fn: (cwd: string) => Promise<T>) {
    const { ref, rev } = this.accepted(w, id, 'download')
    return this.withTree(ref, rev.treeHash, fn)
  }
  async publish(w: string, body: ReleaseInput) {
    const s = this.s,
      id = body.revisionId
    const last = s.one<Release>('SELECT * FROM version_releases WHERE revision_id=?', id)
    const { root, ref, rev, task } = this.accepted(w, id, 'publish', !last)
    ensure(!root.sample, '演练项目不发布。')
    ensure(
      body.candidate === ref.commit &&
        body.expectedMain === rev.baseCommit &&
        task.version === body.expectedVersion,
      '确认的版本已改变。',
    )
    if (last?.state === 'published') return { id: last.published! }
    const generation = requireRunning(s)
    requireSettledWorkspace(s, root.id)
    ensure(!last, '已经发起过发布，请在版本中心核对结果。')
    return this.offices.withRoots(w, [root.id], async () => {
      await this.withTree(ref, rev.treeHash, async () => {})
      ensure(
        (await this.versions.head(ref.project)) === rev.baseCommit,
        '正式版本已更新，请从最新版本重新集成和验收。',
      )
      s.transaction(() => {
        requireRunning(s, generation)
        requireSettledWorkspace(s, root.id)
        // The run can already be terminal while the final unmount is in flight.
        ensure(
          !s.one("SELECT 1 FROM workspace_leases WHERE project=? AND state<>'closed'", ref.project),
          '请等待项目工作区全部正常卸载，再确认发布。',
        )
        const current = this.accepted(w, id, 'publish', true)
        ensure(current.task.version === body.expectedVersion, '确认的版本已改变。')
        ensure(s.office(w).status === 'active', '请先恢复项目。')
        ensure(
          !s.one(
            `SELECT 1 FROM version_releases l JOIN revision_checkpoints c ON l.revision_id=c.revision_id
             WHERE c.project=? AND l.state IN ('unknown','pending')
             AND NOT EXISTS (SELECT 1 FROM release_decisions d WHERE d.revision_id=l.revision_id)`,
            ref.project,
          ),
          '有一次发布需要核对，请先确认正式版本。',
        )
        s.run(
          "INSERT INTO version_releases(revision_id,expected,requested_at,state) VALUES(?,?,?,'pending')",
          id,
          rev.baseCommit,
          Date.now(),
        )
        s.event(w, 'version.pending', '正在发布已验收版本。', task.id)
      })
      let acknowledged = false
      try {
        requireRunning(s, generation)
        const published = await this.versions.publish(ref, rev.baseCommit)
        acknowledged = true
        ensure(published !== rev.baseCommit, '正式版本没有前进，请核对发布结果。')
        await this.withTree(
          { project: ref.project, branch: 'main', commit: published },
          rev.treeHash,
          async () => {},
        )
        ensure((await this.versions.head(ref.project)) === published, '正式版本已变化，请核对发布结果。')
        this.complete(w, task.id, id, published)
        return { id: published }
      } catch (error) {
        // A conflict on the subsequent export/head check cannot undo a CAS.
        const conflict = !acknowledged && error instanceof VersionConflict
        s.transaction(() => {
          s.run(
            "UPDATE version_releases SET state=? WHERE revision_id=? AND state='pending'",
            conflict ? 'conflict' : 'unknown',
            id,
          )
          s.event(
            w,
            'version.uncertain',
            conflict ? '正式版本发生冲突。' : '发布结果待核对，不会自动重发。',
            task.id,
          )
        })
        throw error
      }
    })
  }
  private complete(w: string, task: string, id: string, published: string) {
    this.s.transaction(() => {
      ensure(
        this.s.run(
          "UPDATE version_releases SET state='published',published=? WHERE revision_id=? AND state IN ('pending','unknown')",
          published,
          id,
        ).changes === 1,
        '发布记录已更新。',
      )
      this.s.event(w, 'version.published', '已核对正式版本 · ' + published.slice(0, 12), task)
    })
  }
  private unresolved(w: string, id: string) {
    // Only an existing, unresolved intent permits observing the internal
    // main branch after revocation. Never reconnect or read the source path.
    const request = this.s.one<Release>(
      `SELECT l.* FROM version_releases l JOIN revisions v ON v.id=l.revision_id
       JOIN tasks t ON t.id=v.task_id
       WHERE t.workspace_id=? AND l.revision_id=? AND l.state='unknown' AND l.published IS NULL
       AND NOT EXISTS (SELECT 1 FROM release_decisions d WHERE d.revision_id=l.revision_id)`,
      w,
      id,
    )
    ensure(request, '没有待核对的发布。')
    const current = this.accepted(w, id, 'recover')
    ensure(!current.root.sample && request.expected === current.rev.baseCommit, '没有待核对的发布。')
    return { ...current, request }
  }
  async reconcile(w: string, id: string) {
    const { root, task, ref, rev } = this.unresolved(w, id)
    return this.offices.withRecovery(w, root.id, async () => {
      const head = await this.versions.head(ref.project)
      ensure(head !== rev.baseCommit, '正式版本没有前进，保留待核对状态。')
      await this.withTree(
        { project: ref.project, branch: 'main', commit: head },
        rev.treeHash,
        async () => {},
      )
      ensure(head === (await this.versions.head(ref.project)), '核对期间正式版本已改变。')
      this.unresolved(w, id)
      this.complete(w, task.id, id, head)
      return { id: head }
    })
  }
  private async observe(w: string, id: string): Promise<DecisionPreview> {
    const { ref, task, rev, request } = this.unresolved(w, id)
    const head = await this.versions.head(ref.project)
    const observedTree = await this.readTree(
      { project: ref.project, branch: 'main', commit: head },
      async (_, digest) => digest,
    )
    ensure(head === (await this.versions.head(ref.project)), '核对期间正式版本已改变。')
    ensure(
      head === request.expected || observedTree !== rev.treeHash,
      '正式版本与候选内容一致，请核对正式版本，不能关闭发布。',
    )
    return {
      revisionId: id,
      expectedVersion: task.version,
      candidate: ref.commit,
      expectedMain: request.expected,
      requestedAt: request.requestedAt,
      observedMain: head,
      observedTree,
    }
  }
  async previewDecision(w: string, id: string) {
    const { root } = this.unresolved(w, id)
    return this.offices.withRecovery(w, root.id, () => this.observe(w, id))
  }
  async decide(w: string, input: DecisionInput) {
    const body = decideRelease.parse(input),
      name = 'version.close'
    const replay = this.s.replay<{ id: string }>(w, name, body)
    if (replay) return replay
    const id = body.revisionId
    const { root } = this.unresolved(w, id)
    return this.offices.withRecovery(w, root.id, async () => {
      const current = await this.observe(w, id)
      return this.s.command(w, name, body, () => {
        const { task, request, ref } = this.unresolved(w, id)
        ensure(
          task.version === body.expectedVersion &&
            ref.commit === body.candidate &&
            request.requestedAt === body.requestedAt &&
            request.expected === body.expectedMain &&
            current.observedMain === body.observedMain &&
            current.observedTree === body.observedTree,
          '裁决依据已变化，请重新预览。',
        )
        this.s.run(
          `INSERT INTO release_decisions(revision_id,command_id,actor,task_version,observed_main,observed_tree,reason,decided_at)
            VALUES(?,?,'local-owner',?,?,?,?,?)`,
          id,
          body.commandId,
          task.version,
          body.observedMain,
          body.observedTree,
          redact(body.reason).slice(0, 500),
          Date.now(),
        )
        this.s.event(w, 'version.closed', '所有者已关闭异常发布，保留原记录，不再重发。', task.id)
        return { id }
      }).data
    })
  }
}
