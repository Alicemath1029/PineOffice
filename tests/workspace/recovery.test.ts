import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, rmdir, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { changeEmergency, emergencyState } from '../../apps/server/domain/emergency.js'
import { WorkspaceRecovery } from '../../apps/server/domain/workspace-recovery.js'
import { uid } from '../../apps/server/store/index.js'
import { layerCLI, LayerStore } from '../../apps/server/workspace/layer-cli.js'
import { inspect, reviewedWorkspaces } from '../../scripts/offline-check.js'
import { Client, denied, scope } from '../http/client.js'
import type { WorkspacePreview, WorkspaceReceipt, VersionState } from '../../packages/shared/versions.js'
import { setup } from './fixture.js'

const command = (expectedVersion: number) => ({
  commandId: uid(),
  expectedVersion,
  confirmed: true as const,
  reason: '核查外部操作',
})
const approval = (result: WorkspacePreview) => ({
  ...result,
  settled: true as const,
  confirmed: true as const,
  commandId: uid(),
  reason: '已保存并核对文件，确认没有活动进程',
})

test('离线归档逐份核对结案回执、租约和私有分支，拒绝缺失、重复或漂移', async (t) => {
  const f = await setup(t)
  const {
    w,
    app: { offices },
  } = f
  const s = offices.store
  const store = new LayerStore(f.call)
  const recovery = new WorkspaceRecovery(offices, store)
  f.behavior.dropCommit = true
  await assert.rejects(f.run(), /工作区状态待核对/)
  const [{ runId, branch }] = f.releases.list(w).retained
  const handle = 'host:' + branch
  const cwd = f.mounts.get(handle)!.cwd
  await f.call('workspace', 'unmount', handle)
  const body = approval(await recovery.preview(w, runId))
  const receipt = await recovery.close(w, body)
  const check = () => reviewedWorkspaces(s.db, store)
  assert.equal((await check()).reviewed.get('copies/' + w + '/' + runId), receipt.directory)
  await rmdir(cwd) // Restored archives omit the reviewed empty directory.
  assert.equal((await check()).snapshots[0].commit_id, receipt.observedHead)
  const update = (fields: object) =>
    s.run(
      'UPDATE commands SET result_json=? WHERE command_id=?',
      JSON.stringify({ ...receipt, ...fields }),
      body.commandId,
    )
  for (const fields of [
    { observedHead: undefined },
    { observedHead: null },
    { observedTree: null },
    { branchId: null },
    { runId: uid() },
    { expected: receipt.observedHead },
    { branch: 'r' + '0'.repeat(32) },
    { branchId: 'f'.repeat(34) },
    { observedHead: receipt.expected },
    { branchId: null, observedHead: null, observedTree: null },
  ]) {
    update(fields)
    await assert.rejects(check(), /结案回执/)
  }
  update({})
  s.run("UPDATE workspace_leases SET state='retained' WHERE run_id=?", runId)
  await assert.rejects(check(), /结案回执/)
  s.run("UPDATE workspace_leases SET state='closed' WHERE run_id=?", runId)
  const drift = new LayerStore(async (...args) => {
    if (args[0] === 'branch' && args[1] === 'list')
      return {
        items: [
          { branch, id: receipt.branchId, commit: receipt.observedHead, forked_from: receipt.observedHead },
        ],
        next_cursor: null,
      }
    return f.call(...args)
  })
  await assert.rejects(reviewedWorkspaces(s.db, drift), /起点/)
  s.command(w, 'workspace.close', { commandId: uid() }, () => receipt)
  await assert.rejects(check(), /结案回执/)
  s.run("DELETE FROM commands WHERE name='workspace.close'")
  await assert.rejects(check(), /结案回执/)
})

test('首次写入核对固定主版本，挂载异常不启动模型、不交付', async (t) => {
  const f = await setup(t)
  f.state.corruptMount = true
  await assert.rejects(f.run(), /输入检查点内容不符/)
  assert.equal(f.behavior.launches, 0)
  assert.equal(f.behavior.saves, 0)
  assert.equal(f.mounts.size, 1)
  assert.equal(f.app.queue.s.one('SELECT id FROM revisions'), undefined)
  assert.equal(emergencyState(f.app.queue).unknown, 1)
})

test('保存回执丢失阻断定时和手工写入、发布与紧急解除，重启后保留', async (t) => {
  const f = await setup(t)
  const {
    w,
    rootId,
    app: { queue, timers, offices },
  } = f
  const s = queue.s
  const { body } = await f.run()
  const at = Date.now() + 600000
  const job = {
    title: '按时修改',
    details: '更新文件',
    mode: 'write' as const,
    rootId,
    employeeId: offices.team(w)[0].id,
    expectedBase: body.expectedMain,
    profileVersion: 0,
    at,
    every: 5,
    limit: 2,
  }
  s.transaction(() => timers.add(w, job))
  f.behavior.dropCommit = true
  await timers.tick(at)
  const deadline = Date.now() + 5000
  while ((!f.releases.list(w).retained.length || queue.inFlightCount) && Date.now() < deadline)
    await sleep(10)
  assert.equal(f.releases.list(w).retained.length, 1)
  f.behavior.dropCommit = false
  await timers.tick(at + 300000)
  assert.equal(timers.list(w)[0].state, 'failed')
  assert.equal(timers.list(w)[0].count, 1)
  assert.throws(() => s.transaction(() => timers.add(w, job)), /保留的工作区/)
  await assert.rejects(f.run(), /保留的工作区/)
  await assert.rejects(f.releases.publish(w, body), /保留的工作区/)
  assert.equal(f.behavior.launches, 2)
  assert.equal(f.behavior.saves, 2)
  assert.equal(f.behavior.publications, 0)
  assert.equal(changeEmergency(queue, w, true, command(0)).unknown, 1)
  assert.throws(() => changeEmergency(queue, w, false, command(1)), /保留工作区/)
  await f.restart()
  assert.equal(emergencyState(f.app.queue).unknown, 1)
  assert.throws(() => changeEmergency(f.app.queue, w, false, command(1)), /保留工作区/)
  assert.equal(f.mounts.size, 1)
  assert.equal(f.behavior.launches, 2)
})

test('人工核对拒绝挂载、残余文件、过期观察与竞争关闭，保留原始状态', async (t) => {
  const f = await setup(t)
  const {
    w,
    app: { offices, queue },
  } = f
  const recovery = new WorkspaceRecovery(offices, offices.backend.versions!)
  f.behavior.dropCommit = true
  await assert.rejects(f.run(), /工作区状态待核对/)
  const [{ runId: id, branch }] = f.releases.list(w).retained
  const handle = 'host:' + branch,
    cwd = f.mounts.get(handle)!.cwd
  await assert.rejects(recovery.preview(w, id), /挂载/)
  assert.equal(await readFile(join(cwd, 'hello.txt'), 'utf8'), 'initial 1')
  await f.call('workspace', 'unmount', handle)
  await assert.rejects(recovery.preview(uid(), id), /不属于/)
  const first = await recovery.preview(w, id)
  assert.notEqual(first.expected, first.observedHead)
  const path = join(cwd, 'unsaved')
  await writeFile(path, '保留现场')
  await assert.rejects(recovery.close(w, approval(first)), /保全/)
  assert.equal(await readFile(path, 'utf8'), '保留现场')
  await unlink(path)
  const preview = await recovery.preview(w, id)
  await assert.rejects(recovery.close(w, approval({ ...preview, observedHead: first.expected })), /变化/)
  const input = approval(preview)
  const settled = await Promise.allSettled([recovery.close(w, input), recovery.close(w, approval(preview))])
  assert.deepEqual(
    settled.map((x) => x.status),
    ['fulfilled', 'rejected'],
  )
  assert.equal((await recovery.close(w, input)).actor, 'local-owner')
  await assert.rejects(recovery.close(w, { ...input, reason: '改写理由' }), /请求编号/)
  assert.equal(queue.s.job(w, id).status, 'failed')
  assert.equal(f.releases.list(w).branches, undefined)
  assert.equal(f.releases.list(w).recovered?.length, 1)
  assert.equal(queue.s.one('SELECT 1 FROM revisions'), undefined)
  assert.equal(f.behavior.saves, 1)
  f.behavior.dropCommit = false
  await f.run()
  assert.equal(f.behavior.saves, 2)
})

test('工作区人工核对仅限本机所有者，紧急停止下可核对、不可建项目', async (t) => {
  const f = await setup(t)
  const { w, app } = f
  f.state.unmount = 'missing-reply'
  await f.run()
  const c = await Client.connect(app)
  await c.login()
  const url = scope(w) + '/versions'
  const [{ runId }] = f.releases.list(w).retained
  const preview = url + '/workspaces/' + runId + '/preview',
    close = url + '/workspaces/close'
  const before = app.queue.s.all('SELECT * FROM version_projects')
  await c.json(c.write(scope(w) + '/emergency/stop', command(0)))
  await denied(
    c.write(url + '/create', {
      commandId: uid(),
      expectedVersion: app.queue.s.office(w).version,
      name: '停机测试',
    }),
    409,
  )
  assert.deepEqual(app.queue.s.all('SELECT * FROM version_projects'), before)
  await denied(c.write(scope(w) + '/emergency/reset', command(1)), 409)
  const account = await c.json<{ key: string }>(
    c.write(scope(w) + '/accounts', { name: '编辑', role: 'editor', days: 1, commandId: uid() }),
  )
  const login = await new Client(app, c.origin).write('/api/session', { ticket: account.key })
  assert.equal(login.status, 200)
  const auth = {
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    'x-pine-csrf': (await login.json()).csrf,
  }
  await denied(c.write(preview, {}, 'POST', auth), 403)
  const body = approval(await c.json<WorkspacePreview>(c.write(preview, {})))
  await denied(c.write(close, body, 'POST', auth), 403)
  await denied(c.write(close, { ...body, settled: false }), 400)
  await denied(c.write(close, { ...body, reason: ' ' }), 400)
  const result = await c.json<WorkspaceReceipt>(c.write(close, body))
  assert.equal(result.reason, body.reason)
  assert.deepEqual(await c.json(c.write(close, body)), result)
  await c.json(c.write(scope(w) + '/emergency/reset', command(1)))
  const state = await c.json<VersionState>(c.get(url))
  assert.deepEqual(state.retained, [])
  assert.deepEqual(state.recovered, [result])
  await f.restart()
  assert.equal(emergencyState(f.app.queue).unknown, 0)
  const after = new WorkspaceRecovery(f.app.offices, f.app.offices.backend.versions!)
  assert.deepEqual(await after.close(w, body), result)
})

test('选择文件夹期间紧急停止，不导入或追加项目授权', async (t) => {
  const f = await setup(t)
  const {
    w,
    app: { offices: o, queue },
  } = f
  const path = join(f.dir, 'selected')
  await mkdir(path)
  await writeFile(join(path, 'file'), 'data')
  const roots = queue.s.all('SELECT * FROM version_projects')
  Object.assign(o, {
    picker: async () => {
      changeEmergency(queue, w, true, command(0))
      return path
    },
  })
  const input = {
    commandId: uid(),
    mode: 'register' as const,
    write: true,
    expectedVersion: queue.s.office(w).version,
  }
  await assert.rejects(o.pick(w, input), /紧急停止/)
  await assert.rejects(o.pick(w, input), /紧急停止/)
  assert.deepEqual(queue.s.all('SELECT * FROM version_projects'), roots)
  assert.equal(queue.s.one('SELECT 1 FROM commands WHERE command_id=?', input.commandId), undefined)
})

test(
  '真实挂载 · 丢失保存回执后核对私有分支、关闭租约和离线复查',
  {
    skip: process.env.PINE_LAYERFS_LIVE !== '1',
    timeout: 150000,
  },
  async (t) => {
    const f = await setup(t, true)
    const {
      w,
      app: { offices: o },
      behavior: b,
    } = f
    const data = o.store.data
    const call = layerCLI(join(data, 'layerfs')),
      store = new LayerStore(call)
    b.dropCommit = true
    await assert.rejects(f.run(), /工作区状态待核对/)
    const [{ runId, branch }] = f.releases.list(w).retained
    const recovery = new WorkspaceRecovery(o, store)
    await assert.rejects(recovery.preview(w, runId), /挂载/)
    const handle = 'host:' + branch
    assert.partialDeepStrictEqual(await call('workspace', 'doctor', handle, '--fail-on', 'not_checked'), {
      ok: true,
    })
    const state = (await call('workspace', 'status', handle, '--detail')) as { branch_head: string }
    assert.partialDeepStrictEqual(state, { activity: 'idle', partial: false, branch, changes: [] })
    const { project } = o.store.need<{ project: string }>(
      'SELECT project FROM workspace_leases WHERE run_id=?',
      runId,
    )
    const dir = join(f.dir, 'observed')
    await store.export({ project, branch, commit: state.branch_head }, dir)
    assert.equal(await readFile(join(dir, 'hello.txt'), 'utf8'), 'initial 1')
    await store.unmount(branch)
    const next = await f.restart()
    const after = new WorkspaceRecovery(next, store)
    const preview = await after.preview(w, runId)
    assert.equal(preview.observedHead, state.branch_head)
    await after.close(w, approval(preview))
    assert.equal(await store.head(project), preview.expected)
    assert.equal(b.saves, 1)
    assert.equal(b.publications, 0)
    await f.app.api.close()
    const deadline = Date.now() + 110000
    while (Date.now() < deadline) {
      const status = (await call('sandbox', 'get', 'host', '--detail')) as { daemons: { ended: boolean }[] }
      if (status.daemons.every((d) => d.ended)) break
      await sleep(1500)
    }
    const key = join(f.dir, 'key'),
      archive = join(f.dir, 'archive')
    const offline = async (...args: string[]) =>
      JSON.parse(
        (
          await promisify(execFile)(process.execPath, [
            '--import',
            'tsx',
            '--import',
            './tests/workspace/without-git.mjs',
            'scripts/offline-backup.ts',
            ...args,
          ])
        ).stdout,
      )
    await offline('keygen', key)
    const saved = await offline('create', data, archive, key)
    assert.ok(saved.projects >= 2 && saved.versions >= 1)
    assert.equal((await offline('verify', archive, key)).digest, saved.digest)
    const original = join(data, 'copies', w, runId)
    assert.ok((await inspect(data)).reviewed.has('copies/' + w + '/' + runId))
    await writeFile(join(original, 'late.txt'), '保留')
    await assert.rejects(offline('create', data, join(f.dir, 'new'), key), /未保存/)
    assert.equal(await readFile(join(original, 'late.txt'), 'utf8'), '保留')
    await unlink(join(original, 'late.txt'))
    await assert.rejects(offline('create', data, join(f.dir, 'changed'), key), /目录已变化/)
  },
)

test('终态运行仍在卸载时不发布，完成后正常确认', async (t) => {
  const f = await setup(t)
  const {
    w,
    app: { queue },
  } = f
  const { body } = await f.run()
  const s = queue.s
  // Freeze the final interval between completion of the run and the receipt.
  s.run("UPDATE workspace_leases SET state='saved' WHERE state='closed'")
  await assert.rejects(f.releases.publish(w, body), /全部正常卸载/)
  assert.equal(s.one('SELECT 1 FROM version_releases'), undefined)
  s.run("UPDATE workspace_leases SET state='closed' WHERE state='saved'")
  await f.releases.publish(w, body)
  assert.equal(f.behavior.publications, 1)
})

test('紧急停止阻断登记和恢复授权，仍允许撤销', async (t) => {
  const f = await setup(t)
  const {
    w,
    rootId,
    app: { offices: o, queue },
  } = f
  const s = queue.s
  const folder = join(f.dir, 'available')
  await mkdir(folder)
  await writeFile(join(folder, 'readme'), 'hello')
  Object.assign(o, { picker: async () => folder })
  const { id } = await o.pick(w, {
    mode: 'prepare',
    expectedVersion: s.office(w).version,
    write: true,
    commandId: uid(),
  })
  changeEmergency(queue, w, true, command(0))
  assert.throws(() => s.transaction(() => o.mount(w, id)), /紧急停止/)
  assert.throws(() => s.transaction(() => o.create('停机登记', [id])), /紧急停止/)
  assert.equal(s.one('SELECT 1 FROM workspace_roots WHERE id=?', id), undefined)
  const change = (action: 'restore' | 'detach') =>
    s.transaction(() => o.changeRoot(w, { rootId, action, expectedVersion: s.office(w).version }))
  change('detach')
  assert.throws(() => change('restore'), /紧急停止/)
  await f.restart()
  assert.throws(() => f.app.offices.root(w, rootId, true), /移除/)
  changeEmergency(f.app.queue, w, false, command(1))
})

test('远程所有者不能读取租约核对回执或提交恢复操作', async (t) => {
  const f = await setup(t)
  f.state.unmount = 'missing-reply'
  await f.run()
  const {
    w,
    app: { offices: o },
  } = f
  const recovery = new WorkspaceRecovery(o, o.backend.versions!)
  const [{ runId }] = f.releases.list(w).retained
  const body = approval(await recovery.preview(w, runId))
  await recovery.close(w, body)
  const origin = 'https://pine.invalid'
  await f.restart(undefined, origin)
  const { api, ticket } = f.app
  const login = await api.inject({
    url: '/api/session',
    method: 'POST',
    headers: { host: 'pine.invalid', origin },
    payload: { ticket },
  })
  const headers = {
    host: 'pine.invalid',
    origin,
    cookie: String(login.headers['set-cookie']).split(';')[0],
    'x-pine-csrf': login.json().csrf,
  }
  const url = scope(w) + '/versions'
  const view = await api.inject({ url, headers })
  assert.equal(view.statusCode, 200)
  assert.equal(view.json().recovered, undefined)
  for (const endpoint of [runId + '/preview', 'close']) {
    const result = await api.inject({
      method: 'POST',
      url: url + '/workspaces/' + endpoint,
      headers,
      payload: endpoint === 'close' ? body : {},
    })
    assert.equal(result.statusCode, 403)
  }
})

test('租约结案独立复核集成版本与最终候选', async (t) => {
  const f = await setup(t)
  const {
    w,
    app: { offices: o, queue },
  } = f
  f.behavior.disjoint = true
  const a = await f.run(),
    b = await f.run()
  f.behavior.dropUnmount = true
  await f.run(undefined, 'accept', 0, [a.body.revisionId, b.body.revisionId])
  const [record] = queue.integration.history(w)
  const recovery = new WorkspaceRecovery(o, o.backend.versions!)
  const preview = await recovery.preview(w, record.runId)
  assert.equal(preview.observedHead, record.candidate)
  assert.notEqual(preview.observedHead, record.commitId)
  const file = join(f.dir, record.commitId!, 'hello.txt')
  await writeFile(file, 'changed')
  await assert.rejects(recovery.close(w, approval(preview)), /原集成版本/)
  assert.equal(emergencyState(queue).unknown, 1)
  await writeFile(file, 'initial')
  await recovery.close(w, approval(preview))
  assert.equal(emergencyState(queue).unknown, 0)
})

test('较早排队的写任务在前一租约保留后不启动模型', async (t) => {
  const f = await setup(t)
  f.behavior.dropCommit = true
  const runs = await Promise.allSettled([f.run(), f.run()])
  assert.deepEqual(
    runs.map((r) => r.status),
    ['rejected', 'rejected'],
  )
  assert.equal(f.app.queue.s.all("SELECT 1 FROM runs WHERE kind='implementation'").length, 2)
  assert.equal(f.behavior.launches, 1)
  assert.equal(f.behavior.saves, 1)
  assert.equal(f.releases.list(f.w).retained.length, 1)
})
