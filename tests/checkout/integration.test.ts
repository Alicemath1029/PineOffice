import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { git } from '../../apps/server/checkout/git-cli.js'
import { publishPull } from '../../apps/server/checkout/integration.js'
import { applyRestore, Maintenance } from '../../apps/server/store/maintenance.js'
import { restoreConfirmation } from '../../packages/shared/maintenance.js'
import { denied, id, scope, setup } from '../http/client.js'
import type {
  GitApproval,
  GitEntry,
  GitIntent,
  GitPlan,
  GitState,
} from '../../packages/shared/integration.js'

async function workspace(t: TestContext) {
  const { client: c, config, boot } = await setup(t, [false])
  await c.login()
  const lobby = await c.lobby()
  const w = lobby.workspaces[0].id
  const rootId = (await c.snapshot(w)).roots[0].id
  const path = scope(w) + '/git/' + rootId
  const root = join(config.data, 'storefront')
  const run = async (...args: string[]) => (await git(root, args)).toString().trim()
  const plan = (input: GitIntent) => c.json<GitPlan>(c.write(path + '/plan', input))
  const apply = (body: GitApproval) => c.json<GitEntry>(c.write(path + '/apply', body))
  const state = () => c.json<GitState>(c.get(path))
  return { c, boot, lobby, w, path, root, run, plan, apply, state, rootId }
}
const approve = ({ ticket, branch }: GitPlan): GitApproval => ({
  ticket,
  branch,
  confirm: true,
  commandId: id(),
  resolutions: [],
})
const branch = { kind: 'branch', branch: 'test/spring', source: 'main' } as const

test('Git 分支已创建但完成事务中断，重启拒绝旧快照并保留未确认回执', async (t) => {
  const { c, boot, w, path, run, plan } = await workspace(t)
  const store = c.app.offices.store
  const maintenance = new Maintenance(c.app.offices)
  const proof = await plan(branch)
  const body = approve(proof)
  await maintenance.run(w, { action: 'create', commandId: id(), confirm: true })
  const { token, backups } = await maintenance.state(w)
  await maintenance.run(w, {
    action: 'restore',
    commandId: id(),
    id: backups[0].id,
    token,
    phrase: restoreConfirmation,
    confirm: true,
  })
  // Roll back only the acknowledgement transaction, after Git wrote the
  // ref. The intent committed earlier without advancing the event cursor.
  const cursor = (await c.snapshot(w)).cursor
  store.db.exec(`CREATE TEMP TRIGGER lose_git_ack BEFORE INSERT ON events
    WHEN NEW.type='git.completed' BEGIN SELECT RAISE(ABORT,'lost response'); END`)
  await denied(c.write(path + '/apply', body), 409)
  assert.equal(await run('rev-parse', branch.branch), proof.from)
  assert.equal((await c.snapshot(w)).cursor, cursor)
  await c.app.api.close()
  await applyRestore(store.data)
  const next = await boot()
  await next.login()
  const view = await new Maintenance(next.app.offices).state(w)
  assert.equal(view.pending, null)
  assert.match(view.last, /未恢复.*Git/)
  const replay = await next.json<GitEntry>(next.write(path + '/apply', body))
  assert.equal(replay.id, body.commandId)
  assert.equal(replay.state, 'unconfirmed')
  assert.equal(await run('rev-parse', branch.branch), proof.from)
})

test('分支预检不写入、要求二次确认，拒绝跨办公室、只读、脏工作树与重复操作', async (t) => {
  const { c, lobby, w, path, root, run, plan, apply, state, rootId } = await workspace(t)
  const repo = lobby.available[0]
  const other = await c.create('测试只读', [repo.id])
  await denied(c.get(scope(other) + '/git/' + rootId), 404)
  await denied(c.write(scope(other) + '/git/' + repo.id + '/plan', branch), 403)
  await denied(c.request(path), 401)
  await denied(c.write(path + '/plan', branch, 'POST', { 'x-pine-csrf': 'invalid' }), 403)
  for (const name of [
    '--force',
    'bad.lock',
    'bad//name',
    'refs/foo',
    'a;touch bad',
    'foo\nupdate refs/heads/main',
    'a/../b',
  ]) {
    await denied(c.write(path + '/plan', { ...branch, branch: name }), 400)
  }
  await run('config', 'remote.origin.url', 'https://abc:password@github.com/fake/store.git')
  assert.equal((await state()).remote, null)
  await run('config', 'remote.origin.url', 'git@github.com:fake-org/store.git')
  assert.equal((await state()).remote, 'fake-org/store')
  await run('config', 'remote.origin.pushurl', 'ssh://example.test')
  assert.equal((await state()).remote, null)
  const base = await run('rev-parse', 'HEAD')
  const index = join(root, '.git/index'),
    bytes = await readFile(index)
  const proof = await plan(branch)
  assert.equal(proof.from, base)
  assert.deepEqual(
    (await state()).branches.map((x) => x.name),
    ['main'],
  )
  const body = approve(proof)
  await denied(c.write(path + '/apply', { ...body, confirm: false }), 400)
  await denied(c.write(scope(other) + '/git/' + repo.id + '/apply', body), 403)
  await denied(c.write(path + '/apply', { ...body, branch: 'other' }), 409)
  const copy = approve(await plan(branch))
  await writeFile(join(root, 'new.txt'), 'dirty')
  assert.equal((await state()).dirty, true)
  await denied(c.write(path + '/apply', copy), 409)
  await denied(c.write(path + '/plan', branch), 409)
  await unlink(join(root, 'new.txt'))
  await c.app.offices.withRoots(w, [rootId], async () => {
    await denied(c.write(path + '/plan', branch), 409)
  })
  const chosen = approve(await plan(branch))
  const results = await Promise.all([
    c.write(path + '/apply', chosen),
    c.write(path + '/apply', { ...chosen, commandId: id() }),
  ])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const done = await c.json<GitEntry>(Promise.resolve(results[0].ok ? results[0] : results[1]))
  const replay = { ...chosen, commandId: done.id }
  assert.equal(done.state, 'completed')
  assert.deepEqual(await apply(replay), done)
  await denied(c.write(path + '/apply', { ...replay, commandId: id() }), 409)
  await denied(c.write(path + '/apply', { ...replay, branch: 'changed' }), 409)
  assert.equal(await run('rev-parse', branch.branch), base)
  await denied(c.write(path + '/plan', { kind: 'delete', branch: 'main' }), 409)
  await apply(approve(await plan({ kind: 'delete', branch: branch.branch })))
  const status = await state()
  assert.equal(status.entries.length, 2)
  assert.deepEqual(
    status.branches.map((x) => x.name),
    ['main'],
  )
  assert.deepEqual(await readFile(index), bytes)
  assert.equal(await run('rev-parse', 'HEAD'), base)
})

test(
  '从已验收版本重建提交，核对证据，禁用原仓库钩子与过滤器，并可合并到空闲分支',
  { timeout: 90000 },
  async (t) => {
    const { c, w, path, root, run, plan, apply, state } = await workspace(t)
    const sample = await c.sample(w)
    await c.json(c.write(sample.path, sample.body), 202)
    const ready = await c.until(w, (s) => s.tasks[0].status === 'in_review')
    const task = ready.tasks[0]
    const revisionId = task.currentRevisionId!
    const intent = {
      kind: 'commit',
      taskId: task.id,
      revisionId,
      title: '商品页标题换行',
      branch: 'pine/phone-layout',
    } as const
    await denied(c.write(path + '/plan', intent), 409)
    await c.json(
      c.write(scope(w) + '/tasks/' + task.id + '/decision', {
        decision: 'accept',
        revisionId,
        commandId: id(),
        expectedVersion: task.version,
      }),
    )
    await denied(
      c.write(path + '/plan', { ...intent, revisionId: ready.revisions.find((v) => !v.sourceRunId)!.id }),
      409,
    )
    const marker = join(root, 'HOOK_TRIGGERED')
    const hooks = join(root, '.git/hooks')
    await mkdir(join(root, '.git/info'), { recursive: true })
    await mkdir(hooks, { recursive: true })
    await writeFile(join(hooks, 'reference-transaction'), '#!/bin/sh\ntouch "' + marker + '"\nexit 1\n', {
      mode: 0o700,
    })
    await writeFile(join(root, '.git/info/attributes'), '*.css filter=invalid\n')
    await run('config', 'filter.invalid.clean', 'touch "' + marker + '"')
    await run('config', 'filter.invalid.required', 'true')
    const original = await readFile(join(root, 'style.css'))
    const index = await readFile(join(root, '.git/index'))
    const delivery = await plan(intent)
    assert.deepEqual(delivery.changed, ['style.css'])
    const committed = await apply(approve(delivery))
    assert.equal(committed.objectId, await run('rev-parse', intent.branch))
    assert.equal(await run('rev-parse', intent.branch + '^'), sample.body.expectedBase)
    assert.equal((await state()).branches.find((b) => b.name === intent.branch)?.delivery, true)
    assert.notEqual(await run('show', intent.branch + ':style.css'), original.toString().trim())
    const merge = {
      kind: 'merge',
      source: intent.branch,
      target: 'main',
      branch: 'main',
      title: '合并手机版',
    } as const
    await denied(c.write(path + '/plan', merge), 409)
    await denied(c.write(path + '/plan', { kind: 'delete', branch: intent.branch }), 409)
    await apply(approve(await plan(branch)))
    const result = await apply(
      approve(await plan({ ...merge, target: branch.branch, branch: branch.branch })),
    )
    assert.equal(
      await run('show', '--format=%P', '--no-patch', result.objectId!),
      sample.body.expectedBase + ' ' + committed.objectId,
    )
    assert.equal(await run('rev-parse', 'HEAD'), sample.body.expectedBase)
    assert.deepEqual(await readFile(join(root, '.git/index')), index)
    assert.deepEqual(await readFile(join(root, 'style.css')), original)
    await assert.rejects(readFile(marker), { code: 'ENOENT' })
    const stale = approve(await plan({ ...intent, branch: 'other' }))
    const photo = ready.artifacts.find(
      (a) => a.kind === 'screenshot.mobile' && a.revisionId === revisionId,
    )!
    const db = c.app.offices.store
    const file = db.need<{ relativePath: string }>(
      'SELECT relative_path FROM artifacts WHERE id=?',
      photo.id,
    )
    await writeFile(join(db.data, file.relativePath), 'tampered')
    await denied(c.write(path + '/apply', stale), 409)
    assert.ok(!(await state()).branches.some((x) => x.name === 'other'))
  },
)

test('真实三路冲突逐文件处理，支持删除、自编、二进制，目标漂移时拒绝写分支', async (t) => {
  const { c, path, root, run, plan, apply, state } = await workspace(t)
  const base = await run('rev-parse', 'HEAD'),
    index = await readFile(join(root, '.git/index'))
  const writeBranch = async (name: string) => {
    const env = {
      GIT_INDEX_FILE: join(root, '.git', name + '.index'),
      GIT_AUTHOR_NAME: 'Pine',
      GIT_AUTHOR_EMAIL: 'pine@example.test',
      GIT_COMMITTER_NAME: 'Pine',
      GIT_COMMITTER_EMAIL: 'pine@example.test',
    }
    const isolated = async (...args: string[]) => (await git(root, args, env)).toString().trim()
    await isolated('read-tree', base)
    const file = join(root, '.git', 'fixture')
    for (const line of ['a.txt', 'b.txt', 'c.txt', 'binary.png', 'README.md', 'private.txt']) {
      if (name === 'left' && line === 'README.md') {
        await isolated('update-index', '--force-remove', '--', line)
        continue
      }
      await writeFile(
        file,
        (line === 'binary.png' ? '\0' : line === 'private.txt' ? 'password=' : '') + name + '\n',
      )
      const blob = await isolated('hash-object', '-w', '--no-filters', file)
      await isolated('update-index', '--add', '--cacheinfo', '100644', blob, line)
    }
    const tree = await isolated('write-tree')
    const hash = await isolated('commit-tree', tree, '-p', base, '-m', name)
    await isolated('update-ref', 'refs/heads/' + name, hash)
    return hash
  }
  const left = await writeBranch('left'),
    right = await writeBranch('right')
  const merge = {
    kind: 'merge',
    source: 'right',
    target: 'left',
    branch: 'integrated',
    title: '合并测试',
  } as const
  const preview = await plan(merge)
  assert.equal(preview.conflicts.length, 6)
  assert.equal(preview.conflicts.find((x) => x.path === 'binary.png')?.editable, false)
  assert.equal(preview.conflicts.find((x) => x.path === 'private.txt')?.ours.text, null)
  assert.equal(preview.conflicts.find((x) => x.path === 'README.md')?.ours.deleted, true)
  assert.equal(preview.conflicts.find((x) => x.path === 'a.txt')?.ours.text, 'left\n')
  assert.equal(preview.conflicts.find((x) => x.path === 'c.txt')?.theirs.text, 'right\n')
  const input = approve(preview)
  input.resolutions = preview.conflicts.map(({ path }, index) =>
    path === 'c.txt'
      ? { index, use: 'text', text: '两者结合\n' }
      : { index, use: path === 'b.txt' ? 'theirs' : 'ours' },
  )
  await run('update-ref', 'refs/heads/left', base)
  await denied(c.write(path + '/apply', input), 409)
  await run('update-ref', 'refs/heads/left', left)
  await denied(c.write(path + '/apply', approve(await plan(merge))), 409)
  assert.ok(!(await state()).branches.some((x) => x.name === 'integrated'))
  const result = await apply({ ...approve(await plan(merge)), resolutions: input.resolutions })
  assert.equal(await run('show', '--format=%P', '--no-patch', result.objectId!), left + ' ' + right)
  assert.equal(await run('show', 'integrated:a.txt'), 'left')
  assert.equal(await run('show', 'integrated:b.txt'), 'right')
  assert.equal(await run('show', 'integrated:c.txt'), '两者结合')
  assert.equal(await run('show', 'integrated:binary.png'), '\0left')
  assert.equal(await run('ls-tree', 'integrated', '--', 'README.md'), '')
  assert.equal(await run('rev-parse', 'HEAD'), base)
  assert.equal(await run('rev-parse', 'left'), left)
  assert.deepEqual(await readFile(join(root, '.git/index')), index)
})

test('GitHub 模拟传输仅首次推送，禁止覆盖远端和意外外链，不请求网络', async () => {
  const input = { kind: 'pull', source: 'pine/store', target: 'main', title: '修复', body: '' } as const
  const preview = {
    from: 'a'.repeat(40),
    onto: 'b'.repeat(40),
    remote: 'fake/shop',
    branch: input.source,
    conflicts: [],
    changed: ['a.txt'],
  }
  const expected = 'https://github.com/fake/shop/pull/24'
  let pushes = 0,
    creations = 0,
    existing = '',
    link = ''
  const transport = {
    refs: async () =>
      preview.onto +
      '\trefs/heads/main\n' +
      (existing ? existing + '\trefs/heads/' + input.source + '\n' : ''),
    push: async () => {
      pushes++
      existing = preview.from
    },
    find: async () => link,
    create: async () => {
      creations++
      return (link = expected)
    },
  }
  await assert.rejects(publishPull(input, { ...preview, onto: 'c'.repeat(40) }, transport), /目标分支/)
  existing = 'c'.repeat(40)
  await assert.rejects(publishPull(input, preview, transport), /未覆盖/)
  existing = ''
  assert.equal(await publishPull(input, preview, transport), expected)
  assert.equal(await publishPull(input, preview, transport), expected)
  assert.equal(pushes, 1)
  assert.equal(creations, 1)
  link = 'https://example.test/pull/13'
  await assert.rejects(publishPull(input, preview, transport), /核对/)
})
