import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, realpath, writeFile, rm, symlink, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { engineeringConfig, projectNodeImage } from '../../packages/shared/project.js'
import { engineeringDiagnostic, verifyEngineering } from '../../apps/server/checkout/engineering.js'
import {
  digest,
  engineeringProfile,
  checkEngineeringFiles,
  engineeringFiles,
  encodeFiles,
  newNodeTests,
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

test('工程验收 · 仅发现新增 Node 测试，保护固定选择与旧版指纹', async (t) => {
  const { root } = await source(t)
  const files = await engineeringFiles(root)
  files.set('ignored.test.ts', Buffer.from('throw Error()'))
  const checks = ['build', 'test'] as const
  const tests = ['ok.test.js']
  const legacy = engineeringProfile(files, [...checks], tests)
  const enabled = engineeringProfile(files, [...checks], tests, true)
  assert.equal(legacy.version, 'pine-engineering/1')
  assert.equal(Object.hasOwn(legacy, 'includeNewTests'), false)
  assert.deepEqual(legacy, engineeringProfile(files, [...checks], tests, false))
  assert.notEqual(digest(JSON.stringify(legacy)), digest(JSON.stringify(enabled)))
  assert.throws(() => engineeringProfile(files, [...checks], [], true), /--test/)
  for (const path of ['--help.test.js', 'tests/[ab].test.js', 'tests/*.test.ts']) {
    const unsafe = new Map(files).set(path, Buffer.alloc(0))
    assert.throws(() => engineeringProfile(unsafe, [...checks], [path], true), /测试文件/)
  }
  for (const path of [
    'src/unit.test.ts',
    'feature.test.js',
    'tests/browser/mobile.test.ts',
    'tests/e2e/mobile.test.ts',
    'tests/mobile.playwright.test.ts',
    'tests/playwright/mobile.test.js',
    'feature.spec.ts',
    'tests/helper.ts',
  ])
    files.set(path, Buffer.from('throw Error()'))
  files.set('ui.test.js', Buffer.from("const {test} = require('@playwright/test')"))
  files.set('page.test.ts', Buffer.from("import { test } from 'playwright/test'"))
  files.set('dynamic.test.ts', Buffer.from("await import(/* browser */ 'playwright')"))
  files.set('example.test.js', Buffer.from('const src = "import {test} from \'@playwright/test\'"'))
  files.set('template.test.ts', Buffer.from("const src = `require('playwright')`"))
  files.set('notes.test.js', Buffer.from("/* from 'playwright' */\n// require('@playwright/test')"))
  files.set(
    'types.test.ts',
    Buffer.from("import type {Page} from '@playwright/test'\nimport {test} from 'node:test'"),
  )
  files.set('comment.test.ts', Buffer.from("import 'playwright'\n// import 'node:test'"))
  assert.deepEqual(newNodeTests(files, legacy), [])
  assert.deepEqual(newNodeTests(files, enabled), [
    'example.test.js',
    'feature.test.js',
    'notes.test.js',
    'src/unit.test.ts',
    'template.test.ts',
    'types.test.ts',
  ])
})

test('工程验收 · 只反馈可核对的类型与测试位置，屏蔽敏感输出', () => {
  const files = new Map([
    ['src/filter.ts', Buffer.alloc(0)],
    ['src/field.tsx', Buffer.alloc(0)],
    ['tests/filter.test.ts', Buffer.alloc(0)],
    ['src/api-key.ts', Buffer.alloc(0)],
  ])
  assert.equal(
    engineeringDiagnostic('src/filter.ts(40,9): error TS2393: private', files),
    'TS2393 src/filter.ts:40:9，重复的函数实现',
  )
  const types = engineeringDiagnostic(
    [
      '\x1b[91msrc/field.tsx(14,3): error TS2322: DO_NOT_FORWARD\x1b[0m',
      './src/filter.ts:6:12 - error TS2345: DO_NOT_FORWARD',
      '/Users/test/project/src/field.tsx:2:9',
      'src/api-key.ts:1:1',
      'at file:///work/missing.ts:4:2',
    ].join('\n'),
    files,
  )
  assert.equal(
    types,
    'TS2322 src/field.tsx:14:3，TS2345 src/filter.ts:6:12，赋值类型不匹配，参数类型不匹配',
  )
  const stack = engineeringDiagnostic(
    [
      'test at tests/filter.test.ts:3:1',
      'AssertionError [ERR_ASSERTION]: DO_NOT_FORWARD',
      '    at match (/work/src/filter.ts:22:7)',
      '    at TestContext.<anonymous> (file:///work/tests/filter.test.ts:9:5)',
      'test at tests/filter.test.ts:1:1',
      '    at internal (node:internal/test_runner/test:1:1)',
    ].join('\n'),
    files,
    ['tests/filter.test.ts'],
  )
  assert.equal(stack, 'tests/filter.test.ts:9:5，src/filter.ts:22:7，断言失败')
  assert.equal(
    engineeringDiagnostic('DO_NOT_FORWARD', files, ['tests/filter.test.ts']),
    '测试入口 tests/filter.test.ts',
  )
  assert.equal(engineeringDiagnostic('DO_NOT_FORWARD', files, ['src/api-key.ts']), '')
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

async function prepared(
  t: TestContext,
  flags: string[] = [],
  setup?: (project: Awaited<ReturnType<typeof source>>) => Promise<void>,
) {
  const project = await source(t)
  await setup?.(project)
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/prepare-engineering.mjs', project.root, ...flags],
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
  assert.equal(Object.hasOwn(config, 'includeNewTests'), false)
  const mismatched = await verify({ ...config, includeNewTests: true })
  assert.ok(mismatched.every((r) => r.status === 'error'))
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

test('工程验收 · 新增测试在独立容器复核，失败可追溯且不能取代固定测试', live, async (t) => {
  const flags = ['--test', 'ok.test.js']
  const { root, put, config } = await prepared(t, [...flags, '--include-new-tests'], async ({ put }) => {
    await put(
      'ok.test.js',
      [
        "const fs = require('node:fs'), assert = require('node:assert/strict')",
        "require('node:test')('baseline', () => {",
        "  assert.equal(fs.existsSync('candidate.test.js'), false)",
        "  fs.writeFileSync('baseline-output', 'from fixed suite')",
        "  assert.equal(require('./src.js'), 42)",
        '})',
      ].join('\n'),
    )
    await put('unselected.test.js', "throw Error('not selected')")
  })
  const verify = async () => (await verifyEngineering(root, config, defaultIsolation()))[1]
  assert.equal(config.includeNewTests, true)
  const missing = await verifyEngineering(
    root,
    { ...config, includeNewTests: undefined },
    defaultIsolation(),
  )
  assert.ok(missing.every((r) => r.status === 'error'))
  const baseline = await verify()
  assert.equal(baseline.status, 'passed', baseline.message)
  assert.match(baseline.message, /无新增 Node 测试/)

  const candidate = [
    "const fs = require('node:fs'), assert = require('node:assert/strict')",
    "require('node:test')('DO_NOT_FORWARD', () => {",
    "  assert.equal(fs.existsSync('baseline-output'), false)",
    "  fs.writeFileSync('ok.test.js', 'candidate modified its own copy')",
    "  assert.equal(require('./src.js'), 42)",
    '})',
  ].join('\n')
  await put('candidate.test.js', candidate)
  await put('page.test.ts', "import '@playwright/test'")
  await put(
    'feature.test.ts',
    "const n: number = 42 // import '@playwright/test'\nrequire('node:assert/strict').equal(n, 41)",
  )
  const failed = await verify()
  assert.equal(failed.status, 'failed', failed.message)
  assert.match(failed.message, /新增测试.*feature\.test\.ts:2/)
  assert.doesNotMatch(failed.message, /DO_NOT_FORWARD|\/work\//)
  assert.partialDeepStrictEqual(failed.metrics, {
    fixedFiles: 1,
    fixedExit: 0,
    addedFiles: 2,
    addedExit: 1,
  })
  await put('feature.test.ts', 'const n: number = 42')
  const passed = await verify()
  assert.equal(passed.status, 'passed', passed.message)
  assert.match(passed.message, /新增测试通过 2 个文件/)
  assert.doesNotMatch(await readFile(join(root, 'ok.test.js'), 'utf8'), /candidate modified/)
  await put('src.js', 'module.exports=43')
  const fixed = await verify()
  assert.equal(fixed.status, 'failed', fixed.message)
  assert.match(fixed.message, /固定测试.*ok\.test\.js:5/)
  assert.partialDeepStrictEqual(fixed.metrics, { fixedExit: 1, addedExit: null })
  await put('src.js', 'module.exports=42')
  await put('--skip.test.js', 'process.exit(0)')
  const rejected = await verify()
  assert.equal(rejected.status, 'failed')
  assert.match(rejected.message, /特殊字符/)
  assert.partialDeepStrictEqual(rejected.metrics, { fixedExit: 0, addedExit: null })

  const legacy = await prepared(t, flags)
  await legacy.put('candidate.test.js', 'throw Error()')
  const old = await verifyEngineering(legacy.root, legacy.config, defaultIsolation())
  assert.equal(old[1].status, 'passed', old[1].message)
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
