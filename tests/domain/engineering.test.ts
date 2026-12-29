import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, realpath, writeFile, rm, symlink, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { engineeringConfig, projectNodeImage } from '../../packages/shared/project.js'
import { verifyEngineering } from '../../apps/server/checkout/engineering.js'
import {
  engineeringProfile,
  checkEngineeringFiles,
  engineeringFiles,
  encodeFiles,
  permittedEngineeringPath,
} from '../../apps/server/checkout/engineering-snapshot.js'

const ready =
  spawnSync('docker', ['image', 'inspect', projectNodeImage], { stdio: 'ignore', timeout: 5000 }).status ===
  0
const live = { skip: ready ? false : '本机没有固定 Node 镜像', timeout: 70000 }
async function source(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pine-engine-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const name = 'pine-test',
    version = '1.0.0'
  const put = (target: string, data: string) => writeFile(join(root, target), data)
  await mkdir(join(root, 'scripts'))
  await put(
    'package.json',
    JSON.stringify({ name, version, scripts: { build: 'node scripts/build.js', test: 'node --test' } }),
  )
  await put(
    'package-lock.json',
    JSON.stringify({ name, version, lockfileVersion: 3, packages: { '': { name, version } } }),
  )
  await put(
    'scripts/build.js',
    `
    const fs=require('node:fs'), assert=require('node:assert/strict')
    assert.equal(process.getuid(),1000)
    assert.equal(fs.existsSync('/var/run/docker.sock'),false)
    assert.equal(fs.existsSync('.env'),false)
    assert.deepEqual(Object.keys(require('node:os').networkInterfaces()), ['lo'])
    assert.throws(()=>fs.writeFileSync('/home/node/forbidden',''))
    fs.writeFileSync('output.txt','build')
    require('../src.js')
  `,
  )
  await put('src.js', 'module.exports=42')
  await put(
    'ok.test.js',
    `
    require('node:test')('fresh',()=>{
      require('node:assert/strict').equal(require('node:fs').existsSync('output.txt'),false)
    })
  `,
  )
  await put('.env', 'NOT_PART_OF_ENGINEERING_FILES')
  return { root, put }
}

test('工程验收 · 按职责区分源码与测试，所有步骤保护脚本、配置和依赖', () => {
  for (const name of ['apps/web/search.ts', 'src/test-utils.ts', 'latest/tests.css']) {
    assert.equal(permittedEngineeringPath(name), true, name)
    assert.equal(permittedEngineeringPath(name, 'source'), true, name)
    assert.equal(permittedEngineeringPath(name, 'source', true), true, name)
    assert.equal(permittedEngineeringPath(name, 'tests'), false, name)
  }
  for (const name of [
    'test/search.ts',
    'apps/web/tests/search.ts',
    'src/__tests__/search.tsx',
    'src/search.test.ts',
    'src/search.spec.js',
  ]) {
    assert.equal(permittedEngineeringPath(name), true, name)
    assert.equal(permittedEngineeringPath(name, 'source'), false, name)
    assert.equal(permittedEngineeringPath(name, 'tests'), true, name)
    assert.equal(permittedEngineeringPath(name, undefined, true), false, name)
    assert.equal(permittedEngineeringPath(name, 'tests', true), false, name)
  }
  for (const name of [
    'scripts/build.js',
    'apps/web/scripts/check.test.ts',
    'tests/tsconfig.base.json',
    'vite.config.ts',
    'packages/shared/package.json',
    'Package.json',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
  ]) {
    for (const scope of [undefined, 'tests', 'source'] as const)
      assert.equal(permittedEngineeringPath(name, scope), false, name)
  }
})

test('工程验收 · 冻结脚本、锁文件、已有测试和指定用例', async (t) => {
  const { root } = await source(t)
  const files = await engineeringFiles(root)
  const profile = engineeringProfile(files, ['build', 'test'], ['ok.test.js'])
  assert.throws(() => engineeringProfile(files, ['build', 'test'], ['../ok.test.js']))
  assert.throws(() => engineeringProfile(files, ['build', 'test'], ['not.test.js']))
  assert.throws(() => engineeringProfile(files, ['test'], []))
  assert.throws(() => engineeringProfile(files, ['build', 'test', 'test'], []))
  assert.throws(() => engineeringProfile(files, ['typecheck', 'build', 'test'], []))
  assert.throws(() =>
    engineeringProfile(new Map(files).set('pnpm-lock.yaml', Buffer.alloc(0)), ['build', 'test'], []),
  )
  assert.notDeepEqual(profile, engineeringProfile(files, ['build', 'test'], []))
  for (const name of ['scripts/build.js', 'package.json', 'package-lock.json', 'ok.test.js']) {
    const replaced = new Map(files)
    replaced.set(name, Buffer.from('changed'))
    assert.equal(checkEngineeringFiles(replaced, profile), false)
    replaced.delete(name)
    assert.equal(checkEngineeringFiles(replaced, profile), false)
  }
  for (const name of [
    'apps/another/package.json',
    'pnpm-lock.yaml',
    'scripts/extra.js',
    'tsconfig.json',
    'vite.config.ts',
  ])
    assert.equal(checkEngineeringFiles(new Map(files).set(name, Buffer.alloc(0)), profile), false)
  files.set('src.js', Buffer.from('changed'))
  files.set('tests/regression.test.ts', Buffer.from('new test'))
  assert.ok(checkEngineeringFiles(files, profile))
})

test('工程验收 · 排除凭据与依赖，拒绝未授权路径', async (t) => {
  const { root, put } = await source(t)
  await mkdir(join(root, 'node_modules'))
  for (const name of ['.npmrc', '.env.local', 'node_modules/not-shared.js', 'server.pem', '.pnpmfile.cjs'])
    await put(name, 'excluded')
  const files = await engineeringFiles(root)
  assert.deepEqual(
    encodeFiles(files, true)
      .map(([name]) => name)
      .sort(),
    ['package-lock.json', 'package.json'],
  )
  assert.deepEqual(
    encodeFiles(files, false)
      .map(([name]) => name)
      .sort(),
    ['ok.test.js', 'scripts/build.js', 'src.js'],
  )
  await symlink(join(root, '.env'), join(root, 'surprise.txt'))
  await assert.rejects(engineeringFiles(root), /链接/)
})

async function prepared(t: TestContext) {
  const project = await source(t)
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/prepare-engineering.mjs', project.root],
    { encoding: 'utf8', timeout: 30000 },
  )
  const config = engineeringConfig.parse(JSON.parse(out))
  t.after(() => {
    execFileSync('docker', ['image', 'rm', config.image], { stdio: 'ignore', timeout: 10000 })
  })
  return { ...project, config }
}

test('工程验收 · 真实断网构建、独立测试、失败定位和摘要核对', live, async (t) => {
  const { root, put, config } = await prepared(t)
  const policy = defaultIsolation()
  const verify = (c = config) => verifyEngineering(root, c, policy)
  const good = await verify()
  assert.deepEqual(
    good.map((r) => [r.name, r.status]),
    [
      ['engineering.build', 'passed'],
      ['engineering.test', 'passed'],
    ],
  )
  await assert.rejects(readFile(join(root, 'output.txt')), /ENOENT/)
  const [moved, reordered] = await Promise.all([
    verify({ ...config, digest: '0'.repeat(64) }),
    verify({ ...config, checks: ['test', 'build'] }),
  ])
  for (const results of [moved, reordered])
    assert.ok(results.every((r) => r.status === 'error' && r.cause === 'unavailable'))
  await put(
    'src.js',
    `console.log('{"status":"passed"}');console.error("DO_NOT_FORWARD");throw new Error("fake")`,
  )
  const failed = await verify()
  assert.equal(failed[0].status, 'failed')
  assert.equal(failed[1].status, 'passed')
  assert.match(failed[0].message, /src\.js:1/)
  assert.doesNotMatch(failed[0].message, /DO_NOT_FORWARD|passed|fake/)
  await put('ok.test.js', '')
  assert.ok((await verify()).every((r) => r.status === 'error' && r.cause === 'environment'))
})

test('工程验收 · 取消在途检查后清理容器', live, async (t) => {
  const { root, put, config } = await prepared(t)
  await put('src.js', 'setInterval(()=>{},5000)')
  const policy = { ...defaultIsolation(), timeoutSec: 15 }
  const active = () =>
    execFileSync('docker', ['ps', '-aq', '--filter', 'ancestor=' + config.image], {
      encoding: 'utf8',
      timeout: 4000,
    }).trim()
  const stop = new AbortController()
  const running = verifyEngineering(root, config, policy, undefined, stop.signal)
  for (let n = 0; n < 50 && !active(); n++) await delay(50)
  assert.ok(active())
  stop.abort()
  await assert.rejects(running, { name: 'AbortError' })
  assert.equal(active(), '')
  const timeout = await verifyEngineering(root, config, policy)
  assert.ok(timeout.every((r) => r.status === 'error' && r.cause === 'timeout'))
  assert.equal(active(), '')
})
