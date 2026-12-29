import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { Releases } from '../../apps/server/domain/releases.js'
import { createApp } from '../../apps/server/http/app.js'
import { layerCLI, LayerStore } from '../../apps/server/workspace/layer-cli.js'
import { scan } from '../../apps/server/workspace/tree.js'
import { setup } from './fixture.js'

// The parent closes its only SQLite writer before the child opens the same
// disposable office. Kill only the child, leaving LayerFS and the parent alive.
function crashAt(data: string, source: string, w: string, payload: object, operation: string) {
  const child = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      './tests/workspace/without-git.mjs',
      '--input-type=module',
      '-e',
      `
      import { join } from 'node:path'
      import { createApp } from './apps/server/http/app.ts'
      import { Releases } from './apps/server/domain/releases.ts'
      import { layerCLI } from './apps/server/workspace/layer-cli.ts'
      import { uid } from './apps/server/store/index.ts'
      import { dispatch } from './packages/shared/index.ts'
      const [, data, source, w, raw] = process.argv
      const input = JSON.parse(raw)
      const config = { data, grants: [{ path: source, write: true }], codex: true }
      ${operation}
    `,
      data,
      source,
      w,
      JSON.stringify(payload),
    ],
    { cwd: new URL('../../', import.meta.url), encoding: 'utf8', timeout: 120000 },
  )
  assert.ifError(child.error)
  assert.equal(child.signal, 'SIGKILL', child.stderr)
}

test(
  'LayerFS · 真实挂载 · 主分支已前进但发布回执尚未落库时服务中断，重启后仅核对',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const ctx = await setup(t, true)
    const { w, root, rootId, behavior } = ctx
    const { body } = await ctx.run()
    const next = await ctx.restart((data) =>
      crashAt(
        data,
        root,
        w,
        body,
        `
      const call = layerCLI(join(data, 'layerfs'))
      const { offices, queue } = await createApp({
        ...config,
        async layerCall(...args) {
          const reply = await call(...args)
          if (args[0] === 'branch' && args[1] === 'publish' && reply.commit)
            process.kill(process.pid, 'SIGKILL')
          return reply
        }
      })
      const releases = new Releases(offices, queue.vault, offices.backend.versions)
      await releases.publish(w, input)
    `,
      ),
    )
    const releases = new Releases(next, ctx.app.queue.vault, next.backend.versions!)
    assert.partialDeepStrictEqual(releases.list(w).releases, [
      { revisionId: body.revisionId, state: 'unknown', published: null },
    ])
    const { info } = await next.inspect(w, rootId, true)
    assert.notEqual(info.base, body.expectedMain)
    await assert.rejects(releases.publish(w, body), /核对/)
    assert.deepEqual(await releases.reconcile(w, body.revisionId), { id: info.base })
    assert.deepEqual(await releases.publish(w, body), { id: info.base })
    assert.equal(releases.list(w).releases[0].state, 'published')
    assert.equal(behavior.publications, 0)
    assert.equal(behavior.launches, 1)
    assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'initial')
  },
)

test(
  'LayerFS · 真实挂载 · 独立集成版本封存后服务中断，保留挂载与来源，不重跑或继承验收',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const ctx = await setup(t, true)
    const { w, root, rootId, behavior } = ctx
    behavior.disjoint = true
    const first = await ctx.run(),
      second = await ctx.run()
    const inputs = [first.body.revisionId, second.body.revisionId]
    const next = await ctx.restart((data) =>
      crashAt(
        data,
        root,
        w,
        {
          inputRevisionIds: inputs,
          rootId,
          expectedBase: first.body.expectedMain,
        },
        `
      const { offices, queue } = await createApp({
        ...config,
        start() {
          if (!offices.store.one('SELECT 1 FROM integration_versions'))
            throw new Error('integration was not saved')
          process.kill(process.pid, 'SIGKILL')
        },
      })
      const s = offices.store, employeeId = offices.team(w)[0].id
      const id = s.transaction(() => offices.newTask(w, { employeeId, title: '恢复独立集成版本' })).id
      s.transaction(() => queue.dispatch(w, id, dispatch.parse({
        ...input, commandId: uid(), employeeId, mode: 'write', expectedVersion: s.task(w, id).version,
        confirmWrite: true, confirmModel: true,
      })))
      queue.kick()
    `,
      ),
    )
    const s = next.store
    const row = s.need<{
      runId: string
      project: string
      branch: string
      commitId: string
      digest: string
      state: string
    }>('SELECT i.*,l.state FROM integration_versions i JOIN workspace_leases l USING(run_id)')
    assert.equal(row.state, 'retained')
    assert.equal(s.job(w, row.runId).status, 'unknown')
    const [record] = ctx.app.queue.integration.history(w)
    assert.deepEqual(
      record.review.inputs.map((r) => r.id),
      inputs,
    )
    assert.equal(record.commitId, row.commitId)
    assert.equal(record.candidate, null)
    assert.equal(s.one('SELECT 1 FROM revisions WHERE source_run_id=?', row.runId), undefined)
    assert.equal(s.one('SELECT 1 FROM version_releases'), undefined)
    assert.equal(behavior.launches, 2)
    assert.equal(behavior.saves, 2)
    const call = layerCLI(join(s.data, 'layerfs')),
      store = new LayerStore(call)
    const restored = join(ctx.dir, 'integrated')
    await store.export({ project: row.project, branch: row.branch, commit: row.commitId }, restored)
    assert.equal((await scan(restored)).digest, row.digest)
    for (const file of ['file1.txt', 'file2.txt'])
      assert.equal(await readFile(join(restored, file), 'utf8'), 'content')
    assert.equal(await store.head(row.project), first.body.expectedMain)
    // Normal detach only after checking the dead writer left a clean overlay.
    const handle = 'host:' + row.branch
    assert.partialDeepStrictEqual(await call('workspace', 'doctor', handle, '--fail-on', 'not_checked'), {
      ok: true,
    })
    const status = (await call('workspace', 'status', handle, '--detail')) as { changes: unknown[] }
    assert.partialDeepStrictEqual(status, {
      branch: row.branch,
      branch_head: row.commitId,
      activity: 'idle',
      partial: false,
    })
    assert.deepEqual(status.changes, [])
    await store.unmount(row.branch)
    assert.deepEqual(await call('workspace', 'list'), { items: [] })
  },
)

test(
  'LayerFS · 真实挂载 · 服务写入后中断，重启保留未提交文件且不重发',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-interrupted-')))
    t.diagnostic('LayerFS test data retained for safe offline cleanup ' + dir)
    const data = join(dir, 'office')
    const source = join(dir, 'source')
    await mkdir(source)
    await writeFile(join(source, 'title.txt'), 'initial')
    // Only this disposable server dies. Its LayerFS daemon must stay alive.
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--import',
        './tests/workspace/without-git.mjs',
        '--input-type=module',
        '-e',
        `
          import { writeFileSync } from 'node:fs'
          import { join } from 'node:path'
          import { createApp } from './apps/server/http/app.ts'
          import { uid } from './apps/server/store/index.ts'
          import { dispatch } from './packages/shared/index.ts'
          const [, data, source] = process.argv
          const { offices, queue } = await createApp({
            data, grants: [{ path: source, write: true }], codex: true,
            start(options) {
              options.onIdentity(uid(), uid())
              writeFileSync(join(options.cwd, 'title.txt'), 'unsaved', { flush: true })
              process.kill(process.pid, 'SIGKILL')
            },
          })
          const s = offices.store
          const w = s.transaction(() => offices.create('中断恢复', [offices.lobby().available[0].id])).id
          const rootId = offices.snapshot(w).roots[0].id
          const employeeId = offices.team(w)[0].id
          const expectedBase = (await offices.inspect(w, rootId, true)).info.base
          const id = s.transaction(() => offices.newTask(w, { employeeId, title: '修改标题' })).id
          s.transaction(() => queue.dispatch(w, id, dispatch.parse({
            commandId: uid(), employeeId, mode: 'write', rootId, expectedBase,
            expectedVersion: s.task(w, id).version, confirmWrite: true, confirmModel: true,
          })))
          queue.kick()
        `,
        data,
        source,
      ],
      { cwd: new URL('../../', import.meta.url), encoding: 'utf8', timeout: 120000 },
    )
    assert.ifError(child.error)
    assert.equal(child.signal, 'SIGKILL', child.stderr)
    const call = layerCLI(join(data, 'layerfs'))
    const store = new LayerStore(call)
    let starts = 0
    const app = await createApp({
      data,
      grants: [{ path: source, write: true }],
      codex: true,
      start() {
        starts++
        throw new Error('禁止重发')
      },
    })
    let lease: { runId: string; branch: string; project: string; startId: string; state: string }
    try {
      const s = app.offices.store
      lease = s.need('SELECT * FROM workspace_leases')
      const run = s.need<{ status: string; workspaceId: string }>(
        'SELECT * FROM runs WHERE id=?',
        lease.runId,
      )
      assert.equal(lease.state, 'retained')
      assert.equal(run.status, 'unknown')
      assert.deepEqual(s.all('SELECT id FROM revisions'), [])
      const cwd = join(data, 'copies', run.workspaceId, lease.runId)
      assert.notEqual((await stat(cwd)).dev, (await stat(dirname(cwd))).dev)
      assert.equal(await readFile(join(cwd, 'title.txt'), 'utf8'), 'unsaved')
      assert.equal(await readFile(join(source, 'title.txt'), 'utf8'), 'initial')
      assert.equal(await store.head(lease.project), lease.startId)
    } finally {
      await app.api.close()
    }
    assert.equal(starts, 0)
    // After the only writer exits, independently inspect and save the test file
    // to its private branch. Never force an unmount or publish this recovery.
    const { branch, project, startId } = lease
    const handle = 'host:' + branch
    assert.partialDeepStrictEqual(await call('workspace', 'doctor', handle, '--fail-on', 'not_checked'), {
      ok: true,
    })
    assert.partialDeepStrictEqual(await call('workspace', 'status', handle, '--detail'), {
      branch,
      branch_head: startId,
      activity: 'idle',
      partial: false,
      changes: [{ path: '/title.txt', change: 'modified', type: 'file' }],
    })
    const commit = await store.save(branch, startId)
    assert.notEqual(commit, startId)
    const restored = join(dir, 'restored')
    await store.export({ project, branch, commit }, restored)
    assert.equal(await readFile(join(restored, 'title.txt'), 'utf8'), 'unsaved')
    await store.unmount(branch)
    assert.deepEqual(await call('workspace', 'list'), { items: [] })
  },
)
