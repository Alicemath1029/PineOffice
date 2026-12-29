import { test, type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { Maintenance } from '../../apps/server/store/maintenance.js'
import { restoreConfirmation } from '../../packages/shared/maintenance.js'
import { createApp } from '../../apps/server/http/app.js'
import { uid } from '../../apps/server/store/index.js'
import { VersionConflict } from '../../apps/server/workspace/backend.js'
import { layerCLI, layerId, LayerStore } from '../../apps/server/workspace/layer-cli.js'
import { evaluate, type Evaluator } from '../../apps/server/domain/evaluation.js'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { Releases } from '../../apps/server/domain/releases.js'

import { fixture, setup } from './fixture.js'

test('LayerFS · 固定版本返工、验收和发布，旧基线不可覆盖，重启后可读取', async (t) => {
  const { run, w, root, releases, rootId, restart, state, mounts, app } = await setup(t)
  const first = await run(undefined, 'return')
  await assert.rejects(
    releases.download(w, first.body.revisionId, async () => {}),
    /验收/,
  )
  const a = await run(first.id),
    b = await run()
  assert.equal(mounts.size, 0)
  await releases.download(w, a.body.revisionId, async (cwd) =>
    assert.equal(readFileSync(join(cwd, 'hello.txt'), 'utf8'), 'initial 1 2'),
  )
  await assert.rejects(releases.publish(w, { ...a.body, candidate: b.body.candidate }), /版本/)
  const published = await releases.publish(w, a.body)
  assert.deepEqual(await releases.publish(w, a.body), published)
  await assert.rejects(releases.publish(w, b.body), /已更新/)
  assert.equal(state.publications, 1)
  assert.equal(readFileSync(join(root, 'hello.txt'), 'utf8'), 'initial')
  const body = { name: '空白项目', commandId: uid(), expectedVersion: app.offices.store.office(w).version }
  const project = await app.offices.newProject(w, body)
  assert.deepEqual(await app.offices.newProject(w, body), project)
  const next = await restart()
  assert.equal((await next.inspect(w, rootId, true)).info.base, published.id)
  assert.ok((await next.inspect(w, project.id, true)).info.base)
})
test('LayerFS · 发布响应丢失后按内容核对，禁止再次提交', async (t) => {
  const { run, w, releases, state } = await setup(t)
  const { body } = await run()
  state.lost = true
  await assert.rejects(releases.publish(w, body), /lost/)
  assert.equal(releases.list(w).releases[0].state, 'unknown')
  await assert.rejects(releases.publish(w, body), /核对/)
  await releases.reconcile(w, body.revisionId)
  assert.equal(releases.list(w).releases[0].state, 'published')
  assert.equal(state.publications, 1)
})
test('LayerFS · 同一项目两个员工可并行写，导出验证必须匹配原始证据', async (t) => {
  const { run, w, releases, state, dir } = await setup(t)
  const [a, b] = await Promise.all([run(), run(undefined, 'accept', 1)])
  assert.equal(state.peak, 2)
  assert.notEqual(a.body.candidate, b.body.candidate)
  writeFileSync(join(dir, a.body.candidate, 'hello.txt'), 'modified')
  await assert.rejects(
    releases.download(w, a.body.revisionId, async () => {}),
    /不符/,
  )
  await assert.rejects(releases.publish(w, a.body), /不符/)
  assert.equal(state.publications, 0)
  await releases.publish(w, b.body)
})
test('LayerFS · 保存检查点响应丢失，保留工作区并禁止自动重试', async (t) => {
  const { w, run, releases, behavior, restart, mounts } = await setup(t)
  behavior.dropCommit = true
  await assert.rejects(run(), /任务未完成/)
  const [lease] = releases.list(w).retained
  assert.equal(lease.state, 'retained')
  const cwd = mounts.get('host:' + lease.branch)!.cwd
  const next = await restart()
  assert.equal(next.store.need<{ state: string }>('SELECT state FROM workspace_leases').state, 'retained')
  assert.equal(next.store.all('SELECT id FROM revisions').length, 0)
  assert.equal(behavior.saves, 1)
  assert.equal(behavior.publications, 0)
  assert.equal(readFileSync(join(cwd, 'hello.txt'), 'utf8'), 'initial 1')
})
test('LayerFS · 挂载后的检查点内容异常，禁止启动模型或自动卸载', async (t) => {
  const { run, state, w, releases, behavior, mounts, app } = await setup(t)
  const first = await run()
  state.corruptMount = true
  await assert.rejects(run(undefined, 'accept', 0, [first.body.revisionId]), /输入检查点内容不符/)
  await app.queue.close()
  assert.equal(behavior.launches, 1)
  const [lease] = releases.list(w).retained
  assert.equal(lease.state, 'retained')
  assert.equal(
    readFileSync(join(mounts.get('host:' + lease.branch)!.cwd, 'hello.txt'), 'utf8'),
    'unexpected',
  )
})
for (const mode of ['dirty', 'missing-reply', 'replaced'] as const) {
  test('LayerFS · 卸载未确认时保留记录，重启后禁止自动删除 · ' + mode, async (t) => {
    const { run, w, releases, state, restart, app, behavior } = await setup(t)
    state.unmount = mode
    let cwd = ''
    behavior.barrier = async (path) => {
      cwd = path
    }
    const { body } = await run()
    await app.queue.close()
    assert.equal(releases.list(w).retained.length, 1)
    const o = await restart()
    assert.equal(o.store.one<{ state: string }>('SELECT state FROM workspace_leases')?.state, 'retained')
    assert.ok(existsSync(cwd))
    assert.ok(body.candidate)
    assert.equal(app.offices.backend.kind, 'layerfs')
  })
}
test('LayerFS · HTTP 需要授权和防伪凭据，只导出已验收版本', async (t) => {
  const {
    app: { api, ticket },
    run,
    w,
  } = await setup(t)
  const host = '127.0.0.1:undefined'
  const url = '/api/workspaces/' + w + '/versions'
  const unauth = await api.inject({ url, headers: { host } })
  assert.equal(unauth.statusCode, 401, unauth.body)
  const auth = await api.inject({
    url: '/api/session',
    method: 'POST',
    headers: { host, origin: 'http://' + host },
    payload: { ticket },
  })
  assert.equal(auth.statusCode, 200, auth.body)
  const headers = { host, cookie: auth.headers['set-cookie']!.toString().split(';')[0] }
  const list = await api.inject({ url, headers })
  assert.deepEqual(list.json(), { releases: [], retained: [] })
  const { body } = await run()
  const download = await api.inject({ url: url + '/' + body.revisionId + '/download', headers })
  assert.equal(download.statusCode, 200, download.body.slice(0, 128))
  assert.equal(download.rawPayload.readUInt16BE(), 0x1f8b)
  const post = (csrf: string) =>
    api.inject({
      url: url + '/publish',
      method: 'POST',
      headers: { ...headers, origin: 'http://' + host, 'x-pine-csrf': csrf },
      payload: body,
    })
  assert.equal((await post('')).statusCode, 403)
  const done = await post(auth.json().csrf)
  assert.equal(done.statusCode, 200, done.body)
})
test('元数据恢复不可抹掉已发布的版本记录', async (t) => {
  const { run, w, releases, app } = await setup(t)
  const { body } = await run()
  const maintenance = new Maintenance(app.offices)
  await maintenance.run(w, { commandId: uid(), action: 'create', confirm: true })
  await releases.publish(w, body)
  const { token, backups } = await maintenance.state(w)
  await assert.rejects(
    maintenance.run(w, {
      commandId: uid(),
      action: 'restore',
      id: backups[0].id,
      confirm: true,
      token,
      phrase: restoreConfirmation,
    }),
    /版本记录/,
  )
  assert.equal((await maintenance.state(w)).pending, null)
})
test('服务中断留下的发布意图必须核对，重启不得重发', async (t) => {
  const { run, w, restart, state } = await setup(t)
  const { body } = await run()
  // A dedicated child owns only this temporary database. Kill it in the middle
  // of the acknowledgement transaction so SQLite must recover the intent.
  const next = await restart((data) => {
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `
      import {Store} from './apps/server/store/index.ts'
      const [,data,id,expected]=process.argv
      const s=new Store(data)
      s.run("INSERT INTO version_releases(revision_id,expected,requested_at,state) VALUES(?,?,?,'pending')",id,expected,Date.now())
      s.transaction(()=>{
        s.run("UPDATE version_releases SET state='published',published=? WHERE revision_id=?",expected,id)
        process.kill(process.pid,'SIGKILL')
      })
    `,
        data,
        body.revisionId,
        body.expectedMain,
      ],
      { encoding: 'utf8', timeout: 15000, cwd: new URL('../../', import.meta.url) },
    )
    assert.ifError(child.error)
    assert.equal(child.signal, 'SIGKILL', child.stderr)
  })
  assert.equal(
    next.store.need<{ state: string }>(
      'SELECT state FROM version_releases WHERE revision_id=?',
      body.revisionId,
    ).state,
    'unknown',
  )
  assert.equal(
    next.store.need<{ published: string | null }>(
      'SELECT published FROM version_releases WHERE revision_id=?',
      body.revisionId,
    ).published,
    null,
  )
  assert.equal(state.publications, 0)
  assert.ok(next.snapshot(w).tasks.some((task) => task.status === 'accepted'))
})
test('验收执行器不能篡改、遗漏或重复已确认的检查', async () => {
  const context = { cwd: '', output: '', isolation: defaultIsolation() }
  const runner: Evaluator<string[]> = {
    requirements: () => ['build', 'scene'],
    async run(_, names) {
      return names.map((name) => ({ name, status: 'passed', message: 'ok' }))
    },
  }
  for (const names of [['build'], ['build', 'build'], ['other', 'scene']])
    await assert.rejects(evaluate(runner, context, names), /验收/)
  await assert.rejects(evaluate(runner, context, ['build', 'scene'], ['build']), /验收清单/)
  assert.equal((await evaluate(runner, context, ['build', 'scene'])).length, 2)
  await assert.rejects(
    evaluate(
      {
        requirements: () => ['build'],
        run: async () => [{ name: 'build', status: 'passed', cause: 'timeout', message: 'invalid' }],
      },
      context,
      undefined,
    ),
    /验收/,
  )
  for (const cause of ['timeout', 'unavailable', 'environment'] as const) {
    const [result] = await evaluate(
      {
        requirements: () => ['build'],
        run: async () => [{ name: 'build', status: 'error', cause, message: 'failed' }],
      },
      context,
      undefined,
    )
    assert.equal(result.cause, cause)
    assert.equal(result.status, 'error')
  }
})
test('普通目录拒绝隐含 Git 仓库，可显式导入已提交快照，重启不需要 Git', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pine-import-'))),
    root = join(dir, 'src'),
    data = join(dir, 'office')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { createSample, checkout } = await import('../../apps/server/checkout/index.js')
  await createSample(root)
  writeFileSync(join(root, 'uncommitted.txt'), 'private')
  const { call: layerCall } = fixture(dir)
  const grants = [{ path: root, write: true }]
  await assert.rejects(createApp({ data, layerCall, grants }), /import-git/)
  const app = await createApp({
    data,
    layerCall,
    grants: [
      {
        ...grants[0],
        async source(origin, dest) {
          await checkout(origin, dest)
        },
      },
    ],
  })
  try {
    const o = app.offices
    const { initialId } = o.store.need<{ initialId: string }>(
      'SELECT initial_id FROM version_projects WHERE origin=?',
      root,
    )
    assert.ok(existsSync(join(dir, initialId, 'style.css')))
    for (const name of ['.git', 'uncommitted.txt']) assert.ok(!existsSync(join(dir, initialId, name)))
  } finally {
    await app.api.close()
  }
  await assert.rejects(createApp({ data, storage: 'git' }), /不匹配/)
  const next = await createApp({ data, layerCall, grants })
  await next.api.close()
})
test('LayerFS · 不接受截断版本或不兼容的 CLI', async () => {
  const versions = new LayerStore(async () => ({ version: '1.0.0', commit: 'f'.repeat(64) }))
  await assert.rejects(versions.init(false), /2.0.1/)
  await assert.rejects(versions.head('pine/p' + '1'.repeat(32)))
})
test(
  'LayerFS · 真实挂载、提交、卸载、导出和发布',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const { run, w, releases, app, restart, rootId } = await setup(t, true)
    const { body } = await run()
    await releases.download(w, body.revisionId, async (cwd) =>
      assert.equal(readFileSync(join(cwd, 'hello.txt'), 'utf8'), 'initial 1'),
    )
    const published = await releases.publish(w, body)
    await app.queue.close()
    assert.equal(
      app.offices.store.need<{ state: string }>('SELECT state FROM workspace_leases').state,
      'closed',
    )
    const next = await restart()
    assert.equal((await next.inspect(w, rootId, true)).info.base, published.id)
  },
)

for (const live of [false, true]) {
  const mode = live ? '真实挂载' : '契约'
  const options = { skip: live && process.env.PINE_LAYERFS_LIVE !== '1' }
  test(
    'LayerFS · ' + mode + ' · 跨工单 · 历史检查点仍可派单，禁止旧基线覆盖已发布版本',
    options,
    async (t) => {
      const { run, w, releases, app, behavior } = await setup(t, live)
      const a = await run(),
        b = await run()
      await releases.publish(w, b.body)
      const c = await run(undefined, 'accept', 0, [a.body.revisionId])
      await releases.download(w, c.body.revisionId, async (cwd) =>
        assert.equal(readFileSync(join(cwd, 'hello.txt'), 'utf8'), 'initial 1 3'),
      )
      await assert.rejects(releases.publish(w, c.body), /已更新/)
      await assert.rejects(run(undefined, 'accept', 0, [uid()]), /未授权/)
      assert.equal(behavior.launches, 3)
      const snap = app.offices.snapshot(w)
      assert.deepEqual(snap.runs.find((r) => r.taskId === c.id && r.mode === 'write')?.inputRevisionIds, [
        a.body.revisionId,
      ])
    },
  )
  test(
    'LayerFS · ' + mode + ' · 集成 · 合并互不重叠的改动，生成新检查点和独立验证记录',
    options,
    async (t) => {
      const { run, w, releases, app, behavior } = await setup(t, live)
      behavior.disjoint = true
      const a = await run(),
        b = await run()
      const c = await run(undefined, 'accept', 0, [a.body.revisionId, b.body.revisionId])
      await releases.download(w, c.body.revisionId, async (cwd) => {
        for (const i of [1, 2, 3])
          assert.equal(readFileSync(join(cwd, 'file' + i + '.txt'), 'utf8'), 'content')
      })
      const snap = app.offices.snapshot(w)
      assert.ok(
        snap.checks.some((check) => check.revisionId === c.body.revisionId && check.status === 'passed'),
      )
      assert.equal(snap.runs.filter((r) => r.taskId === c.id && r.kind === 'verification').length, 1)
    },
  )
  test('LayerFS · ' + mode + ' · 集成 · 同一文件不同改动会在模型运行前停止', options, async (t) => {
    const { run, behavior } = await setup(t, live)
    const a = await run(),
      b = await run()
    await assert.rejects(run(undefined, 'accept', 0, [a.body.revisionId, b.body.revisionId]), /集成冲突/)
    assert.equal(behavior.launches, 2)
    assert.equal(behavior.publications, 0)
  })
  test('LayerFS · ' + mode + ' · 两名员工同时持有独立工作区，过期候选不可覆盖', options, async (t) => {
    const { run, releases, w, behavior, root, app } = await setup(t, live)
    const paths = new Set<string>()
    let release!: () => void
    const both = new Promise<void>((resolve) => {
      release = resolve
    })
    const timer = setTimeout(release, live ? 60000 : 3000)
    t.after(() => clearTimeout(timer))
    behavior.barrier = async (cwd) => {
      paths.add(cwd)
      if (paths.size === 2) release()
      await both
      assert.equal(paths.size, 2, '工作区未同时就绪')
    }
    const [a, b] = await Promise.all([run(), run(undefined, 'accept', 1)])
    assert.equal(a.body.expectedMain, b.body.expectedMain)
    assert.notEqual(a.body.candidate, b.body.candidate)
    const files: string[] = []
    for (const { body } of [a, b])
      await releases.download(w, body.revisionId, async (cwd) => {
        files.push(readFileSync(join(cwd, 'hello.txt'), 'utf8'))
      })
    assert.deepEqual(files.sort(), ['initial 1', 'initial 2'])
    await releases.publish(w, a.body)
    await assert.rejects(releases.publish(w, b.body), /已更新/)
    assert.equal(behavior.publications, 1)
    assert.equal(readFileSync(join(root, 'hello.txt'), 'utf8'), 'initial')
    await app.queue.close()
    assert.equal(
      app.offices.store.all("SELECT run_id FROM workspace_leases WHERE state='closed'").length,
      2,
    )
  })
  test('LayerFS · ' + mode + ' · 发布成功后丢失响应，重启核对且不重发', options, async (t) => {
    const f = await setup(t, live)
    const { run, releases, w, behavior, rootId } = f
    const { body } = await run()
    behavior.dropReply = true
    await assert.rejects(releases.publish(w, body), /lost reply after publish/)
    assert.equal(releases.list(w).releases[0].state, 'unknown')
    const next = await f.restart()
    const recovered = new Releases(next, f.app.queue.vault, next.backend.versions!)
    await assert.rejects(recovered.publish(w, body), /核对/)
    const head = (await next.inspect(w, rootId, true)).info.base
    assert.notEqual(head, body.expectedMain)
    assert.equal((await recovered.reconcile(w, body.revisionId)).id, head)
    assert.equal(recovered.list(w).releases[0].state, 'published')
    assert.equal((await recovered.publish(w, body)).id, head)
    assert.equal(behavior.publications, 1)
  })
}

async function realStore(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pine-store-')))
  // No workspaces are mounted by this test.
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home'),
    source = join(dir, 'input')
  mkdirSync(home, { mode: 0o700 })
  mkdirSync(source)
  writeFileSync(join(source, 'base.txt'), 'immutable')
  const store = new LayerStore(layerCLI(home))
  await store.init(false)
  const project = 'pine/p' + uid().replaceAll('-', '')
  const commit = await store.import(project, source)
  const ref = { project, branch: 'main', commit }
  const branches = ['first', 'second']
  const forks = await Promise.allSettled(branches.map((branch) => store.fork(ref, branch)))
  for (const result of forks) if (result.status === 'rejected') throw result.reason

  async function edit(branch: string) {
    const result = await layerCLI(home)(
      'file',
      'edit',
      project,
      branch,
      '/base.txt',
      '--old-string',
      'immutable',
      '--new-string',
      branch,
      '--expected',
      commit,
    )
    return { project, branch, commit: layerId.parse((result as { commit: unknown }).commit) }
  }
  return { dir, home, source, project, branches, store, ref, commit, edit }
}
test(
  'LayerFS · 真实存储 · 并发派生、重新打开存储和固定版本导出',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const { home, source, project, commit, branches, dir, ref } = await realStore(t)
    writeFileSync(join(source, 'base.txt'), 'external change')
    const reopened = new LayerStore(layerCLI(home))
    await reopened.init(true)
    assert.equal(await reopened.head(project), commit)
    for (const branch of branches) {
      const output = join(dir, branch)
      await reopened.export({ ...ref, branch }, output)
      assert.equal(readFileSync(join(output, 'base.txt'), 'utf8'), 'immutable')
    }
  },
)

test(
  'LayerFS · 真实存储 · 并发编辑同一文件，抢占发布只允许一个成功',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const { dir, project, store, branches, edit, commit, ref } = await realStore(t)
    const edited = await Promise.allSettled(branches.map(edit))
    const candidates = edited.map((r) => {
      if (r.status === 'rejected') throw r.reason
      return r.value
    })
    assert.notEqual(candidates[0].commit, candidates[1].commit)
    for (const candidate of [ref, ...candidates]) {
      const path = join(dir, candidate.branch)
      await store.export(candidate, path)
      assert.equal(
        readFileSync(join(path, 'base.txt'), 'utf8'),
        candidate === ref ? 'immutable' : candidate.branch,
      )
    }
    assert.equal(await store.head(project), commit)
    const outcomes = await Promise.allSettled(candidates.map((c) => store.publish(c, commit)))
    const failures = outcomes.filter((r) => r.status === 'rejected')
    assert.equal(failures.length, 1)
    assert.ok(failures[0].reason instanceof VersionConflict, String(failures[0].reason))
    const i = outcomes.findIndex((r) => r.status === 'fulfilled')
    const winner = outcomes[i]
    assert.ok(winner.status === 'fulfilled')
    assert.equal(await store.head(project), winner.value)
    await store.export({ ...ref, commit: winner.value }, join(dir, 'published'))
    assert.equal(readFileSync(join(dir, 'published', 'base.txt'), 'utf8'), branches[i])
  },
)
test(
  'LayerFS · 真实存储 · 发布后调用进程中断，重开核对、同一候选幂等且拒绝其他旧候选',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1' },
  async (t) => {
    const { home, dir, project, edit, commit, ref } = await realStore(t)
    const candidate = await edit('first')
    const other = await edit('second')
    // The caller dies after LayerFS advances main, before returning the result.
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `
    import {LayerStore,layerCLI} from './apps/server/workspace/layer-cli.ts'
    const [,home,ref,base]=process.argv
    await new LayerStore(layerCLI(home)).publish(JSON.parse(ref),base)
    process.kill(process.pid,'SIGKILL')
  `,
        home,
        JSON.stringify(candidate),
        commit,
      ],
      { encoding: 'utf8', timeout: 30000, cwd: new URL('../../', import.meta.url) },
    )
    assert.ifError(child.error)
    assert.equal(child.signal, 'SIGKILL', child.stderr)
    const reopened = new LayerStore(layerCLI(home))
    await reopened.init(true)
    const head = await reopened.head(project)
    assert.notEqual(head, commit)
    await reopened.export({ ...ref, commit: head }, join(dir, 'recovered'))
    assert.equal(readFileSync(join(dir, 'recovered', 'base.txt'), 'utf8'), 'first')
    // Probe the native store's semantics only. PineOffice reconciles and never retries automatically.
    assert.equal(await reopened.publish(candidate, commit), head)
    await assert.rejects(reopened.publish(other, commit), VersionConflict)
    assert.equal(await reopened.head(project), head)
  },
)
