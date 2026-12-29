import { join } from 'node:path'
import { chmod, mkdir, mkdtemp, rm, rmdir, unlink } from 'node:fs/promises'
import { ensure, redact, sha, type DbRun } from '../store/index.js'
import type { Offices } from './offices.js'
import type { Vault } from './evidence.js'
import { checkpoint, type Proof } from '../workspace/backend.js'
import { fixedFile, freshFile } from '../checkout/io.js'
import { scan } from '../workspace/tree.js'
import {
  approval,
  type Approval,
  type IntegrationPreview,
  type IntegrationRecord,
} from '../../../packages/shared/integrations.js'

type Input = Proof & { id: string; base: string; checkpoint: NonNullable<Proof['checkpoint']> }
type Tree = Awaited<ReturnType<typeof scan>>
type Entry = { hash: string; mode: number; size: number }
type Source = { dir: string; tree: Tree; source: number }
type Operation = { key: string; dir: string; hash?: string; mode?: number; size?: number }
const same = (a?: Partial<Entry>, b?: Partial<Entry>) => a?.hash === b?.hash && a?.mode === b?.mode
const under = (key: string, root: string) => key === root || key.startsWith(root + '/')
const identities = (inputs: Input[]) =>
  inputs.map(({ id, checkpoint, digest }) => ({ id, commit: checkpoint.commit, digest }))

// A file/directory replacement or deletion owns the entire subtree. Collapse
// nested collisions to a single choice so no child can resurrect a deleted path.
export function planIntegration(base: Tree, sources: Source[]) {
  const edits = new Map<string, Operation>()
  const changes = new Map<string, Set<number>>()
  const collisions = new Set<string>()
  const writes = new Set<string>()
  for (const { dir, tree, source } of sources) {
    for (const key of new Set([...base.entries.keys(), ...tree.entries.keys()])) {
      const a = base.entries.get(key),
        b = tree.entries.get(key)
      if (same(a, b)) continue
      const prior = edits.get(key)
      if (prior && !same(prior, b)) collisions.add(key)
      // A later source may delete this same path. Its edit must not hide a
      // write below a directory that another source deletes or replaces.
      if (b) writes.add(key)
      edits.set(key, { key, dir, ...b })
      if (!changes.has(key)) changes.set(key, new Set())
      changes.get(key)!.add(source)
      ensure(edits.size <= 1000, '集成变更超过 1000 项，请拆分工单。')
    }
  }
  for (const key of writes) {
    const parts = key.split('/')
    for (let i = 1; i < parts.length; i++) {
      const parent = edits.get(parts.slice(0, i).join('/'))
      if (parent && parent.mode !== 0) collisions.add(parent.key)
    }
  }
  const conflicts: IntegrationPreview['conflicts'] = []
  for (const path of [...collisions].sort()) {
    if (conflicts.some((c) => under(path, c.path))) continue
    const affected = new Set<number>()
    for (const [key, ids] of changes) if (under(key, path)) for (const id of ids) affected.add(id)
    const options = sources
      .filter((s) => affected.has(s.source))
      .map(({ tree, source }) => {
        const entry = tree.entries.get(path)
        return { source, mode: entry?.mode, hash: entry?.hash }
      })
    conflicts.push({ path, options })
  }
  return { conflicts, edits }
}

function resolveConflicts(plan: ReturnType<typeof planIntegration>, sources: Source[], picks: number[]) {
  const { edits, conflicts } = plan
  ensure(
    conflicts.length === picks.length,
    '集成冲突，请逐项选择保留的版本。' +
      conflicts
        .slice(0, 5)
        .map((c) => c.path)
        .join('、'),
  )
  for (const [i, { path, options }] of conflicts.entries()) {
    const chosen = sources.find((s) => s.source === picks[i])
    ensure(chosen && options.some((o) => o.source === chosen.source), '冲突选择不在允许的来源中。')
    for (const key of edits.keys())
      if (under(key, path)) edits.set(key, { key, dir: chosen.dir, ...chosen.tree.entries.get(key) })
  }
  return edits
}

// Resolve opaque revision IDs on both enqueue and execution. A raw commit ID
// or a path supplied by a model is never an authorization to read an input.
export class Integration {
  constructor(
    private offices: Offices,
    private vault: Vault,
  ) {}
  resolve(w: string, rootId: string, ids: string[]): Input[] {
    const root = this.offices.root(w, rootId)
    const s = this.offices.store
    const inputs = ids.map((id) => {
      const row = s.one<{ taskId: string }>(
        `SELECT v.task_id FROM revisions v JOIN runs r ON r.id=v.source_run_id
       JOIN revision_checkpoints c ON c.revision_id=v.id JOIN version_projects p ON p.project=c.project
       WHERE v.id=? AND r.workspace_id=? AND r.root_id=? AND r.status='completed'
       AND r.kind='implementation' AND p.identity=?`,
        id,
        w,
        rootId,
        root.identity,
      )
      ensure(row, '该检查点未授权给当前项目。', 403)
      const v = s.revision(row.taskId, id)
      const ref = checkpoint(s, id)
      ensure(ref && v.patchRef, '输入版本不完整。')
      return {
        id,
        base: v.baseCommit,
        checkpoint: ref,
        digest: v.treeHash,
        file: this.vault.get(w, v.patchRef).file,
      }
    })
    ensure(
      inputs.every((input) => input.base === inputs[0].base),
      '集成需要相同的基线版本。',
    )
    return inputs
  }
  private get s() {
    return this.offices.store
  }
  request(run: string, inputs: Input[], decision?: Approval) {
    this.s.run(
      'INSERT INTO integration_requests VALUES(?,?,?,?)',
      run,
      JSON.stringify(identities(inputs)),
      decision ? JSON.stringify({ ...decision, reason: redact(decision.reason).slice(0, 500) }) : null,
      Date.now(),
    )
  }
  requestFor(r: DbRun, inputs: Input[]) {
    const row = this.s.one<{ inputsJson: string; approvalJson: string | null }>(
      'SELECT * FROM integration_requests WHERE run_id=?',
      r.id,
    )
    if (!row) {
      ensure(inputs.length < 2, '缺少集成申请。')
      return
    }
    ensure(row.inputsJson === JSON.stringify(identities(inputs)), '输入检查点与授权不一致。')
    return { decision: row.approvalJson ? approval.parse(JSON.parse(row.approvalJson)) : undefined }
  }
  history(w: string): IntegrationRecord[] {
    this.s.office(w)
    return this.s
      .all<
        Omit<IntegrationRecord, 'review' | 'approval'> & {
          previewJson: string
          approvalJson: string | null
        }
      >(
        `SELECT r.id run_id,r.task_id,p.preview_json,a.approval_json,p.reviewed_at,i.commit_id,i.digest,
       (SELECT c.commit_id FROM revisions v JOIN revision_checkpoints c ON c.revision_id=v.id WHERE v.source_run_id=r.id) candidate
       FROM integration_reviews p JOIN integration_requests a ON a.run_id=p.run_id JOIN runs r ON r.id=p.run_id
       LEFT JOIN integration_versions i ON i.run_id=r.id WHERE r.workspace_id=? ORDER BY p.rowid DESC`,
        w,
      )
      .map(({ previewJson, approvalJson, ...row }) => ({
        ...row,
        review: JSON.parse(previewJson),
        approval: approvalJson ? JSON.parse(approvalJson) : null,
      }))
  }
  async preview(w: string, rootId: string, ids: string[], rebase: boolean) {
    const { root } = await this.offices.inspect(w, rootId, true)
    ensure(!root.sample, '演练项目不能指定输入。')
    return this.withPlan(w, rootId, this.resolve(w, rootId, ids), rebase, async ({ review }) => review)
  }
  private async withPlan<T>(
    w: string,
    rootId: string,
    inputs: Input[],
    rebase: boolean,
    use: (p: {
      review: IntegrationPreview
      sources: Source[]
      base: Tree
      plan: ReturnType<typeof planIntegration>
    }) => Promise<T>,
  ) {
    const versions = this.offices.backend.versions
    ensure(versions && inputs.length && (inputs.length >= 2 || rebase), '请指定多份输入或选择重新集成。')
    const {
      base: original,
      checkpoint: { project },
    } = inputs[0]
    const target = rebase ? await versions.head(project) : original
    ensure(!rebase || target !== original, '输入已基于正式版本，无需更换基线。')
    const dir = await mkdtemp(join(this.s.data, 'integration-'))
    try {
      const main = (commit: string) => ({ project, commit, branch: 'main' })
      const basePath = join(dir, 'base')
      await versions.export(main(original), basePath)
      const base = await scan(basePath)
      const sources: Source[] = []
      for (const [index, input] of inputs.entries()) {
        const dest = join(dir, String(index + 1))
        await versions.export(input.checkpoint, dest)
        const tree = await scan(dest)
        ensure(tree.digest === input.digest, '集成输入与原始检查点不一致。')
        sources.push({ source: index + 1, dir: dest, tree })
      }
      if (rebase) {
        const dest = join(dir, 'main')
        await versions.export(main(target), dest)
        sources.push({ source: 0, dir: dest, tree: await scan(dest) })
      }
      const plan = planIntegration(base, sources)
      const details = { base: original, target, inputs: identities(inputs), conflicts: plan.conflicts }
      const preview = sha(
        JSON.stringify([
          'pine-integration-v1',
          w,
          rootId,
          project,
          details,
          base.digest,
          sources.map((s) => s.tree.digest),
        ]),
      )
      this.offices.root(w, rootId, true)
      return await use({ review: { ...details, preview }, base, plan, sources })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  async combine(r: DbRun, cwd: string, inputs: Input[], decision: Approval | undefined, guard: () => void) {
    const backend = this.offices.backend
    return this.withPlan(
      r.workspaceId,
      r.rootId!,
      inputs,
      !!decision?.rebase,
      async ({ review, sources, base, plan }) => {
        guard()
        this.s.run(
          'INSERT INTO integration_reviews VALUES(?,?,?)',
          r.id,
          JSON.stringify(review),
          Date.now(),
        )
        ensure(
          review.target === r.base && (!decision || decision.preview === review.preview),
          '集成预览或正式版本已变化，请重新核对。',
        )
        const edits = resolveConflicts(plan, sources, decision?.picks ?? [])
        ensure(!review.conflicts.length || decision?.reason, '请说明解决冲突的原因。')
        ensure(backend.assertOwned && backend.saveIntegration, '当前工作空间不支持独立集成。')
        await backend.assertOwned(cwd)
        const first = await scan(cwd)
        const initial = decision?.rebase ? sources.find((s) => s.source === 0)! : sources[0]
        ensure(first.digest === initial.tree.digest, '集成工作区与固定输入不符。')
        const diff = [...edits.values()].filter((e) => !same(first.entries.get(e.key), e))
        for (const e of diff.sort((a, b) => b.key.length - a.key.length)) {
          guard()
          const old = first.entries.get(e.key)
          if (old?.mode === 0) await rmdir(join(cwd, e.key))
          else if (old) await unlink(join(cwd, e.key))
        }
        for (const e of diff.reverse()) {
          const path = join(cwd, e.key)
          if (e.mode === undefined) continue
          if (!e.mode) {
            guard()
            await mkdir(path, { mode: 0o700 })
            continue
          }
          const bytes = await fixedFile(join(e.dir, e.key), e.size!)
          ensure(sha(bytes) === e.hash, '集成期间文件发生变化。')
          guard()
          await freshFile(path, bytes)
          if (e.mode === 755) await chmod(path, 0o700)
        }
        const tree = await scan(cwd)
        for (const key of new Set([...base.entries.keys(), ...tree.entries.keys(), ...edits.keys()]))
          ensure(
            same(edits.get(key) ?? base.entries.get(key), tree.entries.get(key)),
            '集成工作区与计划不符。',
          )
        guard()
        const saved = await backend.saveIntegration(cwd, tree.digest, guard)
        this.s.run(
          'INSERT INTO integration_versions VALUES(?,?,?,?,?,?)',
          r.id,
          saved.project,
          saved.branch,
          saved.commit,
          tree.digest,
          Date.now(),
        )
        return saved.commit
      },
    )
  }
}
