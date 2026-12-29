import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildInContainer } from '../../apps/server/checkout/project-container.js'
import { readNpmCache } from '../../apps/server/checkout/project-npm.js'
import { git } from '../../apps/server/checkout/git-cli.js'
import { sha } from '../../apps/server/store/index.js'
import { defaultProject, projectNodeImage, type ProjectConfig } from '../../packages/shared/project.js'
import { setup, id, scope, denied } from '../http/client.js'

const name = 'pine-cache-test'
const archive = name + '-1.0.0.tgz'
const entry = 'node_modules/' + name
const url = 'https://registry.npmjs.org/' + name + '/-/' + archive
const spec = { ...defaultProject(), enabled: true, build: true, test: true, pages: [] }
const serialize = (value: unknown) => Buffer.from(JSON.stringify(value))
const metadata = {
  version: '1.0.0',
  resolved: url,
  integrity: 'sha512-' + Buffer.alloc(64, 3).toString('base64'),
}
const fixtureLock = (patch: object = {}) =>
  serialize({
    lockfileVersion: 3,
    packages: { '': { dependencies: { [name]: '1.0.0' } }, [entry]: { ...metadata, ...patch } },
  })

async function temp(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'pine-npm-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  return base
}

test('只授权本仓库已提交的锁文件，拒绝过期基线、跨项目、伪造缓存目录和摘要', async (t) => {
  const { client: c, config } = await setup(t, [true])
  const root = config.grants[0].path
  await c.login()
  const lobby = await c.lobby()
  const rootId = lobby.available[0].id
  const w = await c.create('离线缓存', [rootId])
  const path = scope(w) + '/roots/' + rootId + '/preview'
  const bytes = fixtureLock()
  await writeFile(join(root, 'package-lock.json'), bytes)
  await git(root, ['add', 'package-lock.json'])
  await git(root, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'lock'])
  const expectedBase = (await git(root, ['rev-parse', 'HEAD'])).toString().trim()
  await writeFile(join(root, 'package-lock.json'), 'dirty')
  const binding = await c.json<{ digest: string; count: number }>(
    c.write(path + '/npm-lock', { expectedBase }),
  )
  assert.deepEqual(binding, { digest: sha(bytes), count: 1 })
  await denied(
    c.write(scope(lobby.workspaces[0].id) + '/roots/' + rootId + '/preview/npm-lock', { expectedBase }),
    404,
  )
  await denied(c.write(path + '/npm-lock', { expectedBase: 'f'.repeat(40) }), 409)
  const body = {
    commandId: id(),
    config: { ...spec, npmLockDigest: binding.digest },
    confirmContainer: true,
    expectedBase,
  }
  await denied(c.write(path, body), 409)
  await denied(c.write(path + '/run', body), 409)
  const confirmed = { ...body, confirmNpmCache: true }
  await denied(c.write(path, { ...confirmed, cacheRoot: '/tmp/other' }), 400)
  await denied(c.write(path, { ...confirmed, config: { ...spec, npmLockDigest: '0'.repeat(64) } }), 409)
  await c.json(c.write(path, confirmed))
  await c.json(c.write(path, confirmed))
  const state = await c.json<{ config: ProjectConfig }>(c.get(path))
  assert.equal(state.config.npmLockDigest, binding.digest)
  assert.equal(state.config.version, 1)
  const revoke = { ...state.config, npmLockDigest: undefined }
  await c.json(c.write(path, { commandId: id(), config: revoke, confirmContainer: true }))
  assert.equal((await c.json<{ config: ProjectConfig }>(c.get(path))).config.npmLockDigest, undefined)
})

test('缓存只接受按原锁文件授权的官方 npm tarball，其他来源、弱摘要、缺包、链接和损坏均拒绝', async (t) => {
  const base = await temp(t)
  for (const record of [
    { resolved: url + '?token=1' },
    { resolved: url.replace('https', 'http') },
    { resolved: 'file:abc' },
    { resolved: url.replace('registry.npmjs.org', 'registry.npmjs.org.invalid') },
    { integrity: 'sha1-abc' },
    { link: true },
    { version: '../../a' },
    { name: 'alias' },
  ]) {
    const lock = fixtureLock(record)
    await assert.rejects(readNpmCache(lock, sha(lock), base), /官方源/)
  }
  const lock = fixtureLock()
  await assert.rejects(readNpmCache(lock, '0'.repeat(64), base), /授权版本/)
  await assert.rejects(readNpmCache(lock, sha(lock), base), /无法读取/)
  const dir = join(base, '_cacache', 'content-v2', 'sha512', '03', '03')
  await mkdir(dir, { recursive: true })
  const file = join(dir, '03'.repeat(62))
  await writeFile(file, Buffer.from([31, 139, 8, 0]))
  await assert.rejects(readNpmCache(lock, sha(lock), base), /完整性/)
  const link = join(base, 'link')
  await symlink(base, link)
  await assert.rejects(readNpmCache(lock, sha(lock), link), /无法读取/)
})

test(
  '真实 npm 离线缓存通过 stdin 进入断网 Docker，npm ci 不执行安装钩子，模型改锁文件则停止',
  { timeout: 60000 },
  async (t) => {
    if (
      spawnSync('docker', ['image', 'inspect', projectNodeImage], { timeout: 5000, stdio: 'ignore' })
        .status !== 0
    )
      return t.skip('未准备指定 Docker 镜像')
    const base = await temp(t),
      pkg = join(base, 'pkg'),
      site = join(base, 'repo'),
      cache = join(base, '.npm')
    await Promise.all([mkdir(pkg), mkdir(site)])
    const npm = (cwd: string, ...args: string[]) => {
      const done = spawnSync('npm', args, {
        cwd,
        timeout: 12000,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: base,
          npm_config_cache: cache,
          npm_config_offline: 'true',
          npm_config_audit: 'false',
          npm_config_fund: 'false',
          npm_config_ignore_scripts: 'true',
          npm_config_update_notifier: 'false',
        },
      })
      assert.equal(done.status, 0, done.stderr)
    }
    await writeFile(
      join(pkg, 'package.json'),
      serialize({ name, version: '1.0.0', scripts: { install: 'exit 71' } }),
    )
    await writeFile(join(pkg, 'index.js'), "module.exports = 'offline'")
    npm(pkg, 'pack')
    npm(pkg, 'cache', 'add', './' + archive)
    const manifest = {
      name: 'pine-site',
      version: '1.0.0',
      scripts: {
        postinstall: 'exit 72',
        build: 'node build.cjs',
        test: 'node build.cjs',
      },
    }
    await writeFile(join(site, 'package.json'), serialize(manifest))
    npm(site, 'install', '--package-lock-only', '../pkg/' + archive)
    const file = join(site, 'package-lock.json')
    const lock = JSON.parse(await readFile(file, 'utf8'))
    // Use the real npm-generated archive, content store and lockfile, with only
    // the local fixture reference normalized to the public registry URL syntax.
    const dependencies = { [name]: '1.0.0' }
    lock.packages[''].dependencies = dependencies
    lock.packages[entry].resolved = url
    await writeFile(join(site, 'package.json'), serialize({ ...manifest, dependencies }))
    await writeFile(
      join(site, 'build.cjs'),
      `
    const assert=require('node:assert/strict')
    assert.equal(require('${name}'),'offline')
    assert.deepEqual(Object.keys(require('node:os').networkInterfaces()).filter(k=>k!=='lo'),[])
    assert.equal(require('node:fs').existsSync('/tmp/.npm/_cacache'),false)
  `,
    )
    const bytes = serialize(lock)
    await writeFile(file, bytes)
    const options = { ...spec, npmLockDigest: sha(bytes) }
    const packets = await readNpmCache(bytes, options.npmLockDigest, cache)
    assert.equal(packets.length, 1)
    assert.deepEqual(Buffer.from(packets[0][1], 'base64'), await readFile(join(pkg, archive)))
    const noAuth = await buildInContainer(site, spec, undefined, cache)
    assert.equal(noAuth.results[0]?.status, 'failed')
    const result = await buildInContainer(site, options, undefined, cache)
    assert.deepEqual(
      result.results.map((x) => x.status),
      ['passed', 'passed'],
      JSON.stringify(result.results),
    )
    await assert.rejects(readFile(join(site, 'node_modules', name, 'index.js')))
    lock.packages[entry].integrity = metadata.integrity
    await writeFile(file, serialize(lock))
    const tampered = await buildInContainer(site, options, undefined, cache)
    assert.equal(tampered.results[0]?.status, 'error')
    assert.match(tampered.results[0]?.message, /授权版本/)
  },
)
