// Local operator only. Run this file from a separately reviewed controller checkout.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { cpus, homedir, release } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { checks, digest, evidence, hash, image, limits } from './self-policy.mjs'
import { verifyArtifact } from './upgrade-artifact.mjs'

const control = fileURLToPath(new URL('..', import.meta.url))
const manifests = [
  'package.json',
  'apps/web/package.json',
  'apps/server/package.json',
  'packages/shared/package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'tsconfig.server.json',
  // These executables are used by trusted legacy and desktop tests.
  'build.mjs',
  'scripts/desktop-release.mjs',
]
const policyFiles = [
  'scripts/self-validation.mjs',
  'scripts/self-policy.mjs',
  'scripts/prepare-engineering.mjs',
  'scripts/web-probe.mjs',
  'scripts/self-smoke.mjs',
  'scripts/runtime-deps.mjs',
  'scripts/test-package.mjs',
  'scripts/desktop-mac.mjs',
  'scripts/desktop-runtime.mjs',
  'scripts/package-mac.mjs',
  'scripts/upgrade.mjs',
  'scripts/upgrade-router.mjs',
  'scripts/upgrade-artifact.mjs',
  'scripts/upgrade-data.mjs',
  'scripts/upgrade-process.mjs',
  'scripts/upgrade-control.mjs',
  'scripts/upgrade-learning.mjs',
  'scripts/upgrade-smoke.mjs',
]
const requiredTests = [
  'tests/workspace/exports.test.ts',
  'tests/workspace/review.test.ts',
  'tests/workspace/state.test.ts',
  'tests/http/autonomy.test.ts',
  'tests/http/collab.test.ts',
  'tests/workspace/engineering-live.test.ts',
  'tests/workspace/engineering.test.ts',
  'tests/workspace/repository-concurrency.test.ts',
  'tests/domain/engineering.test.ts',
  'tests/domain/repository.test.ts',
  'tests/browser/engineering.spec.ts',
  'tests/browser/mobile-search-coverage.spec.ts',
  'tests/browser/mobile-progress-search.spec.ts',
  'tests/domain/source-edits.test.ts',
  'tests/domain/goal-continuation.test.ts',
  'tests/http/task-search.test.ts',
  'tests/browser/goal-continuation.spec.ts',
  'tests/browser/global-search-control.spec.ts',
  'tests/domain/task-search.test.ts',
  'tests/browser/task-search.spec.ts',
  'tests/checkout/web-checks.test.ts',
  'tests/workspace/web-runtime.test.ts',
  'tests/workspace/web-repair.test.ts',
  'tests/http/filter-views.test.ts',
  'tests/browser/filter-views.spec.ts',
  'tests/workspace/planning.test.ts',
  'tests/domain/planning-engine.test.ts',
  'tests/domain/plan-benchmark.test.ts',
  'tests/browser/planning.spec.ts',
  'tests/workspace/general.test.ts',
  'tests/domain/general-plan.test.ts',
  'tests/domain/general-migration.test.ts',
  'tests/codex/adapter.test.ts',
  'tests/domain/providers.test.ts',
  'tests/domain/isolation.test.ts',
  'tests/browser/general.spec.ts',
  'tests/browser/staff.spec.ts',
  'tests/http/web-host.test.ts',
  'tests/domain/host-deployment.test.ts',
  'tests/browser/https.ts',
  'tests/browser/mobile-progress.spec.ts',
  'tests/browser/web-remote.spec.ts',
  'tests/browser/exports.spec.ts',
  'tests/browser/review.spec.ts',
  'tests/browser/history.spec.ts',
  'tests/workspace/recovery.test.ts',
  'tests/checkout/integration.test.ts',
  'tests/workspace/interrupt.test.ts',
  'tests/workspace/integration.test.ts',
  'tests/workspace/lifecycle.test.ts',
  'tests/domain/self-validation.test.ts',
  'tests/workspace/backup.test.ts',
  'tests/workspace/layer.test.ts',
  'tests/workspace/goals.test.ts',
  'tests/workspace/learning.test.ts',
  'tests/workspace/goals-restart.test.ts',
  'tests/browser/playwright.config.ts',
  'tests/browser/layerfs.spec.ts',
  'tests/browser/goals.spec.ts',
  'tests/browser/learning.spec.ts',
  'tests/http/restart.test.ts',
  'tests/http/emergency.test.ts',
  'tests/domain/upgrade-artifact.test.ts',
  'tests/domain/upgrade-router.test.ts',
  'tests/domain/upgrade-data.test.ts',
  'tests/domain/upgrade-control.test.ts',
  'tests/http/managed.test.ts',
  'tests/scene/browser.mjs',
  'tests/scene/portraits.mjs',
  'tests/scene/perf.mjs',
]
const generated = new Set(['node_modules', 'test-results', 'playwright-report', '.DS_Store'])

function read(root, name) {
  const path = join(root, name)
  const stat = lstatSync(path)
  assert.ok(
    stat.isFile() && stat.nlink === 1 && stat.size <= limits.sourceBytes && realpathSync(path) === path,
    '只接受普通文件 ' + name,
  )
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd)
    assert.ok(opened.dev === stat.dev && opened.ino === stat.ino, '输入文件已变化')
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

// Capture the exact bytes used for execution. A subsequent workspace edit cannot change this snapshot.
export function capture(source, controller = control) {
  source = realpathSync(source)
  controller = realpathSync(controller)
  const files = new Map()
  const product = [],
    tests = [],
    policy = []
  let bytes = 0
  function add(root, path, group) {
    const data = read(root, path)
    bytes += data.length
    assert.ok(bytes <= limits.sourceBytes && files.size < limits.files, '输入超出限制')
    assert.ok(!files.has(path), '重复输入')
    files.set(path, data)
    group.push([path, digest(data)])
  }
  function tree(root, dir, group) {
    const base = join(root, dir)
    assert.equal(realpathSync(base), base, '禁止链接目录')
    for (const entry of readdirSync(base, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      if (generated.has(entry.name)) continue
      const path = join(dir, entry.name)
      if (dir === 'scripts' && !entry.name.endsWith('.ts')) continue
      if (manifests.includes(path)) continue
      assert.ok(
        !entry.name.startsWith('.') &&
          !/^(package\.json|vite\.config\.|postcss\.config\.|pnpm-workspace\.|tsconfig.*\.json)/i.test(
            entry.name,
          ),
        '拒绝未授权配置 ' + path,
      )
      if (entry.isDirectory()) tree(root, path, group)
      else add(root, path, group)
    }
  }
  for (const name of manifests) {
    add(source, name, product)
    assert.ok(read(controller, name).equals(files.get(name)), '需要控制端单独审核依赖或构建配置 ' + name)
  }
  for (const dir of ['apps', 'packages', 'desktop', 'scripts', 'src', 'fixtures'])
    tree(source, dir, product)
  for (const name of ['bridge.mjs', 'index.html', 'docs/contracts/schema.sql']) add(source, name, product)
  // Freeze only the reviewed deployment files. Never copy host .env files or runtime data.
  for (const name of [
    'host/Caddyfile',
    'host/host.mjs',
    'host/pine-office.env.example',
    'host/pine-office.service',
    'host/README.md',
    'Caddyfile',
    'Dockerfile',
    'Dockerfile.dockerignore',
    'compose.repo.yaml',
    'compose.smoke.yaml',
    'compose.yaml',
    'playwright-LICENSE.txt',
    'playwright-seccomp.json',
    'README.md',
  ])
    add(source, 'deploy/' + name, product)
  for (const name of ['deploy/smoke.mjs', 'deploy/mobile-smoke.mjs', '.github/workflows/deployment.yml'])
    add(controller, name, policy)
  for (const name of ['playwright.config.ts', 'bridge.test.mjs', 'docs/contracts/schema.test.mjs'])
    add(controller, name, tests)
  tree(controller, 'tests', tests)
  for (const name of requiredTests) assert.ok(files.has(name), '缺少控制端测试 ' + name)
  for (const name of policyFiles) add(controller, name, policy)
  return { files, candidate: hash(product), tests: hash(tests), policy: hash(policy) }
}

export function environment() {
  const home = homedir()
  const node = process.execPath
  const PATH = [
    dirname(node),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ].join(':')
  function probe(program, ...args) {
    return execFileSync(program, args, {
      cwd: control,
      env: { PATH, HOME: home },
      timeout: 12_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    }).trim()
  }
  const pnpm = realpathSync(execFileSync('/usr/bin/which', ['pnpm'], { encoding: 'utf8' }).trim())
  const layerfs = realpathSync(
    process.env.PINE_LAYERFS_BIN || join(control, '.tools/layerfs-v2.0.1/bin/layerfs'),
  )
  const docker = 'unix://' + realpathSync('/var/run/docker.sock')
  const tools = {
    node,
    pnpm,
    layerfs,
    docker,
    PATH,
    store: dirname(probe(pnpm, 'store', 'path')),
    cache: join(home, 'Library/Caches/pnpm'),
    browsers: process.env.PLAYWRIGHT_BROWSERS_PATH || join(home, 'Library/Caches/ms-playwright'),
    platform: process.platform,
    arch: process.arch,
    release: release(),
    cpu: cpus()[0].model,
    versions: {
      node: process.version,
      pnpm: probe(pnpm, '--version'),
      pnpmBinary: digest(readFileSync(pnpm)),
      npm: probe('npm', '--version'),
      git: probe('git', '--version'),
      layerfs: probe(layerfs, '--version'),
      layerfsBinary: digest(readFileSync(layerfs)),
      swift: probe('/usr/bin/swiftc', '--version'),
      daemon: digest(readFileSync(join(dirname(layerfs), 'layerfs-daemon'))),
      docker: probe(
        'docker',
        '-H',
        docker,
        'version',
        '--format',
        '{{.Client.Version}}/{{.Server.Version}}',
      ),
      image: probe('docker', '-H', docker, 'image', 'inspect', image, '--format', '{{.Id}}'),
    },
  }
  assert.equal(tools.platform, 'darwin')
  assert.equal(tools.cpu, 'Apple M4', '性能基准需要 Apple M4')
  assert.equal(tools.versions.pnpm, '11.25.0')
  assert.equal(tools.versions.layerfs, 'layerfs 2.0.1')
  assert.equal(tools.versions.image, image.split('@')[1])
  return tools
}

export function plan(snapshot, tools) {
  const { files, candidate, tests, policy } = snapshot
  return {
    version: 1,
    candidate,
    tests,
    policy,
    environment: hash(tools),
    tools,
    limits,
    live: { PINE_LAYERFS_LIVE: '1', PINE_WEB_RUNTIME_LIVE: '1', PINE_REQUIRE_LOOPBACK: '1' },
    lock: digest(files.get('pnpm-lock.yaml')),
    checks: checks([...files.keys()], tools),
  }
}

function copy(snapshot, cwd) {
  for (const [name, data] of snapshot.files) {
    const path = join(cwd, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data, { flag: 'wx', mode: 0o400 })
  }
}

function stage(spec, cwd, env, signal) {
  const [exe, ...args] = spec.command
  const start = Date.now()
  return new Promise((resolve) => {
    const child = spawn(exe, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let error,
      bytes = 0
    const stdout = [],
      stderr = []
    const stop = (message) => {
      if (error) return
      error = message
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          /* exit raced the timer */
        }
      }
    }
    const abort = () => stop('已中止')
    const timer = setTimeout(() => stop('超时'), spec.seconds * 1000)
    signal.addEventListener('abort', abort, { once: true })
    for (const [stream, log] of [
      [child.stdout, stdout],
      [child.stderr, stderr],
    ]) {
      stream.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > limits.logBytes) stop('日志超限')
        else log.push(chunk)
      })
    }
    child.on('error', (e) => stop(e.message))
    child.on('close', (code, term) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      const clean = (log) =>
        Buffer.concat(log)
          .toString()
          .replace(/#entry=[\w.-]+/g, '#entry=REDACTED')
      resolve({
        id: spec.id,
        start,
        ms: Date.now() - start,
        code,
        signal: term,
        error,
        stdout: clean(stdout),
        stderr: clean(stderr),
      })
    })
  })
}

function validate(spec, result, log) {
  assert.equal(result.id, spec.id)
  assert.ok(
    !result.error &&
      result.code === 0 &&
      result.signal === null &&
      result.ms >= 0 &&
      result.ms <= spec.seconds * 1000,
    result.error ?? spec.id + ' 执行失败',
  )
  assert.equal(result.log, digest(log), '日志摘要不符')
  return evidence(spec.id, JSON.parse(log).stdout)
}

export function review(report, expected, readLog) {
  assert.equal(report.status, 'passed')
  assert.equal(report.approval, hash(expected))
  assert.deepEqual(report.plan, expected)
  assert.equal(report.results.length, expected.checks.length, '验收项不完整')
  expected.checks.forEach((spec, i) => {
    const result = report.results[i]
    assert.deepEqual(result.evidence, validate(spec, result, readLog(spec.id)))
  })
}

async function run(snapshot, policy) {
  const base = realpathSync(mkdtempSync('/tmp/pine-gate-'))
  const cwd = join(base, 'source')
  const reportPath = join(base, 'report.json')
  const tools = policy.tools
  const env = {
    PATH: tools.PATH,
    HOME: join(base, 'home'),
    TMPDIR: join(base, 'tmp'),
    LANG: 'en_US.UTF-8',
    PINE_LAYERFS_BIN: tools.layerfs,
    ...policy.live,
    PLAYWRIGHT_BROWSERS_PATH: tools.browsers,
    DOCKER_HOST: tools.docker,
    NO_COLOR: '1',
  }
  const report = { plan: policy, approval: hash(policy), status: 'running', results: [] }
  function save() {
    const data = JSON.stringify(report, null, 2) + '\n'
    writeFileSync(reportPath + '.tmp', data, { flag: 'wx' })
    renameSync(reportPath + '.tmp', reportPath)
    return digest(data)
  }
  console.error('验收记录', reportPath)
  save()
  const abort = new AbortController()
  const stop = () => abort.abort()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    mkdirSync(env.HOME)
    mkdirSync(env.TMPDIR)
    copy(snapshot, cwd)
    for (const spec of policy.checks) {
      abort.signal.throwIfAborted()
      console.error('执行', spec.id)
      const { stdout, stderr, ...result } = await stage(spec, cwd, env, abort.signal)
      const log = JSON.stringify({ stdout, stderr })
      writeFileSync(join(base, spec.id + '.json'), log, { flag: 'wx' })
      result.log = digest(log)
      report.results.push(result)
      result.evidence = validate(spec, result, log)
      const pinned = capture(cwd, cwd)
      assert.equal(hash(plan(pinned, tools)), report.approval, '隔离副本的源码、测试或策略被改动')
      save()
    }
    abort.signal.throwIfAborted()
    assert.equal(hash(environment()), policy.environment, '运行环境发生变化')
    // Independently read back the sealed deliverable before issuing the
    // receipt. Offline log review alone does not authorize installation.
    const upgrade = report.results.find((result) => result.id === 'upgrade')
    verifyArtifact(join(base, 'artifact'), upgrade.evidence.artifact)
    report.status = 'passed'
    review(report, policy, (id) => readFileSync(join(base, id + '.json'), 'utf8'))
  } catch (error) {
    report.status = 'failed'
    report.error = error.message.slice(0, 500)
    process.exitCode = 1
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    const receipt = save()
    console.log(JSON.stringify({ report: reportPath, receipt, status: report.status, error: report.error }))
    // Never recursively remove directories which may contain a live mount or an interrupted operation.
  }
}

async function main() {
  process.umask(0o077)
  const [action, ...args] = process.argv.slice(2)
  const options =
    action === 'verify'
      ? {
          report: { type: 'string' },
          receipt: { type: 'string' },
          source: { type: 'string' },
          offline: { type: 'boolean' },
        }
      : { source: { type: 'string' }, approve: { type: 'string' } }
  const { values } = parseArgs({ options, args })
  if (action === 'verify') {
    const data = readFileSync(values.report)
    assert.equal(digest(data), values.receipt, '报告摘要不符')
    const report = JSON.parse(data)
    const expected = plan(
      capture(resolve(values.source ?? control)),
      values.offline ? report.plan.tools : environment(),
    )
    review(report, expected, (id) => readFileSync(join(dirname(values.report), id + '.json'), 'utf8'))
    console.log(
      JSON.stringify({
        status: report.status,
        candidate: expected.candidate,
        approval: report.approval,
        environmentChecked: !values.offline,
      }),
    )
    return
  }
  assert.ok(
    action === 'inspect' || action === 'run',
    '使用 inspect、run --approve 或 verify --report --receipt',
  )
  const snapshot = capture(resolve(values.source ?? control))
  const policy = plan(snapshot, environment())
  const approval = hash(policy)
  if (action === 'inspect') return console.log(JSON.stringify({ approval, ...policy }, null, 2))
  assert.equal(values.approve, approval, '需要人工核对本轮 inspect 摘要')
  await run(snapshot, policy)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
