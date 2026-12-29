import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { Branches } from '../../apps/server/domain/branches.js'
import { changeEmergency, emergencyState } from '../../apps/server/domain/emergency.js'
import { Releases } from '../../apps/server/domain/releases.js'
import { uid } from '../../apps/server/store/index.js'
import { VersionConflict } from '../../apps/server/workspace/backend.js'
import { layerCLI, LayerStore, type Call } from '../../apps/server/workspace/layer-cli.js'
import { setup } from './fixture.js'

type Case = Awaited<ReturnType<typeof setup>>
const review = () => ({ commandId: uid(), reason: '核对存储与执行日志', confirmed: true as const })

// The lease models a run which stopped before creating its first commit.
// Tests that use the real store create the actual project and branch separately.
async function emptyLease(ctx: Case, status = 'failed') {
  const {
      app: { offices },
      w,
      rootId,
    } = ctx,
    s = offices.store
  const { identity, base } = (await offices.inspect(w, rootId, true)).info
  const { project } = s.need<{ project: string }>(
    'SELECT project FROM version_projects WHERE identity=?',
    identity,
  )
  const run = uid(),
    branch = 'r' + uid().replaceAll('-', '')
  s.transaction(() => {
    const employeeId = offices.team(w)[0].id
    const task = offices.newTask(w, { employeeId, title: '临时分支' })
    s.run(
      `INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,root_id,base,status,ended_at)
      VALUES(?,?,?,?,'implementation','write',1,?,?,?,?)`,
      run,
      w,
      task.id,
      employeeId,
      rootId,
      base,
      status,
      Date.now(),
    )
    s.run(
      `INSERT INTO workspace_leases(run_id,project,branch,start_id,state) VALUES(?,?,?,?,'closed')`,
      run,
      project,
      branch,
      base,
    )
  })
  return { run, branch, project, commit: base }
}

async function branchFixture(ctx: Case) {
  const ref = await emptyLease(ctx)
  const state = {
    id: '1'.repeat(34),
    commit: ref.commit,
    mounts: false,
    partial: false,
    removed: false,
    attempts: 0,
    lost: false,
    leave: false,
  }
  const call: Call = async (...args) => {
    assert.ok(!args.includes('--force'))
    if (args[0] === 'workspace')
      return {
        items: state.mounts ? [{}] : [],
        not_listed: state.partial ? ['unknown'] : [],
        next_cursor: null,
      }
    assert.equal(args[0], 'branch')
    assert.equal(args[2], ref.project)
    if (args[1] === 'list') {
      assert.equal(args[4], ref.branch)
      return {
        items: state.removed
          ? []
          : [
              {
                id: state.id,
                branch: ref.branch,
                commit: state.commit,
                forked_from: ref.commit,
              },
            ],
        next_cursor: null,
      }
    }
    assert.equal(args[1], 'remove')
    assert.equal(args[3], ref.branch)
    state.attempts++
    if (!state.leave) state.removed = true
    if (state.lost) throw new Error('reply lost')
    return { ok: true, outcome: 'removed', branch: ref.branch }
  }
  const store = new LayerStore(call)
  return { ref, state, store, branches: new Branches(ctx.app.offices, store) }
}

test('清理只接受本办公室的空分支，拒绝跨项目、保留、挂载、版本漂移和并发审批', async (t) => {
  const ctx = await setup(t),
    { w, app } = ctx,
    s = app.offices.store
  const { branches, ref, state } = await branchFixture(ctx)
  const body = { ...review(), ...(await branches.preview(w, ref.run)) }
  await assert.rejects(branches.clean(uid(), body))
  await assert.rejects(branches.clean(w, { ...body, branch: 'main' }))
  state.mounts = true
  await assert.rejects(branches.clean(w, body), /挂载/)
  state.mounts = false
  state.partial = true
  await assert.rejects(branches.clean(w, body), /挂载/)
  state.partial = false
  state.commit = 'a'.repeat(66)
  await assert.rejects(branches.clean(w, body), /版本已变化/)
  state.commit = ref.commit
  state.id = '2'.repeat(34)
  await assert.rejects(branches.clean(w, body), /已改变/)
  state.id = body.branchId
  s.run("UPDATE workspace_leases SET state='retained' WHERE run_id=?", ref.run)
  await assert.rejects(branches.clean(w, body))
  s.run("UPDATE workspace_leases SET state='closed' WHERE run_id=?", ref.run)
  assert.equal(state.attempts, 0)
  const results = await Promise.allSettled([
    branches.clean(w, body),
    branches.clean(w, { ...body, commandId: uid() }),
  ])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  assert.deepEqual(await branches.clean(w, body), { id: ref.run, state: 'removed' })
  await assert.rejects(branches.clean(w, { ...body, reason: '替换理由' }), /请求编号/)
  assert.equal(state.attempts, 1)
  assert.equal(branches.list(w)[0].state, 'removed')
  assert.equal(branches.list(w)[0].reason, body.reason)
  assert.throws(() => s.run('DELETE FROM branch_cleanups'))
})

test('保留已保存、已交付、独立集成以及仍在运行或结果未知的分支', async (t) => {
  const ctx = await setup(t),
    { w, app, releases } = ctx,
    s = app.offices.store
  const first = await ctx.run()
  const source = s.revision(first.id, first.body.revisionId).sourceRunId!
  const saved = await emptyLease(ctx)
  s.run('UPDATE workspace_leases SET commit_id=start_id WHERE run_id=?', saved.run)
  const integrated = await emptyLease(ctx)
  s.run("UPDATE workspace_leases SET state='mounted' WHERE run_id=?", integrated.run)
  s.run("INSERT INTO integration_requests VALUES(?,'[]',NULL,0)", integrated.run)
  s.run("INSERT INTO integration_reviews VALUES(?,'{}',0)", integrated.run)
  s.run(
    'INSERT INTO integration_versions VALUES(?,?,?,?,?,0)',
    integrated.run,
    integrated.project,
    integrated.branch,
    integrated.commit,
    '1'.repeat(64),
  )
  s.run("UPDATE workspace_leases SET state='closed' WHERE run_id=?", integrated.run)
  const active = await emptyLease(ctx, 'running')
  assert.equal(releases.list(w).branches, undefined)
  s.run("UPDATE runs SET status='unknown',ended_at=NULL WHERE id=?", active.run)
  for (const run of [source, saved.run, integrated.run, active.run])
    await assert.rejects(releases.branches.preview(w, run))
  assert.equal(releases.list(w).branches, undefined)
})

test('清理结果未知时重启仅核对，分支仍在则保留，禁止重放', async (t) => {
  const ctx = await setup(t),
    { w } = ctx
  const { ref, state, branches, store } = await branchFixture(ctx)
  const body = { ...review(), ...(await branches.preview(w, ref.run)) }
  state.lost = state.leave = true
  await assert.rejects(branches.clean(w, body), /lost/)
  assert.equal(branches.list(w)[0].state, 'unknown')
  const next = new Branches(await ctx.restart(), store)
  assert.equal((await next.clean(w, body)).state, 'unknown')
  await assert.rejects(next.clean(w, { ...body, commandId: uid() }))
  assert.equal((await next.reconcile(w, ref.run)).state, 'retained')
  assert.equal((await next.reconcile(w, ref.run)).state, 'retained')
  assert.equal(state.attempts, 1)
})

test(
  'LayerFS · 真实存储 · 空分支审批、删除与结果核对',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const ctx = await setup(t, true),
      { w } = ctx
    const ref = await emptyLease(ctx)
    const call = layerCLI(join(ctx.app.offices.store.data, 'layerfs'))
    let attempts = 0
    const store = new LayerStore(async (...args) => {
      const result = await call(...args)
      if (args[0] === 'branch' && args[1] === 'remove') {
        attempts++
        throw new Error('lost remove reply')
      }
      return result
    })
    await store.fork({ ...ref, branch: 'main' }, ref.branch)
    const branches = new Branches(ctx.app.offices, store)
    const body = { ...review(), ...(await branches.preview(w, ref.run)) }
    await assert.rejects(branches.clean(w, body), /lost/)
    assert.equal((await branches.clean(w, body)).state, 'unknown')
    assert.equal((await branches.reconcile(w, ref.run)).state, 'removed')
    assert.equal(await store.unusedBranch(ref), null)
    assert.equal(await store.head(ref.project), ref.commit)
    assert.equal(attempts, 1)
  },
)

async function lostBeforePublish(ctx: Case, run = ctx.run) {
  const {
    w,
    app: { offices, queue },
  } = ctx
  const { body } = await run()
  const store = offices.backend.versions!
  const fault = new Releases(offices, queue.vault, {
    head: store.head.bind(store),
    export: store.export.bind(store),
    publish: async () => {
      throw new Error('publish failed before CAS')
    },
  })
  await assert.rejects(fault.publish(w, body), /before CAS/)
  return body
}

for (const action of ['read', 'detach'] as const) {
  for (const advanced of [false, true]) {
    test(`自建项目 ${action} 后在紧急停止期间${advanced ? '核对正式版本' : '人工裁决'}，保留原权限`, async (t) => {
      const ctx = await setup(t, process.env.PINE_LAYERFS_LIVE === '1')
      const {
        w,
        app: { offices },
        behavior,
      } = ctx
      const s = offices.store
      const { id } = await offices.newProject(w, {
        commandId: uid(),
        name: '自建项目',
        expectedVersion: s.office(w).version,
      })
      const { root, info } = await offices.inspect(w, id, true)
      behavior.disjoint = true
      const run = () => ctx.runAt(id, info.base)
      const body = advanced ? (await run()).body : await lostBeforePublish(ctx, run)
      if (advanced) {
        behavior.dropReply = true
        await assert.rejects(ctx.releases.publish(w, body), /lost/)
      }
      s.transaction(() => {
        offices.changeRoot(w, { action, rootId: id, expectedVersion: s.office(w).version })
        if (action === 'detach') offices.manage(w, s.office(w).version, 'archived')
      })
      changeEmergency(ctx.app.queue, w, true, { ...review(), expectedVersion: 0 })
      await ctx.app.api.close()
      if (action === 'detach') await rename(root.rootPath, root.rootPath + '.offline')
      const restarted = await ctx.restart()
      const { queue } = ctx.app
      const releases = new Releases(restarted, queue.vault, restarted.backend.versions!)
      const reset = () => changeEmergency(queue, w, false, { ...review(), expectedVersion: 1 })
      assert.equal(emergencyState(queue).unknown, 1)
      assert.throws(reset, /核对/)
      const access = () => {
        const { roots, detached, workspace } = restarted.snapshot(w)
        return { roots, detached, workspace }
      }
      const before = access()
      await assert.rejects(releases.reconcile(uid(), body.revisionId), /没有待核对/)
      await assert.rejects(releases.previewDecision(uid(), body.revisionId), /没有待核对/)
      if (action === 'detach')
        await assert.rejects(
          releases.download(w, body.revisionId, async () => {}),
          /移除/,
        )
      if (advanced) {
        await assert.rejects(releases.previewDecision(w, body.revisionId), /一致/)
        await releases.reconcile(w, body.revisionId)
      } else {
        await assert.rejects(releases.reconcile(w, body.revisionId), /没有前进/)
        const preview = await releases.previewDecision(w, body.revisionId)
        await releases.decide(w, { ...review(), settled: true, ...preview })
      }
      assert.equal(releases.list(w).releases[0].state, advanced ? 'published' : 'closed')
      assert.equal(emergencyState(queue).unknown, 0)
      assert.equal(reset().stopped, false)
      assert.deepEqual(access(), before)
      await assert.rejects(releases.publish(w, body), /授权|移除/)
      await assert.rejects(releases.previewDecision(w, body.revisionId), /没有待核对/)
      assert.equal(behavior.publications, Number(advanced))
    })
  }
}

test('移除项目后仍须核对原项目身份和交付凭证', async (t) => {
  const ctx = await setup(t)
  const {
    w,
    rootId,
    releases,
    app: { offices, queue },
  } = ctx
  const { revisionId } = await lostBeforePublish(ctx)
  const s = offices.store
  const root = offices.root(w, rootId)
  s.transaction(() =>
    offices.changeRoot(w, { action: 'detach', rootId, expectedVersion: s.office(w).version }),
  )
  const setOrigin = (path: string) =>
    s.run('UPDATE version_projects SET origin=? WHERE identity=?', path, root.identity)
  setOrigin(root.rootPath + '.other')
  await assert.rejects(releases.previewDecision(w, revisionId), /不属于/)
  await assert.rejects(releases.reconcile(w, revisionId), /不属于/)
  setOrigin(root.rootPath)
  const report = s.need<{ id: string }>(
    "SELECT id FROM artifacts WHERE revision_id=? AND kind='report'",
    revisionId,
  )
  const { file } = queue.vault.get(w, report.id)
  await rename(file, file + '.missing')
  await assert.rejects(releases.previewDecision(w, revisionId), /报告不可读/)
  await assert.rejects(releases.reconcile(w, revisionId), /报告不可读/)
  assert.equal(releases.list(w).releases[0].state, 'unknown')
  assert.equal(ctx.behavior.publications, 0)
})

test('异常发布裁决固定候选、主版本、摘要与审批状态，重启后不重发，只允许新候选', async (t) => {
  const ctx = await setup(t),
    { w, releases } = ctx
  const lost = await lostBeforePublish(ctx)
  const other = await ctx.run()
  await assert.rejects(releases.publish(w, other.body), /需要核对/)
  await assert.rejects(releases.reconcile(w, lost.revisionId), /没有前进/)
  const body = {
    ...review(),
    settled: true as const,
    ...(await releases.previewDecision(w, lost.revisionId)),
  }
  assert.equal(body.observedMain, lost.expectedMain)
  for (const changed of [
    { candidate: other.body.candidate },
    { observedMain: other.body.candidate },
    { observedTree: '0'.repeat(64) },
    { expectedVersion: body.expectedVersion + 1 },
    { requestedAt: 0 },
  ])
    await assert.rejects(releases.decide(w, { ...body, ...changed }), /已变化/)
  await assert.rejects(releases.decide(uid(), body))
  const results = await Promise.allSettled([
    releases.decide(w, body),
    releases.reconcile(w, lost.revisionId),
  ])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  const office = await ctx.restart()
  const after = new Releases(office, ctx.app.queue.vault, office.backend.versions!)
  assert.deepEqual(await after.decide(w, body), { id: lost.revisionId })
  await assert.rejects(after.decide(w, { ...body, reason: '修改裁决' }), /请求编号/)
  await assert.rejects(after.reconcile(w, lost.revisionId), /没有待核对/)
  await assert.rejects(after.publish(w, lost), /已经发起/)
  const record = after.list(w).releases[0]
  assert.equal(record.state, 'closed')
  assert.equal(record.published, null)
  assert.equal(record.reason, body.reason)
  assert.equal(record.observedMain, body.observedMain)
  assert.throws(() => office.store.run('DELETE FROM release_decisions'))
  assert.equal(ctx.state.publications, 0)
  await after.publish(w, other.body)
  assert.equal(ctx.state.publications, 1)
})

test('主版本已前进且与候选一致时只允许核对成功，禁止裁决覆盖', async (t) => {
  const { run, w, releases, state } = await setup(t)
  const { body } = await run()
  state.lost = true
  await assert.rejects(releases.publish(w, body), /lost/)
  await assert.rejects(releases.previewDecision(w, body.revisionId), /一致/)
  await releases.reconcile(w, body.revisionId)
  assert.equal(releases.list(w).releases[0].state, 'published')
  assert.equal(state.publications, 1)
})

test('发布成功后导出发生冲突仍须人工核对，不能当作发布未执行', async (t) => {
  const { w, app, run, releases, state } = await setup(t)
  const { body } = await run()
  const store = app.offices.backend.versions!
  const fault = new Releases(app.offices, app.queue.vault, {
    head: store.head.bind(store),
    publish: store.publish.bind(store),
    async export(ref, dir) {
      if (ref.branch === 'main') throw new VersionConflict()
      await store.export(ref, dir)
    },
  })
  await assert.rejects(fault.publish(w, body), VersionConflict)
  assert.equal(releases.list(w).releases[0].state, 'unknown')
  await releases.reconcile(w, body.revisionId)
  assert.equal(releases.list(w).releases[0].state, 'published')
  assert.equal(state.publications, 1)
})

test('HTTP 分支清理与裁决需要所有者、显式审批和理由', async (t) => {
  const ctx = await setup(t)
  const { w } = ctx
  const lost = await lostBeforePublish(ctx)
  async function session(key: string, remote?: string) {
    const { api } = ctx.app
    const host = remote ? new URL(remote).host : '127.0.0.1:undefined'
    const origin = remote ?? 'http://' + host
    const login = await api.inject({
      url: '/api/session',
      method: 'POST',
      headers: { host, origin },
      payload: { ticket: key },
    })
    assert.equal(login.statusCode, 200, login.body)
    const headers = {
      host,
      origin,
      cookie: login.headers['set-cookie']!.toString().split(';')[0],
      'x-pine-csrf': login.json().csrf,
    }
    return (path: string, payload: object = {}) =>
      api.inject({
        method: 'POST',
        url: '/api/workspaces/' + w + path,
        payload,
        headers,
      })
  }
  const post = await session(ctx.app.ticket)
  const account = await post('/accounts', { commandId: uid(), role: 'editor', name: '协作', days: 1 })
  const member = await session(account.json().key)
  const preview = '/versions/' + lost.revisionId + '/decision-preview'
  const recovery = [
    preview,
    '/versions/' + lost.revisionId + '/reconcile',
    '/versions/decide',
    '/versions/branches/' + uid() + '/reconcile',
  ]
  for (const path of [...recovery, '/versions/branches/clean', '/versions/branches/' + uid() + '/preview'])
    assert.equal((await member(path)).statusCode, 403)
  const response = await post(preview)
  assert.equal(response.statusCode, 200, response.body)
  const body = { ...review(), settled: true, ...response.json() }
  for (const invalid of [{ reason: ' ' }, { confirmed: false }, { settled: false }, { force: true }])
    assert.equal((await post('/versions/decide', { ...body, ...invalid })).statusCode, 400)
  assert.equal((await post('/versions/decide', body)).statusCode, 200)
  const origin = 'https://pine.invalid'
  await ctx.restart(undefined, origin)
  const remote = await session(ctx.app.ticket, origin)
  for (const path of recovery)
    assert.equal((await remote(path, path === '/versions/decide' ? body : {})).statusCode, 403)
})
