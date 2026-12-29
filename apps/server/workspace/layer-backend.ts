import { basename, dirname, join } from 'node:path'
import { lstat, mkdir, mkdtemp, realpath, rm, rmdir } from 'node:fs/promises'
import { seedSample, writeSample } from '../checkout/storefront.js'
import { directory, fixedFile, freshFile, MiB, outside, realDir } from '../checkout/io.js'
import { lockInfo } from '../checkout/project-npm.js'
import { ensure, uid, type Store } from '../store/index.js'
import type { Checkpoint, WorkspaceBackend, Proof, ImportSource } from './backend.js'
import { LayerStore, layerCLI, layerId, type Call } from './layer-cli.js'
import { changes, scan } from './tree.js'

type Project = { project: string; identity: string; initialId: string }
type Lease = { project: string; branch: string; startId: string; state: string }
type DirectoryId = { dev: number; ino: number }
const main = (project: string, commit: string) => ({ project, branch: 'main', commit })
const unique = (prefix: string) => prefix + uid().replaceAll('-', '')
const stale = '项目正式版本已更改，请刷新后重新派单。'

export class LayerBackend implements WorkspaceBackend {
  readonly kind = 'layerfs'
  readonly parallelWrites = true
  readonly pathIdentity = false
  acceptsVersion(id: string) {
    return layerId.safeParse(id).success
  }
  readonly versions: LayerStore
  private readonly home: string
  private sampleRoot = ''
  private readonly owned = new Map<string, DirectoryId & { mountTarget?: DirectoryId; digest?: string }>()
  constructor(
    private s: Store,
    call?: Call,
  ) {
    this.home = join(s.data, 'layerfs')
    this.versions = new LayerStore(call ?? layerCLI(this.home))
  }
  private find(root: string) {
    return this.s.one<Project>('SELECT * FROM version_projects WHERE origin=?', root)
  }
  private project(root: string) {
    const row = this.find(root)
    ensure(row, '未登记的 LayerFS 项目。')
    return row
  }
  private async scratch<T>(fn: (dir: string) => Promise<T>) {
    const dir = await mkdtemp(join(this.s.data, 'stage-'))
    try {
      return await fn(dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  async init(sample: string) {
    this.sampleRoot = sample
    ensure(
      (await directory(this.home)) === this.home && !((await lstat(this.home)).mode & 0o077),
      'LayerFS 目录须为独占目录。',
    )
    const any = !!this.s.one('SELECT 1 FROM version_projects LIMIT 1')
    await this.versions.init(any)
    // A process death is not evidence that a writer stopped. Never discard or
    // force-detach a previous daemon's overlay, even when the DB looks idle.
    this.s.run(
      "UPDATE workspace_leases SET state='retained' WHERE state IN ('preparing','mounted','saved')",
    )
    ensure((await directory(sample)) === sample, '演练目录无效。')
  }
  async identify(
    root: string,
    source?: ImportSource,
    guard?: () => void,
    beforeImport?: (project: string, digest: string) => void,
  ) {
    const existing = this.find(root)
    if (existing) return existing.identity
    guard?.()
    ensure(
      !this.s.one('SELECT 1 FROM workspace_roots WHERE root_path=?', root),
      '项目存储记录丢失，请从完整备份恢复。',
    )
    const project = 'pine/' + unique('p')
    const initial = await this.scratch(async (dir) => {
      const stage = join(dir, 'input')
      await mkdir(stage, { mode: 0o700 })
      if (root === this.sampleRoot) await seedSample(stage)
      else if (source) {
        const copy = join(dir, 'external')
        await source(root, copy)
        await scan(copy, stage, true)
      } else await scan(root, stage)
      const before = await scan(stage)
      guard?.()
      beforeImport?.(project, before.digest)
      const commit = await this.versions.import(project, stage)
      const check = join(dir, 'check')
      await this.versions.export(main(project, commit), check)
      ensure((await scan(check)).digest === before.digest, '导入的项目与原始文件不一致。')
      return commit
    })
    const identity = 'layerfs:' + project
    this.s.run(
      'INSERT INTO version_projects(origin,project,identity,initial_id) VALUES(?,?,?,?)',
      root,
      project,
      identity,
      initial,
    )
    return identity
  }
  async inspect(root: string) {
    const { project, identity } = this.project(root)
    const base = await this.versions.head(project)
    return { identity, base, fingerprint: base, dirty: false }
  }
  private async track(cwd: string, mountTarget?: DirectoryId, digest?: string) {
    const { dev, ino } = await lstat(cwd)
    ensure((await realDir(cwd)) === cwd, '工作目录已改变。')
    this.owned.set(cwd, { dev, ino, mountTarget, digest })
  }
  async assertOwned(cwd: string) {
    const entry = this.owned.get(cwd),
      st = await lstat(cwd)
    ensure(
      entry &&
        st.isDirectory() &&
        st.dev === entry.dev &&
        st.ino === entry.ino &&
        (await realpath(cwd)) === cwd,
      '执行目录已变更，已停止处理。',
    )
  }
  private lease(cwd: string) {
    return this.s.need<Lease>('SELECT * FROM workspace_leases WHERE run_id=?', basename(cwd))
  }
  private async prepare(root: string, cwd: string) {
    ensure((await outside(dirname(cwd), root, this.home)) === dirname(cwd), '工作目录无效。')
  }
  async open(
    root: string,
    cwd: string,
    base: string,
    write: boolean,
    previous?: Proof,
    guard?: () => void,
  ) {
    const info = await this.inspect(root)
    guard?.()
    ensure(previous || info.base === base, stale)
    if (!write) {
      await this.materialize(root, cwd, base, previous, true)
      return info
    }
    await this.prepare(root, cwd)
    const { project } = this.project(root)
    const start = previous ? previous.checkpoint : main(project, base)
    ensure(start && start.project === project, '找不到同项目的返工版本。')
    // Pin the expected tree independently of the mutable mount. The commit
    // returned by mount alone does not attest to its visible bytes or modes.
    const inputDigest = previous
      ? previous.digest
      : await this.scratch(async (dir) => {
          const clean = join(dir, 'base')
          await this.versions.export(start, clean)
          return (await scan(clean)).digest
        })
    const branch = unique('r'),
      run = basename(cwd)
    guard?.()
    this.s.run(
      "INSERT INTO workspace_leases(run_id,project,branch,start_id,state) VALUES(?,?,?,?,'preparing')",
      run,
      project,
      branch,
      start.commit,
    )
    try {
      await this.versions.fork(start, branch)
      await mkdir(cwd, { mode: 0o700 })
      const target = await lstat(cwd)
      guard?.()
      await this.versions.mount(project, branch, cwd, start.commit)
      await this.track(cwd, target)
      this.s.run("UPDATE workspace_leases SET state='mounted' WHERE run_id=?", run)
      ensure((await scan(cwd)).digest === inputDigest, '输入检查点内容不符。')
      await this.assertOwned(cwd)
      return info
    } catch (e) {
      // The scheduler also calls release after a failed open. Leave this mount for inspection.
      this.owned.delete(cwd)
      this.s.run("UPDATE workspace_leases SET state='retained' WHERE run_id=?", run)
      throw e
    }
  }
  async materialize(root: string, cwd: string, base: string, proof?: Proof, track = false) {
    await this.prepare(root, cwd)
    const { project } = this.project(root)
    const ref = proof ? proof.checkpoint : main(project, base)
    ensure(ref && ref.project === project, '找不到当前项目的版本。')
    await this.versions.export(ref, cwd)
    const tree = await scan(cwd)
    if (proof) {
      ensure(tree.digest === proof.digest, '验证环境与候选版本内容不一致。')
    }
    if (proof || track) await this.track(cwd, undefined, tree.digest)
  }
  async sample(cwd: string, fix: boolean) {
    await this.assertOwned(cwd)
    ensure(this.lease(cwd).project === this.project(this.sampleRoot).project, '仅支持内置演练项目。')
    await writeSample(cwd, fix)
  }
  async digest(cwd: string) {
    return (await scan(cwd)).digest
  }
  async lock(root: string, base: string) {
    return this.scratch(async (dir) => {
      const cwd = join(dir, 'source')
      await this.materialize(root, cwd, base)
      return lockInfo(await fixedFile(join(cwd, 'package-lock.json'), 2 * MiB))
    })
  }
  private retain(cwd: string) {
    this.owned.delete(cwd)
    this.s.run("UPDATE workspace_leases SET state='retained' WHERE run_id=?", basename(cwd))
  }
  async saveIntegration(cwd: string, digest: string, guard?: () => void) {
    await this.assertOwned(cwd)
    const { project, branch, startId, state } = this.lease(cwd)
    ensure(state === 'mounted', '当前工作区尚未挂载。')
    try {
      guard?.()
      const ref = { project, branch, commit: await this.versions.save(branch, startId) }
      await this.scratch(async (dir) => {
        const dest = join(dir, 'integrated')
        await this.versions.export(ref, dest)
        ensure((await scan(dest)).digest === digest, '集成检查点与计划不符。')
      })
      await this.assertOwned(cwd)
      ensure((await this.digest(cwd)) === digest, '集成保存期间工作区已改变。')
      return ref
    } catch (error) {
      this.retain(cwd)
      throw error
    }
  }
  async seal(cwd: string, base: string, artifacts: string, guard?: () => void) {
    await this.assertOwned(cwd)
    const { project, branch, startId, state } = this.lease(cwd)
    ensure(state === 'mounted', '当前工作区尚未挂载。')
    const expected = await this.digest(cwd)
    const integrated = this.s.one<{ commitId: string }>(
      'SELECT commit_id FROM integration_versions WHERE run_id=?',
      basename(cwd),
    )
    // A lost commit response may hide a successful write. Do not detach
    // that workspace or retry the operation before its branch is inspected.
    let commit: string
    try {
      guard?.()
      // Rewriting a file with identical bytes can still leave a dirty overlay.
      commit = await this.versions.save(branch, integrated?.commitId ?? startId)
    } catch (error) {
      this.retain(cwd)
      throw error
    }
    ensure(integrated || commit !== startId, '本轮没有产生新的文件版本。')
    this.s.run(
      "UPDATE workspace_leases SET state='saved',commit_id=? WHERE run_id=?",
      commit,
      basename(cwd),
    )
    const checkpoint: Checkpoint = { project, branch, commit }
    return this.scratch(async (dir) => {
      const before = join(dir, 'before'),
        after = join(dir, 'after')
      await this.versions.export(main(project, base), before)
      await this.versions.export(checkpoint, after)
      const { files, digest, body } = await changes(before, after, commit)
      ensure(expected === digest, '保存版本与执行目录不一致，已停止交付。')
      const patch = join(artifacts, 'changes.txt')
      await freshFile(patch, body)
      return { digest, files, patch, checkpoint }
    })
  }
  forget(cwd: string) {
    this.owned.delete(cwd)
  }
  async release(cwd: string) {
    const entry = this.owned.get(cwd)
    if (!entry) return
    try {
      await this.assertOwned(cwd)
      if (entry.mountTarget) {
        const { branch } = this.lease(cwd)
        await this.versions.unmount(branch)
        // Only remove our original empty directory, never a live or replaced mount.
        const target = await lstat(cwd)
        ensure(
          target.dev === entry.mountTarget.dev &&
            target.ino === entry.mountTarget.ino &&
            (await realDir(cwd)) === cwd,
          '卸载后的工作目录身份不符，已保留现场。',
        )
        await rmdir(cwd)
        this.s.run("UPDATE workspace_leases SET state='closed' WHERE run_id=?", basename(cwd))
      } else {
        // Only a pristine, still-owned export is disposable. Unexpected
        // output or a replaced directory must go through owner review.
        ensure(entry.digest && entry.digest === (await scan(cwd)).digest, '导出副本有变动，已保留现场。')
        await this.assertOwned(cwd)
        await rm(cwd, { recursive: true })
      }
    } catch (e) {
      if (entry.mountTarget)
        this.s.run("UPDATE workspace_leases SET state='retained' WHERE run_id=?", basename(cwd))
      throw e
    } finally {
      this.owned.delete(cwd)
    }
  }
}
