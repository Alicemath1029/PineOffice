import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { LayerStore } from '../../apps/server/workspace/layer-cli.js'
import { changeEmergency } from '../../apps/server/domain/emergency.js'
import { uid } from '../../apps/server/store/index.js'
import { dispatch, type ImportReview } from '../../packages/shared/index.js'
import type { ExportPreview, ExportReceipt, VersionState } from '../../packages/shared/versions.js'
import { reviewedExports } from '../../scripts/offline-check.js'
import { Client, denied, scope } from '../http/client.js'
import { setup } from './fixture.js'

const live = process.env.PINE_LAYERFS_LIVE === '1'
const confirmed = () => ({ commandId: uid(), confirmed: true as const, reason: '已核实进程停止和文件保存' })
const approve = (data: ExportPreview) => ({ ...data, ...confirmed(), settled: true as const })
type Fixture = Awaited<ReturnType<typeof setup>>
async function login(f: Fixture) {
  const c = await Client.connect(f.app)
  await c.login()
  return c
}

test('重新授权先核对归属与路径，错选不导入，历史未登记版本须确认且绑定两份内容', async (t) => {
  const f = await setup(t, live)
  const {
    w,
    rootId,
    app: { offices: o },
  } = f
  const s = o.store
  const c = await login(f)
  let path = join(f.dir, 'other')
  await mkdir(path)
  await writeFile(join(path, 'item'), 'before')
  Object.assign(o, { picker: async () => path })
  const endpoint = scope(w) + '/roots/pick'
  const input = () => ({
    mode: 'register',
    expectedVersion: s.office(w).version,
    commandId: uid(),
    write: true,
  })
  const send = (body: object) => c.write(endpoint, { ...input(), ...body })
  const before = s.all('SELECT * FROM version_projects')
  const intents = () => s.all("SELECT * FROM commands WHERE name='import.intent'")
  const earlier = intents()
  await denied(send({ rootId }), 409)
  await denied(send({ rootId, mode: 'prepare' }), 409)
  await denied(c.write(scope(o.lobby().workspaces[0].id) + '/roots/pick', { ...input(), rootId }), 409)
  assert.deepEqual(intents(), earlier)
  assert.deepEqual(s.all('SELECT * FROM version_projects'), before)
  assert.deepEqual(o.lobby().available, [])
  await writeFile(join(path, 'item'), 'after')
  const { id } = await c.json<{ id: string }>(send({}))
  const { info } = await o.inspect(w, id, true)
  const dir = join(f.dir, 'export')
  await o.backend.versions!.export(
    { project: info.identity.slice(8), branch: 'main', commit: info.base },
    dir,
  )
  assert.equal(await readFile(join(dir, 'item'), 'utf8'), 'after')
  const identify = o.backend.identify.bind(o.backend)
  Object.assign(o.backend, {
    identify: () => {
      throw Error('重新授权不能导入')
    },
  })
  await c.json(send({ rootId: id }))
  path = join(f.dir, 'legacy')
  await mkdir(path)
  const file = join(path, 'a')
  await writeFile(file, 'saved')
  await identify(path)
  await writeFile(file, 'current')
  const observe = () => c.json<{ id: string; review: ImportReview }>(send({}))
  const candidate = await observe()
  assert.equal(candidate.id, '')
  assert.notEqual(candidate.review.stored, candidate.review.current)
  assert.equal(s.one('SELECT 1 FROM workspace_roots WHERE root_path=?', path), undefined)
  await writeFile(file, 'changed')
  await denied(send({ review: { ...candidate.review, confirmed: true } }), 409)
  const { review } = await observe()
  assert.equal(review.stored, candidate.review.stored)
  const confirmed = await c.json<{ id: string }>(send({ review: { ...review, confirmed: true } }))
  assert.equal((await o.inspect(w, confirmed.id, false)).info.base, review.initialId)
  assert.equal(await readFile(file, 'utf8'), 'changed')
})

test('自建项目仅本机所有者显式恢复写入，验证版本、停机、占用、移除和重试', async (t) => {
  const f = await setup(t, live)
  const { w, rootId } = f
  let c = await login(f)
  const prefix = scope(w)
  const initial = f.app.queue.s.office(w).version
  const { id } = await c.json<{ id: string }>(
    c.write(prefix + '/versions/create', { commandId: uid(), name: '自建项目', expectedVersion: initial }),
  )
  const manage = (action: string, expectedVersion: number) =>
    c.json(
      c.write(prefix + '/roots/manage', {
        commandId: uid(),
        action,
        rootId: id,
        expectedVersion: initial + expectedVersion,
      }),
    )
  const url = prefix + '/versions/workspaces/grant-write'
  const grant = (expectedVersion: number) => ({
    commandId: uid(),
    rootId: id,
    expectedVersion: initial + expectedVersion,
    confirmed: true,
  })
  await manage('read', 1)
  await denied(c.write(url, grant(1)), 409)
  await denied(c.write(url, { ...grant(2), confirmed: false }), 400)
  await denied(c.write(url, { ...grant(2), rootId }), 409)
  await manage('detach', 2)
  await denied(c.write(url, grant(3)), 403)
  await manage('restore', 3)
  const o = await f.restart()
  c = await login(f)
  const root = (await c.snapshot(w)).roots.find((r) => r.id === id)
  assert.ok(root?.managed)
  assert.equal(root.accessMode, 'read')
  await o.withRoots(w, [id], async () => denied(c.write(url, grant(4)), 409))
  const body = grant(4)
  await c.json(c.write(url, body))
  o.root(w, id, true)
  await manage('read', 5)
  await c.json(c.write(url, body))
  assert.throws(() => o.root(w, id, true))
  changeEmergency(f.app.queue, w, true, { ...confirmed(), expectedVersion: 0 })
  await denied(c.write(url, grant(6)), 409)
})

async function read(f: Fixture, lose: boolean) {
  const {
    w,
    rootId,
    app: { offices: o, queue },
  } = f
  const s = o.store
  let ready!: () => void, done!: () => void
  const started = new Promise<void>((resolve) => {
      ready = resolve
    }),
    complete = new Promise<void>((resolve) => {
      done = resolve
    })
  const employeeId = o.team(w)[0].id
  if (lose)
    f.behavior.barrier = async () => {
      ready()
      await complete
      throw Error('lost reply')
    }
  const input = dispatch.parse({
    mode: 'read',
    commandId: uid(),
    employeeId,
    expectedVersion: 0,
    rootId,
    expectedBase: (await o.inspect(w, rootId, false)).info.base,
    confirmModel: true,
  })
  const { id } = s.transaction(() =>
    queue.dispatch(w, o.newTask(w, { employeeId, title: '只读分析' }).id, input),
  )
  queue.kick()
  if (lose) {
    await started
    await assert.rejects(queue.exports.preview(w, id))
    queue.interrupt(w, id, { commandId: uid() })
    done()
  }
  const end = Date.now() + 25000
  while (
    (queue.inFlightCount || (!s.job(w, id).endedAt && s.job(w, id).status !== 'unknown')) &&
    Date.now() < end
  )
    await sleep(10)
  if (lose) {
    assert.equal(s.job(w, id).status, 'unknown')
    await assert.rejects(queue.exports.preview(w, id))
    await queue.resolve(w, id, { action: 'release', commandId: uid(), confirmed: true })
    assert.equal(s.job(w, id).status, 'interrupted')
  } else assert.equal(s.job(w, id).status, 'completed')
  return id
}
const offline = (...args: string[]) => offlineWith(process.env.PINE_LAYERFS_BIN, args)
async function offlineWith(binary: string | undefined, args: string[]) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      './tests/workspace/without-git.mjs',
      'scripts/offline-backup.ts',
      ...args,
    ],
    { timeout: 60000, env: { ...process.env, PINE_LAYERFS_BIN: binary } },
  )
  return JSON.parse(stdout)
}

test(
  '只读副本正常释放，中断丢失回执后跨重启保全，拒绝过期预览、目录替换和重复转存',
  { timeout: 120000 },
  async (t) => {
    const f = await setup(t, live)
    const { w } = f
    const ok = await read(f, false)
    assert.deepEqual(f.app.queue.exports.list(w).pending, [])
    assert.ok(
      f.app.queue.s.one(
        "SELECT 1 FROM commands WHERE name='export.release' AND json_extract(result_json,'$.runId')=?",
        ok,
      ),
    )
    const id = await read(f, true)
    const data = f.app.queue.s.data
    const key = join(f.dir, 'key')
    if (live) {
      await f.app.api.close()
      await offline('keygen', key)
      await assert.rejects(offline('create', data, join(f.dir, 'blocked'), key), /未保存/)
    }
    const o = await f.restart()
    const c = await login(f)
    const version = scope(w) + '/versions'
    const path = version + '/workspaces/exports/'
    const cwd = join(data, 'copies', w, id)
    const file = join(cwd, 'hello.txt')
    const state = () => c.json<VersionState>(c.get(version))
    const preview = () => c.json<ExportPreview>(c.write(path + id + '/preview', {}))
    assert.deepEqual((await state()).exports?.pending, [{ runId: id, purpose: 'read', ready: true }])
    const before = approve(await preview())
    await writeFile(file, 'retain evidence')
    await denied(c.write(path + 'preserve', before), 409)
    await rename(cwd, cwd + '.bak')
    await mkdir(cwd)
    await writeFile(file, 'substitution')
    await denied(c.write(path + id + '/preview', {}), 409)
    await rename(cwd, join(f.dir, 'untrusted'))
    await rename(cwd + '.bak', cwd)
    await symlink(f.root, join(cwd, 'link'))
    await denied(c.write(path + id + '/preview', {}), 409)
    await unlink(join(cwd, 'link'))
    const body = approve(await preview())
    const [a, b] = await Promise.all([
      c.write(path + 'preserve', body),
      c.write(path + 'preserve', approve(body)),
    ])
    assert.deepEqual([a.status, b.status].sort(), [200, 409])
    const receipt = await c.json<ExportReceipt>(Promise.resolve(a.status === 200 ? a : b))
    assert.deepEqual((await state()).exports, { pending: [], closed: [receipt] })
    const dest = join(data, 'preserved', receipt.archive, id, 'hello.txt')
    assert.equal(await readFile(dest, 'utf8'), 'retain evidence')
    await reviewedExports(o.store.db, data)
    await writeFile(dest, 'later')
    await assert.rejects(reviewedExports(o.store.db, data), /回执/)
    await writeFile(dest, 'retain evidence')
    if (live) {
      await f.app.api.close()
      // Alter the original *after* inspect() has first hashed it, before the
      // first copy. A source-vs-payload comparison alone misses this window.
      const changed = join(f.dir, 'changed')
      const binary = join(f.dir, 'late-write')
      const cli = (process.env.PINE_LAYERFS_BIN ?? 'layerfs').replaceAll("'", "'\\''")
      await writeFile(
        binary,
        `#!/bin/sh
if [ "$1 $2" = "store verify" ]; then printf later > "../preserved/${receipt.archive}/${id}/hello.txt"; fi
exec '${cli}' "$@"
`,
        { mode: 0o700 },
      )
      await assert.rejects(offlineWith(binary, ['create', data, changed, key]), /回执/)
      await assert.rejects(readFile(join(changed, 'manifest.json')), { code: 'ENOENT' })
      assert.equal(await readFile(dest, 'utf8'), 'later')
      await writeFile(dest, 'retain evidence')
      const archive = join(f.dir, 'backup')
      const saved = await offline('create', data, archive, key)
      assert.equal((await offline('verify', archive, key)).digest, saved.digest)
    }
  },
)

test('发现旧库验证副本，转存后事务中断只补记回执，不重复移动', async (t) => {
  const f = await setup(t)
  const { w } = f
  await f.run()
  const s = f.app.queue.s
  const { id } = s.need<{ id: string }>("SELECT id FROM runs WHERE workspace_id=? AND mode='verify'", w)
  s.run(
    "DELETE FROM commands WHERE name IN ('export.open','export.release') AND json_extract(result_json,'$.runId')=?",
    id,
  )
  const cwd = join(s.data, 'copies', w, id)
  await mkdir(cwd)
  await writeFile(join(cwd, 'proof'), 'record')
  const exports = f.app.queue.exports
  const first = approve(await exports.preview(w, id))
  assert.equal(first.purpose, 'verify')
  s.db.exec(
    "CREATE TRIGGER failure BEFORE INSERT ON commands WHEN NEW.name='export.close' BEGIN SELECT RAISE(ABORT,'lost'); END;",
  )
  await assert.rejects(exports.preserve(w, first), /lost/)
  s.db.exec('DROP TRIGGER failure')
  await assert.rejects(reviewedExports(s.db, s.data), /回执/)
  const plan = s.need<{ resultJson: string }>(
    "SELECT result_json FROM commands WHERE name='export.preserve'",
  )
  const file = join(s.data, 'preserved', JSON.parse(plan.resultJson).archive, id, 'proof')
  await writeFile(file, 'changed after rename')
  await f.restart()
  const after = f.app.queue.exports
  await assert.rejects(after.preview(w, id), /变化/)
  await assert.rejects(after.preserve(w, first), /变化/)
  await writeFile(file, 'record')
  assert.equal(after.list(w).pending[0].runId, id)
  await assert.rejects(after.preserve(w, first), /变化/)
  const body = approve(await after.preview(w, id))
  assert.ok(body.preserved)
  const result = await after.preserve(w, body)
  assert.deepEqual(await after.preserve(w, body), result)
  const db = f.app.queue.s
  db.run(
    "UPDATE commands SET result_json=json_set(result_json,'$.digest',?) WHERE name='export.preserve'",
    '0'.repeat(64),
  )
  await assert.rejects(reviewedExports(db.db, db.data), /回执/)
  db.run("UPDATE commands SET result_json=? WHERE name='export.preserve'", plan.resultJson)
  await reviewedExports(db.db, db.data)
  assert.equal(await readFile(join(s.data, 'preserved', result.archive, id, 'proof'), 'utf8'), 'record')
})

test('首次导入丢失外部回执，重启后只查询原项目并等待人工核对', async (t) => {
  const f = await setup(t)
  const { w } = f
  const path = join(f.dir, 'uncertain')
  await mkdir(path)
  await writeFile(join(path, 'item'), 'saved')
  const o = f.app.offices
  const versions = o.backend.versions
  assert.ok(versions instanceof LayerStore)
  const original = versions.import.bind(versions)
  let imports = 0
  versions.import = async (...args) => {
    imports++
    await original(...args)
    throw Error('lost')
  }
  Object.assign(o, { picker: async () => path })
  const input = {
    mode: 'register' as const,
    expectedVersion: o.store.office(w).version,
    commandId: uid(),
    write: false,
  }
  await assert.rejects(o.pick(w, input))
  assert.equal(imports, 1)
  assert.equal(o.store.one('SELECT 1 FROM version_projects WHERE origin=?', path), undefined)
  const next = await f.restart()
  Object.assign(next, { picker: async () => path })
  const c = await login(f)
  const version = scope(w) + '/versions'
  const pending = (await c.json<VersionState>(c.get(version))).imports![0]
  await denied(
    c.write(version + '/workspaces/imports/close', { ...pending, ...confirmed(), settled: true }),
    409,
  )
  const preview = await next.pick(w, input)
  assert.ok('review' in preview && preview.review)
  assert.equal(preview.review.current, preview.review.stored)
  const { id } = await next.pick(w, {
    ...input,
    commandId: uid(),
    review: { ...preview.review, confirmed: true },
  })
  assert.equal((await next.inspect(w, id, false)).info.base, preview.review.initialId)
  assert.equal(
    next.store.all(
      "SELECT 1 FROM commands WHERE name='import.intent' AND json_extract(result_json,'$.request')=?",
      input.commandId,
    ).length,
    1,
  )
})

test('只读执行器额外写入未登记内容时保留现场，不自动递归删除', async (t) => {
  const f = await setup(t)
  f.behavior.barrier = async (cwd) => {
    await writeFile(join(cwd, 'unexpected'), 'retained')
  }
  const id = await read(f, false)
  assert.equal(f.app.queue.exports.list(f.w).pending[0].runId, id)
  const view = await f.app.queue.exports.preview(f.w, id)
  const receipt = await f.app.queue.exports.preserve(f.w, approve(view))
  assert.equal(
    await readFile(join(f.app.queue.s.data, 'preserved', receipt.archive, id, 'unexpected'), 'utf8'),
    'retained',
  )
})

test('协作者与远程所有者无权转存副本或追加自建项目写权限', async (t) => {
  const f = await setup(t)
  const { w } = f
  const id = await read(f, true)
  const c = await login(f)
  const account = await c.json<{ key: string }>(
    c.write(scope(w) + '/accounts', { name: '编辑', role: 'editor', days: 1, commandId: uid() }),
  )
  const loginEditor = await new Client(f.app, c.origin).write('/api/session', { ticket: account.key })
  const editor = {
    cookie: loginEditor.headers.get('set-cookie')!.split(';')[0],
    'x-pine-csrf': (await loginEditor.json()).csrf,
  }
  const base = scope(w) + '/versions'
  const routes = [
    '/workspaces/grant-write',
    '/workspaces/imports/close',
    '/workspaces/exports/' + id + '/preview',
    '/workspaces/exports/preserve',
  ]
  for (const path of routes) await denied(c.write(base + path, {}, 'POST', editor), 403)
  const origin = 'https://pine.invalid'
  await f.restart(undefined, origin)
  const { api, ticket } = f.app
  const loginOwner = await api.inject({
    url: '/api/session',
    method: 'POST',
    headers: { host: 'pine.invalid', origin },
    payload: { ticket },
  })
  const headers = {
    host: 'pine.invalid',
    origin,
    cookie: String(loginOwner.headers['set-cookie']).split(';')[0],
    'x-pine-csrf': loginOwner.json().csrf,
  }
  const list = await api.inject({ url: base, headers })
  assert.equal(list.statusCode, 200)
  assert.equal(list.json().exports, undefined)
  for (const path of routes)
    assert.equal(
      (await api.inject({ url: base + path, method: 'POST', headers, payload: {} })).statusCode,
      403,
    )
})

test('项目创建前中断，未决意图阻断备份，核实未创建后必须另行发起导入', async (t) => {
  const f = await setup(t, live)
  const { w } = f
  const path = join(f.dir, 'missing')
  await mkdir(path)
  await writeFile(join(path, 'item'), 'saved')
  const o = f.app.offices
  const versions = o.backend.versions
  assert.ok(versions instanceof LayerStore)
  versions.import = async () => {
    throw Error('stopped before creation')
  }
  Object.assign(o, { picker: async () => path })
  const input = {
    mode: 'register' as const,
    expectedVersion: o.store.office(w).version,
    commandId: uid(),
    write: false,
  }
  await assert.rejects(o.pick(w, input))
  const data = o.store.data,
    key = join(f.dir, 'missing-key')
  if (live) {
    await f.app.api.close()
    await offline('keygen', key)
    await assert.rejects(offline('create', data, join(f.dir, 'pending'), key), /未完成的导入/)
  }
  const next = await f.restart()
  Object.assign(next, { picker: async () => path })
  await assert.rejects(next.pick(w, input), /未完成的导入/)
  const c = await login(f)
  const base = scope(w) + '/versions'
  const pending = (await c.json<VersionState>(c.get(base))).imports![0]
  const close = (body: object) => c.write(base + '/workspaces/imports/close', body)
  const body = { ...pending, ...confirmed(), settled: true }
  await denied(close({ ...body, settled: false }), 400)
  await denied(close({ ...body, digest: '0'.repeat(64) }), 409)
  const result = await c.json(close(body))
  assert.deepEqual(await c.json(close(body)), result)
  assert.equal((await c.json<VersionState>(c.get(base))).imports, undefined)
  assert.equal(next.store.one('SELECT 1 FROM version_projects WHERE origin=?', path), undefined)
  await assert.rejects(next.pick(w, input), /已经关闭/)
  const { id } = await next.pick(w, { ...input, commandId: uid() })
  assert.ok(id)
  if (live) {
    await f.app.api.close()
    await offline('create', data, join(f.dir, 'closed'), key)
  }
})
