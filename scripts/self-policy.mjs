// Trusted checkout only. There is no project-supplied command, reporter, skip list or threshold.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const digest = (data) => createHash('sha256').update(data).digest('hex')
export const hash = (object) => digest(JSON.stringify(object))
export const limits = { logBytes: 8 << 20, sourceBytes: 32 << 20, files: 2000, oldSpaceMiB: 4096 }
export const image = 'node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f'

export function checks(files, tools) {
  const suites = files.filter((file) => /^tests\/[^/]+\/[^/]+\.test\.ts$/.test(file))
  const workspace = suites.filter((file) => file.startsWith('tests/workspace/'))
  const node = (id, seconds, ...args) => ({
    id,
    seconds,
    command: [tools.node, '--max-old-space-size=' + limits.oldSpaceMiB, ...args],
  })
  const test = ['--test', '--test-concurrency=4', '--test-reporter=tap']
  const tsc = 'node_modules/typescript/bin/tsc'
  return [
    {
      id: 'dependencies',
      seconds: 120,
      command: [
        tools.pnpm,
        'install',
        '--frozen-lockfile',
        '--offline',
        '--ignore-scripts',
        '--package-import-method=copy',
        '--store-dir',
        tools.store,
        '--cache-dir',
        tools.cache,
      ],
    },
    node('types', 120, tsc, '-p', 'tsconfig.json', '--noEmit'),
    node('server', 120, tsc, '-p', 'tsconfig.server.json'),
    node('web', 120, 'node_modules/vite/bin/vite.js', 'build', 'apps/web', '--outDir', '../../dist/web'),
    node(
      'node',
      600,
      '--import',
      'tsx',
      ...test,
      'bridge.test.mjs',
      'docs/contracts/schema.test.mjs',
      ...suites,
    ),
    // The Git import compatibility test runs in the complete suite above.
    node(
      'without-git',
      420,
      '--import',
      'tsx',
      '--import',
      './tests/workspace/without-git.mjs',
      ...test,
      '--test-skip-pattern=普通目录拒绝隐含',
      ...workspace,
    ),
    node(
      'browser',
      900,
      'node_modules/@playwright/test/cli.js',
      'test',
      '-c',
      'tests/browser/playwright.config.ts',
      '--reporter=json',
    ),
    node('scene', 120, 'tests/scene/browser.mjs'),
    node('portraits', 120, 'tests/scene/portraits.mjs'),
    node('performance', 150, 'tests/scene/perf.mjs'),
    node('recovery', 150, 'scripts/self-smoke.mjs'),
    node('upgrade', 180, 'scripts/upgrade-smoke.mjs'),
  ]
}

function tap(id, output) {
  const match = output
    .trim()
    .match(
      /\n1\.\.(\d+)\n# tests (\d+)\n# suites 0\n# pass (\d+)\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms [\d.]+$/,
    )
  assert.ok(match && match[2] === match[3], 'TAP 不完整或含未通过的测试')
  const names = [...output.matchAll(/^ok (\d+) - (.+)$/gm)]
  const count = Number(match[2])
  assert.ok(
    count >= (id === 'node' ? 289 : 95) &&
      names.length === Number(match[1]) &&
      count === output.match(/^ *ok \d+ - /gm)?.length,
    '缺少测试',
  )
  assert.ok(names.every((m, i) => Number(m[1]) === i + 1 && !/ # (SKIP|TODO)/.test(m[2])))
  const markers = [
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
  if (id === 'node')
    markers.push(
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
    )
  for (const marker of markers)
    assert.ok(
      names.some((m) => m[2].includes(marker)),
      '缺少验收证据 ' + marker,
    )
  return { passed: count }
}

function playwright(output) {
  const report = JSON.parse(output)
  const counts = { desktop: 0, mobile: 0 }
  const required = new Map([
    ['LayerFS · 冲突预览与人工选择', 'desktop'],
    ['LayerFS · 授权项目在独立挂载中交付', 'desktop'],
    ['LayerFS · 研发目标重新规划、授权、自动返工与人工复核', 'desktop'],
    ['LayerFS · 策略改进离线评测、人工试用与撤回', 'desktop'],
    ['Git 兼容 · 移动端紧急停止、刷新后仍锁定和人工解除', 'mobile'],
  ])
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) {
      assert.ok(spec.ok && spec.tests.length)
      for (const test of spec.tests) {
        assert.ok(Object.hasOwn(counts, test.projectName))
        assert.ok(
          test.status === 'expected' &&
            test.expectedStatus === 'passed' &&
            test.results.length === 1 &&
            test.results[0].status === 'passed',
          '浏览器检查未通过、跳过或重跑',
        )
        for (const [title, project] of required)
          if (test.projectName === project && spec.title.startsWith(title)) required.delete(title)
        counts[test.projectName]++
      }
    }
    for (const child of suite.suites ?? []) visit(child)
  }
  visit(report)
  const { expected, skipped, unexpected, flaky } = report.stats
  assert.ok(!report.errors.length && skipped === 0 && unexpected === 0 && flaky === 0)
  assert.ok(
    required.size === 0 &&
      counts.desktop >= 35 &&
      counts.mobile >= 9 &&
      expected === counts.desktop + counts.mobile,
  )
  return counts
}

// Validate actual evidence, both on capture and on offline review. An exit code alone is insufficient.
export function evidence(id, stdout) {
  switch (id) {
    case 'node':
    case 'without-git':
      return tap(id, stdout)
    case 'browser':
      return playwright(stdout)
    case 'upgrade': {
      const result = JSON.parse(stdout)
      // Reject extra output, duplicate keys, and multiline reports.
      const line = JSON.stringify(result)
      assert.ok(stdout === line || stdout === line + '\n', '升级演练只接受单行 JSON')
      const { artifact, baseline } = result
      for (const value of [artifact, baseline]) assert.match(value, /^[a-f0-9]{64}$/)
      assert.notEqual(artifact, baseline, '升级演练须使用不同制品')
      assert.deepEqual(result, {
        artifact,
        baseline,
        schema: 13,
        isolated: true,
        denyMigration: true,
        exclusive: true,
        rollback: true,
        observationTrial: true,
        retainedWrites: true,
        stable: true,
        recovered: true,
      })
      return result
    }
    case 'performance': {
      const result = JSON.parse(stdout)
      assert.ok(result.scope === 'isolated' && result.platform === 'darwin' && result.cpu === 'Apple M4')
      assert.deepEqual(result.viewport, [1440, 900])
      assert.ok(
        result.chromium &&
          result.gpu &&
          result.gpu !== 'unknown' &&
          result.view === 'walk' &&
          result.employees === 3,
      )
      assert.ok(Number.isFinite(result.elapsedSeconds) && result.elapsedSeconds >= 59)
      assert.ok(
        Number.isFinite(result.p95Ms) && result.p95Ms > 0 && result.p95Ms <= 40,
        'P95 超出 40 ms 帧预算',
      )
      return result
    }
    case 'scene':
      assert.match(
        stdout,
        /3D interaction, keyboard, touch, effects, roster, reduced motion and fallback checks passed\./,
      )
      break
    case 'portraits':
      assert.match(stdout, /All six transparent portraits match the current rigs\./)
      break
    case 'recovery':
      assert.match(
        stdout,
        /Isolated LayerFS readiness, local client cutover, crash rollback and restart passed\./,
      )
      break
    case 'dependencies':
      assert.match(stdout, /Done in .+ using pnpm v11\.25\.0/)
      break
    case 'web':
      assert.match(stdout, /built in /)
      break
    case 'types':
    case 'server':
      break
    default:
      throw new Error('未知验收项')
  }
  return {}
}
