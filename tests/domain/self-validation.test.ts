import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { capture, plan, review } = await import(
  new URL('../../scripts/self-validation.mjs', import.meta.url).href
)
const { evidence, hash, digest } = await import(
  new URL('../../scripts/self-policy.mjs', import.meta.url).href
)

test('人工门禁 · 候选不能替换控制端测试、命令和阈值，文件变化需要重新批准', (t) => {
  const copy = mkdtempSync(join(tmpdir(), 'pine-policy-'))
  t.after(() => rmSync(copy, { recursive: true, force: true }))
  const trusted = capture(root)
  for (const [name, data] of trusted.files) {
    const path = join(copy, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
  for (const name of [
    'tests/workspace/goals.test.ts',
    'tests/workspace/learning.test.ts',
    'tests/workspace/goals-restart.test.ts',
    'tests/http/emergency.test.ts',
    'tests/domain/upgrade-artifact.test.ts',
    'tests/domain/upgrade-router.test.ts',
    'tests/domain/upgrade-data.test.ts',
    'tests/domain/upgrade-control.test.ts',
    'tests/http/managed.test.ts',
    'tests/browser/goals.spec.ts',
    'tests/browser/learning.spec.ts',
  ]) {
    rmSync(join(copy, name))
    assert.throws(() => capture(root, copy), /缺少控制端测试/)
    writeFileSync(join(copy, name), trusted.files.get(name))
  }
  for (const name of [
    'runtime-deps',
    'upgrade',
    'upgrade-artifact',
    'upgrade-router',
    'upgrade-data',
    'upgrade-process',
    'upgrade-control',
    'upgrade-learning',
    'upgrade-smoke',
  ]) {
    const path = 'scripts/' + name + '.mjs'
    assert.ok(trusted.files.has(path))
    writeFileSync(join(copy, path), 'throw new Error()')
  }
  writeFileSync(join(copy, 'scripts/self-policy.mjs'), 'throw new Error()')
  writeFileSync(join(copy, 'tests/browser/playwright.config.ts'), 'export default {testMatch:"nothing"}')
  writeFileSync(join(copy, 'tests/domain/injected.test.ts'), 'throw new Error()')
  const tools = { node: 'node', pnpm: 'pnpm', store: 'local', cache: 'local' }
  const baseline = plan(trusted, tools)
  assert.equal(baseline.checks.length, 12)
  assert.deepEqual(baseline.checks.at(-1), {
    id: 'upgrade',
    seconds: 180,
    command: ['node', '--max-old-space-size=4096', 'scripts/upgrade-smoke.mjs'],
  })
  const snapshot = capture(copy)
  assert.deepEqual(plan(snapshot, tools), baseline)
  const entry = join(copy, 'apps/server/main.ts')
  writeFileSync(entry, '')
  assert.notEqual(hash(plan(capture(copy), tools)), hash(baseline))
  assert.ok(snapshot.files.get('apps/server/main.ts').length > 0)
  assert.notEqual(hash(plan(snapshot, { ...tools, node: 'other' })), hash(baseline))
  writeFileSync(join(copy, 'apps/web/vite.config.js'), 'throw new Error()')
  assert.throws(() => capture(copy), /配置/)
  rmSync(join(copy, 'apps/web/vite.config.js'))
  symlinkSync(entry, join(copy, 'apps/web/escape.ts'))
  assert.throws(() => capture(copy), /普通文件/)
  rmSync(join(copy, 'apps/web/escape.ts'))
  writeFileSync(join(copy, 'package.json'), '{"scripts":{"postinstall":"bad"}}')
  assert.throws(() => capture(copy), /审核/)
})

test('人工门禁 · 退出码零也要核验 TAP 计划、计数、真实挂载和中断证据', () => {
  const names = [
    '真实挂载、提交、卸载、导出和发布',
    '真实挂载 · 服务写入后中断',
    '真实挂载 · 发布成功后丢失响应',
    '真实存储 · 仅恢复 SQLite',
    '真实挂载 · 解决冲突后保留独立集成版本',
    '真实挂载 · 完整还原已发布的集成',
    '真实存储 · v11 备份还原抗中断和篡改',
    '真实存储 · 空分支审批、删除与结果核对',
    '真实挂载 · 主分支已前进但发布回执尚未落库时服务中断',
    '真实挂载 · 独立集成版本封存后服务中断',
    '真实挂载 · 版本化目标并行交付、固定输入集成、独立复验与人工完成',
    '目标 · 草稿无副作用、拒绝环/缺失依赖/跨办公室',
    '目标 · 预算耗尽和未回报用量阻断下游 · unknown',
    '目标 · 撤销授权后隔离迟到答复 · deadline',
    '目标 · 撤销授权后隔离迟到答复 · emergency',
    '目标 · 明确页面失败按项目重试上限返工，保留每轮证据 · 1',
    '研发目标 · 排队事务提交后进程中断，重启只执行一次',
    '研发目标 · 模型接单后进程中断，重启保留未知结果并阻断重放',
    '研发目标 · 同一工作室只允许一个进程推进已授权计划',
    '快照恢复在预约和重启时都检查紧急停止',
    '快照恢复拒绝回退计费清单和项目预算',
    '真实挂载 · 策略试用保留完整检查、独立采纳、退化自动回退',
    '策略改进 · 时间留出拒绝退化或没有收益',
    '策略改进 · 返工去重、凭证篡改、并发审批与紧急停止',
    '策略改进 · 授权过期、配置漂移、重启均不重放',
    '策略改进 · 仅本机所有者可操作，拒绝越权或注入门禁',
    '策略改进 · 远程入口不提供策略历史和审批',
    '策略改进 · 试用中撤回保留已开工验证',
    '策略改进 · 不追溯已派单任务，限次耗尽且无改善不能采纳',
    '策略改进 · 暂停交接时取消目标也会关闭待核对试用',
    '策略改进 · 试用与采纳后复核固定证据，替换报告立即回退',
    '快照恢复拒绝回退策略审计，试用与采用期间禁止备份',
    '离线备份拒绝仍在试用或采用的策略',
  ]
  const full = [
    ...names,
    '旧版升级前备份可独立读回',
    '升级中遇到表结构冲突',
    '真实 npm 离线缓存',
    '非 root Docker',
    '模型容器任务从 HTTP 派发到验收',
    'v12 正常升级保留旧库、Git 工作室和已用预算',
    '全局停止只允许本机所有者操作',
    '审批、排队和模型在提交停止事务后一并撤销',
    '远程所有者不能读取或更改紧急停止',
    '遗留 Git 操作要逐次确认数量',
    '升级制品 · 离线固定依赖和目录摘要',
    '升级制品 · 拒绝锁漂移、链接、越界文件和写入已有位置',
    '升级制品 · 并发安装只有一个写入者',
    '升级入口 · 拒绝跨站、越权和路径旁路',
    '升级入口 · 暂停立即拒绝新流量，旧写入排空后才能切换，延迟请求不跨代',
    '升级入口 · 重定向、响应异常或丢失回执均不重放写入',
    '升级入口 · 拒绝协议切换并对停滞的上游响应限时排空',
    '升级数据 · v12 离线副本升级后兼容交接，原库不变，未知版本和结构拒绝切换',
    '升级数据 · 使用与受管实例相同的独占锁，交接前后核对身份和所有行',
    '升级数据 · 在途、未知、定时、研发目标、未关闭租约和紧急停止均阻止交接',
    '升级数据 · 未授权目录、待还原、SQLite 侧文件链接和外键损坏拒绝切换',
    '升级控制 · 单写者、代次、命令重放与停机核对',
    '升级控制 · 回滚学习按时间留出验证，拒绝重复版本和不完整历史',
    '升级控制 · 观察试用绑定候选、时限、代次并只生效一次',
    '升级数据 · 普通 v13 保留紧急停止与历史，升级 v14 后拒绝受管交接',
    '人工门禁 · 升级必须具有不同制品和完整且唯一的恢复凭证',
    '受管实例 · 仅允许隔离空办公室，排空期间拒绝新增写入',
    '受管实例 · 旧库、业务数据目录和待还原状态不得自动接管',
    '受管实例 · 旧排队、未知运行、预览、定时任务和挂载现场不重放',
    '受管实例 · 真实 LayerFS 子进程交接排空、独占和父进程断开',
  ]
  function tap(count: number, titles: string[]) {
    const cases = Array.from(
      { length: count },
      (_, i) => 'ok ' + (i + 1) + ' - ' + (titles[i] ?? 'test ' + i),
    )
    return [
      ...cases,
      '1..' + count,
      '# tests ' + count,
      '# suites 0',
      '# pass ' + count,
      '# fail 0',
      '# cancelled 0',
      '# skipped 0',
      '# todo 0',
      '# duration_ms 20',
    ].join('\n')
  }
  for (const [suite, count, titles] of [
    ['without-git', 95, names],
    ['node', 289, full],
  ] as const) {
    const log = tap(count, titles)
    assert.deepEqual(evidence(suite, log), { passed: count })
    for (const altered of [
      log.slice(0, -20),
      log.replace('skipped 0', 'skipped 1'),
      log.replace('1..' + count, '1..19'),
      tap(count - 1, titles),
      ...titles.map((title) => log.replace(title, '替身')),
    ])
      assert.throws(() => evidence(suite, altered))
  }
})

test('人工门禁 · 浏览器仅接受双端完整通过，性能报告必须匹配基准与阈值', () => {
  const tests = Array.from({ length: 44 }, (_, i) => ({
    projectName: i < 35 ? 'desktop' : 'mobile',
    expectedStatus: 'passed',
    status: 'expected',
    results: [{ status: 'passed' }],
  }))
  const titles = [
    'LayerFS · 授权项目在独立挂载中交付',
    'LayerFS · 冲突预览与人工选择',
    'LayerFS · 研发目标重新规划、授权、自动返工与人工复核',
    'LayerFS · 策略改进离线评测、人工试用与撤回',
  ]
  titles[35] = 'Git 兼容 · 移动端紧急停止、刷新后仍锁定和人工解除 @no-webgl'
  const browser = () =>
    evidence(
      'browser',
      JSON.stringify({
        suites: [
          { specs: tests.map((test, i) => ({ title: titles[i] ?? 'test' + i, ok: true, tests: [test] })) },
        ],
        errors: [],
        stats: { expected: tests.length, skipped: 0, unexpected: 0, flaky: 0 },
      }),
    )
  assert.deepEqual(browser(), { desktop: 35, mobile: 9 })
  tests[0].results[0].status = 'skipped'
  assert.throws(browser)
  tests[0].results[0].status = 'passed'
  for (const index of [0, 1, 2, 3, 35]) {
    const title = titles[index]
    titles[index] = '未测试'
    assert.throws(browser)
    titles[index] = title
  }
  // Keep both device counts intact while swapping the newly required flows.
  ;[titles[2], titles[35]] = [titles[35], titles[2]]
  assert.throws(browser)
  ;[titles[2], titles[35]] = [titles[35], titles[2]]
  tests.pop()
  assert.throws(browser)
  tests.forEach((t) => (t.projectName = 'desktop'))
  assert.throws(browser)
  const sample = {
    platform: 'darwin',
    cpu: 'Apple M4',
    gpu: 'Apple',
    scope: 'isolated',
    viewport: [1440, 900],
    chromium: '148',
    view: 'walk',
    employees: 3,
    elapsedSeconds: 60,
    p95Ms: 40,
  }
  assert.deepEqual(evidence('performance', JSON.stringify(sample)), sample)
  for (const change of [{ elapsedSeconds: 58 }, { cpu: 'different' }, { p95Ms: 40.1 }, { p95Ms: null }]) {
    assert.throws(() => evidence('performance', JSON.stringify({ ...sample, ...change })))
  }
})

test('人工门禁 · 离线复核拒绝遗漏、替换、超时、中止及日志篡改', () => {
  const expected = {
    checks: [
      { id: 'types', seconds: 1 },
      { id: 'server', seconds: 1 },
    ],
  }
  const log = JSON.stringify({ stdout: '', stderr: '' })
  const results = expected.checks.map(({ id }) => ({
    id,
    code: 0,
    signal: null,
    ms: 100,
    log: digest(log),
    evidence: {},
  }))
  const report = { plan: expected, approval: hash(expected), status: 'passed', results }
  review(report, expected, () => log)
  assert.throws(() => review(report, { ...expected, candidate: 'other' }, () => log))
  assert.throws(() => review(report, { ...expected, environment: 'other' }, () => log))
  assert.throws(() => review(report, expected, () => log + ' '))
  for (const change of [
    { approval: 'other' },
    { status: 'running' },
    { results: results.slice(1) },
    { results: [results[0], results[0]] },
    ...[
      { code: 1 },
      { ms: 1001 },
      { signal: 'SIGKILL' },
      { error: '超时' },
      { evidence: { invented: true } },
    ].map((fault) => ({ results: [{ ...results[0], ...fault }, results[1]] })),
  ])
    assert.throws(() => review({ ...report, ...change }, expected, () => log))
})

test('人工门禁 · 升级必须具有不同制品和完整且唯一的恢复凭证', () => {
  const proof = {
    artifact: 'a'.repeat(64),
    baseline: 'b'.repeat(64),
    schema: 13,
    isolated: true,
    denyMigration: true,
    exclusive: true,
    rollback: true,
    observationTrial: true,
    retainedWrites: true,
    stable: true,
    recovered: true,
  }
  const line = JSON.stringify(proof)
  assert.deepEqual(evidence('upgrade', line + '\n'), proof)
  for (const change of [
    { artifact: proof.baseline },
    { baseline: 'not a digest' },
    { artifact: proof.artifact.toUpperCase() },
    { schema: 14 },
    { extra: true },
    ...Object.keys(proof).map((key) => ({ [key]: undefined })),
    ...Object.entries(proof)
      .filter(([, value]) => value === true)
      .map(([key]) => ({ [key]: false })),
  ])
    assert.throws(() => evidence('upgrade', JSON.stringify({ ...proof, ...change })))
  for (const extra of [
    line + '\n' + line,
    line + '\n\n',
    JSON.stringify(proof, null, 2),
    '{"stable":false,' + line.slice(1),
  ])
    assert.throws(() => evidence('upgrade', extra))
})
