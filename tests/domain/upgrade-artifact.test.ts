import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const artifact = new URL('../../scripts/upgrade-artifact.mjs', import.meta.url).href
const { pack, installArtifact, verifyArtifact } = await import(artifact)
const entry = 'dist/apps/server/managed.js'

function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pine-artifact-')))
  const build = join(dir, 'build'),
    sealed = join(dir, 'sealed'),
    dest = join(dir, 'installed')
  t.after(() => {
    // Only these synthetic package directories, never LayerFS mount points.
    for (const item of readdirSync(dir, { recursive: true, withFileTypes: true }))
      if (item.isDirectory()) chmodSync(join(item.parentPath, item.name), 0o700)
    rmSync(dir, { recursive: true })
  })
  const save = (name: string, data: string | Buffer) => {
    const path = join(build, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
  for (const name of [
    'package.json',
    'pnpm-lock.yaml',
    ...readdirSync(join(root, 'fixtures/storefront')).map((f) => 'fixtures/storefront/' + f),
  ])
    save(name, readFileSync(join(root, name)))
  save(entry, 'throw Error("never run during packaging")')
  save('dist/packages/shared/index.js', 'export default 1')
  save('dist/web/index.html', '<div id="root"></div>')
  save('dist/web/assets/app.js', 'void 0')
  save('dist/web/assets/Check.es-Dhv41_F-.js', 'void 0')
  return { dir, build, sealed, dest, save }
}

test('升级制品 · 离线固定依赖和目录摘要，复制后独立复核代码与权限', (t) => {
  const { build, sealed, dest, save } = setup(t)
  save('.env', 'do not package')
  save('scripts/self-policy.mjs', 'throw Error("ignored")')
  save(entry + '.map', 'not application code')
  save('node_modules/fastify/package.json', '{"name":"fake"}')
  const expected = pack(build, sealed)
  assert.match(expected, /^[a-f0-9]{64}$/)
  save(entry + '.map', 'ignored stale source map')
  assert.equal(pack(build, sealed + '-copy'), expected)
  assert.equal(installArtifact(sealed, dest, expected), expected)
  assert.ok(existsSync(join(dest, 'dist/web/assets/Check.es-Dhv41_F-.js')))
  for (const path of ['.env', 'scripts', 'node_modules/.pnpm', entry + '.map'])
    assert.ok(!existsSync(join(dest, path)))
  const pkg = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'))
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.scripts, undefined)
  assert.match(pkg.lock, /^[a-f0-9]{64}$/)
  assert.equal(
    JSON.parse(readFileSync(join(dest, 'node_modules/fastify/package.json'), 'utf8')).name,
    'fastify',
  )
  const runtime = createRequire(join(dest, 'package.json'))
  for (const name of ['fastify', 'playwright', 'playwright-core', 'zod'])
    assert.ok(runtime.resolve(name).startsWith(join(dest, 'node_modules') + '/'))
  assert.equal(lstatSync(dest).mode & 0o777, 0o500)
  const script = join(dest, entry)
  assert.equal(lstatSync(script).mode & 0o777, 0o400)
  assert.notEqual(lstatSync(script).ino, lstatSync(join(sealed, entry)).ino)
  chmodSync(script, 0o600)
  assert.throws(() => verifyArtifact(dest, expected), /权限/)
  writeFileSync(script, 'changed')
  chmodSync(script, 0o400)
  assert.throws(() => verifyArtifact(dest, expected), /摘要/)
  assert.equal(verifyArtifact(sealed, expected), expected)
  assert.throws(() => installArtifact(sealed, dest, expected), /EEXIST/)
  assert.equal(readFileSync(script, 'utf8'), 'changed')
})

test('升级制品 · 拒绝锁漂移、链接、越界文件和写入已有位置', (t) => {
  const { dir, build, sealed, dest, save } = setup(t)
  const file = join(build, entry),
    secret = join(dir, 'secret')
  writeFileSync(secret, 'private')
  save('pnpm-lock.yaml', 'edited')
  assert.throws(() => pack(build, sealed), /控制端/)
  save('pnpm-lock.yaml', readFileSync(join(root, 'pnpm-lock.yaml')))
  save('dist/web/assets/office.sqlite', 'none')
  assert.throws(() => pack(build, sealed), /未授权/)
  unlinkSync(join(build, 'dist/web/assets/office.sqlite'))
  save('dist/apps/server/node_modules/fastify/index.js', 'throw Error()')
  assert.throws(() => pack(build, sealed), /内嵌运行依赖/)
  rmSync(join(build, 'dist/apps/server/node_modules'), { recursive: true })
  unlinkSync(file)
  symlinkSync(secret, file)
  assert.throws(() => pack(build, sealed), /链接/)
  unlinkSync(file)
  linkSync(secret, file)
  assert.throws(() => pack(build, sealed), /普通文件/)
  unlinkSync(file)
  assert.throws(() => pack(build, sealed), /缺少/)
  assert.ok(!existsSync(sealed))
  save(entry, 'void 0')
  const hash = pack(build, sealed)
  linkSync(join(sealed, entry), join(dir, 'other'))
  assert.throws(() => verifyArtifact(sealed, hash), /普通文件/)
  unlinkSync(join(dir, 'other'))
  symlinkSync(dir, join(dir, 'alias'))
  assert.throws(() => installArtifact(sealed, join(dir, 'alias', 'installed'), hash), /链接/)
  assert.throws(() => installArtifact(sealed, dest, '0'.repeat(64)), /摘要/)
  assert.ok(!existsSync(dest))
  chmodSync(sealed, 0o700)
  symlinkSync(secret, join(sealed, 'extra'))
  chmodSync(sealed, 0o500)
  assert.throws(() => verifyArtifact(sealed, hash), /链接/)
  assert.equal(readFileSync(secret, 'utf8'), 'private')
})

test('升级制品 · 并发安装只有一个写入者，编译输入变化必须重新批准', async (t) => {
  const { build, dir, sealed, dest, save } = setup(t)
  const hash = pack(build, sealed)
  save(entry, 'void 1')
  assert.notEqual(pack(build, join(dir, 'changed')), hash)
  const attempt = async () => {
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    const {installArtifact}=await import(process.argv[1])
    try {installArtifact(...process.argv.slice(2))}
    catch (error) {process.exitCode=error.code==='EEXIST'?3:1}
    `,
        artifact,
        sealed,
        dest,
        hash,
      ],
      { stdio: 'ignore' },
    )
    return (await once(child, 'exit'))[0]
  }
  assert.deepEqual((await Promise.all([attempt(), attempt()])).sort(), [0, 3])
  assert.equal(verifyArtifact(dest, hash), hash)
})
