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
    count >= (id === 'node' ? 343 : 137) &&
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
    '首次写入核对固定主版本，挂载异常不启动模型',
    '保存回执丢失阻断定时和手工写入、发布与紧急解除',
    '人工核对拒绝挂载、残余文件、过期观察与竞争关闭',
    '离线归档逐份核对结案回执、租约和私有分支',
    '较早排队的写任务在前一租约保留后不启动模型',
    '租约结案独立复核集成版本与最终候选',
    '工作区人工核对仅限本机所有者，紧急停止下可核对、不可建项目',
    '选择文件夹期间紧急停止，不导入或追加项目授权',
    '真实挂载 · 丢失保存回执后核对私有分支、关闭租约和离线复查',
    '终态运行仍在卸载时不发布',
    '紧急停止阻断登记和恢复授权',
    '远程所有者不能读取租约核对回执',
    '目录删除与子项修改冲突，调换来源和换基线',
    '目录被文件替换与子项修改冲突，调换来源和换基线',
    '目标 · 暂停派单期间仍核对异常并中断同代并行工作 · unknown',
    '目标 · 暂停时保留正常答复',
    '快照不能抹去中断的 Git 操作',
    '自建项目降为只读或移除后，旧快照不能恢复授权',
    '快照保留工作区人工核对的命令回执',
    '自建项目 read 后在紧急停止期间核对正式版本',
    '重新授权先核对归属与路径，错选不导入',
    '自建项目仅本机所有者显式恢复写入',
    '只读副本正常释放，中断丢失回执后跨重启保全',
    '发现旧库验证副本，转存后事务中断只补记回执',
    '首次导入丢失外部回执',
    '只读执行器额外写入未登记内容时保留现场',
    '协作者与远程所有者无权转存副本',
    '项目创建前中断，未决意图阻断备份',
    '恢复快照不能放松页面验收或容器要求',
    '快照保护配置、授权、核账和导出副本',
    '目标 · 待复核只读工单允许调整优先级',
    '目标 · 关联交付先完成目标再允许发布',
    '目标 · 账单补齐未回报用量只影响累计',
    '协作审查绑定完整候选，只读调用迟到后标注旧修订',
    '历史分页按事件游标同步，三千条长答复',
    '增量替换同一工单的修订证据',
    '自建项目 detach 后在紧急停止期间人工裁决',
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
      '本机所有者核账 · 后设单价不回填',
      '升级控制 · 首次试开中断保留原现场',
      '升级控制 · 旧日志仅有未确认写入总数',
      '升级数据 · 核对时拒绝命令摘要',
      '升级入口 · 旧 v13 的大列表分页与共享续期',
      '受管实例 · 六千办公室只探测摘要',
      '受管实例 · 转发意图先落盘',
      '升级控制 · 回滚学习按时间留出验证，拒绝重复版本和不完整历史',
      '升级控制 · 观察试用绑定候选、时限、代次并只生效一次',
      '升级数据 · 普通 v13 保留紧急停止与历史，升级 v14 后拒绝受管交接',
      '人工门禁 · 升级必须具有不同制品和完整且唯一的恢复凭证',
      '受管实例 · 仅允许隔离空办公室，排空期间拒绝新增写入',
      '受管实例 · 旧库、业务数据目录和待还原状态不得自动接管',
      '受管实例 · 旧排队、未知运行、预览、定时任务和挂载现场不重放',
      '受管实例 · 真实 LayerFS 子进程交接排空、独占和父进程断开',
      '受管实例 · 会话隔离与普通会话期限',
      '受管实例 · 跨过十二小时的探测和路由共享续期',
      '受管实例 · 续期失败关闭访问且不重放写入',
      '受管实例 · 旧 v13 登录在原期限内可用，不能绕过续期',
      'Git 分支已创建但完成事务中断，重启拒绝旧快照并保留未确认回执',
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
    ['LayerFS · 版本中心核对丢失卸载回执的工作区', 'desktop'],
    ['LayerFS · 授权项目在独立挂载中交付', 'desktop'],
    ['LayerFS · 研发目标重新规划、授权、自动返工与人工复核', 'desktop'],
    ['LayerFS · 策略改进离线评测、人工试用与撤回', 'desktop'],
    ['分页打开历史工单，按需加载完整答复', 'desktop'],
    ['跨越事件窗口重建看板时保留未保存的编辑', 'desktop'],
    ['版本中心在目标待复核时保留下载', 'desktop'],
    ['本机所有者核对历史导入、自建项目写授权与验证副本', 'mobile'],
    ['协作审查标明候选和运行，按账单核对缺失用量', 'mobile'],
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
      counts.desktop >= 39 &&
      counts.mobile >= 11 &&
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
