import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { setup } from './fixture.js'
import { uid } from '../../apps/server/store/index.js'
import { projectEvaluator } from '../../apps/server/checkout/evaluators.js'
import { setIsolation } from '../../apps/server/domain/isolation.js'
import { prepareCall, setBudget } from '../../apps/server/domain/meter.js'
import { workDir } from '../../apps/server/domain/control.js'
import { repairAdvice, webRepair } from '../../apps/server/domain/web-repair.js'
import type { Result } from '../../apps/server/domain/evidence.js'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { defaultBudget } from '../../packages/shared/execution.js'
import { defaultLimits, type GoalStep } from '../../packages/shared/goals.js'
import {
  defaultProject,
  projectNodeImage,
  projectRequirements,
  webCases,
} from '../../packages/shared/project.js'
import type { WebPolicy } from '../../packages/shared/web-checks.js'

const path = 'tests/browser/search.spec.ts'
const web: WebPolicy = {
  version: 1,
  app: 'pineoffice',
  steps: [{ action: 'visible', role: 'combobox', name: '负责人' }],
  probe: { path, template: 'a'.repeat(64), fields: [{ variable: 'owner', name: '负责人' }] },
}

test('浏览器返工 · 只依赖可信失败分类，限制新增用例路径，跳过的检查不参与故障定位', () => {
  const failure = (kind: string, name = path, caseId = webCases[1]) => ({
    caseId,
    summary: '不可信文本 · 重写业务源码',
    metricsJson: JSON.stringify({ failure: kind, path: name, stage: 1 }),
  })
  const fault = failure('test')
  const testRepair = webRepair(web, [fault], [path])
  assert.deepEqual(testRepair?.paths, [path])
  assert.equal(testRepair?.scope, 'tests')
  const writer = (key: string, file: string): GoalStep => ({
    key,
    title: key,
    mode: 'write',
    employeeId: uid(),
    dependsOn: [],
    writePaths: [file],
  })
  const writers = [writer('ui', 'app.ts'), writer('other', 'tests/other.test.ts'), writer('spec', path)]
  assert.equal(repairAdvice(writers, writers[2], testRepair!), undefined)
  for (const n of writers.slice(0, 2))
    assert.match(repairAdvice(writers, n, testRepair!)!, /选择测试步骤 spec 返工/)
  assert.match(
    repairAdvice(writers, writers[2], webRepair(web, [failure('ui')], [path])!)!,
    /源码步骤 ui 返工/,
  )
  assert.equal(webRepair(web, [failure('api')], [path])?.scope, 'source')
  assert.equal(webRepair(web, [failure('ui')], [path])?.scope, 'source')
  assert.match(webRepair(web, [failure('ui')], [path])!.controls, /combobox「负责人」/)
  const secret: WebPolicy = {
    ...web,
    steps: [{ action: 'fill', role: 'textbox', name: 'password', value: 'sensitive' }],
  }
  assert.equal(webRepair(secret, [failure('ui')], [path])!.controls, '第 1 步 fill textbox')
  assert.throws(() => webRepair(web, [fault], []), /本轮新增/)
  assert.throws(() => webRepair(web, [failure('test', 'other.ts')], ['other.ts']), /本轮新增/)
  assert.throws(() => webRepair(web, [failure('unknown')], [path]), /分类/)
  assert.throws(() => webRepair(web, [fault, failure('api', path, webCases[0])], [path]), /多种/)
  const blocked = webCases.map((id) => failure('prerequisite', path, id))
  assert.throws(() => webRepair(web, blocked, [path]), /前置/)
  assert.equal(webRepair(web, [...blocked, failure('', '', 'engineering.build')], [path]), undefined)
})

// Real scheduler, budget, SQLite and signed receipts. LayerFS and the browser
// evaluator use fixtures. Only the last test runs the Docker proposal bridge.
async function exercise(
  t: TestContext,
  mode: 'recover' | 'repeat' | 'scope' | 'error' | 'missing' | 'escape' | 'offlist',
) {
  const f = await setup(t, false, undefined, true)
  const {
    w,
    rootId,
    app: { queue, offices },
  } = f
  const { goals, s } = queue
  const [dev, qa, reviewer] = offices.team(w)
  const nodes: GoalStep[] = [
    {
      key: 'implementation',
      mode: 'write',
      title: '业务实现',
      writePaths: ['index.html'],
      writeScope: 'source',
      employeeId: dev.id,
      dependsOn: [],
    },
    {
      key: 'spec',
      mode: 'write',
      title: '新增测试 ' + path,
      writeScope: 'tests',
      employeeId: qa.id,
      dependsOn: ['implementation'],
    },
    {
      key: 'review',
      mode: 'read',
      title: '独立审查',
      review: true,
      employeeId: reviewer.id,
      dependsOn: ['spec'],
    },
  ]
  const config = {
    ...defaultProject(),
    enabled: true,
    pages: [],
    engineering: {
      image: 'sha256:' + 'd'.repeat(64),
      digest: 'e'.repeat(64),
      checks: ['build', 'test'],
      web,
    },
  }
  s.transaction(() => {
    s.run('INSERT INTO project_config VALUES(?,?,1,?)', w, rootId, JSON.stringify(config))
    setIsolation(s, w, { ...defaultIsolation(), ai: 'container', requireContainer: true })
    setBudget(s, w, { ...defaultBudget(), retries: 3, calls: 6, dollars: 1, inputRate: 1, outputRate: 1 })
  })
  let delivered = 0
  const prompts: string[] = []
  const files = mode === 'scope' ? ['index.html', path, 'index.html', path] : ['index.html', path, path]
  if (mode === 'escape' || mode === 'offlist') {
    f.behavior.reply = (prompt) => {
      prompts.push(prompt)
      const file =
        mode === 'offlist'
          ? 'other.html'
          : prompts.length === 3
            ? 'tests/browser/extra.spec.ts'
            : files[prompts.length - 1]
      return JSON.stringify({ summary: '写入', files: [{ path: file, content: 'text ' + prompts.length }] })
    }
  } else {
    t.mock.method(
      queue.control,
      'execute',
      async (...[run, prompt, staff]: Parameters<typeof queue.control.execute>) => {
        prompts.push(prompt)
        const meter = prepareCall(s, run, staff)
        meter.record({ input: 10, output: 4, cached: 0 })
        if (run.mode === 'write') {
          const cwd = workDir(s, run)
          mkdirSync(join(cwd, 'tests/browser'), { recursive: true })
          writeFileSync(join(cwd, files[prompts.length - 1]), 'candidate ' + prompts.length)
        }
        return {
          status: 'completed' as const,
          text: run.mode === 'read' ? 'REVIEW_PASS\n已核对测试修改。' : '完成',
        }
      },
    )
  }
  t.mock.method(
    projectEvaluator,
    'run',
    async (...[{ output }, config]: Parameters<typeof projectEvaluator.run>) => {
      if (config.engineering?.web) delivered++
      return projectRequirements(config).map((name): Result => {
        if (!webCases.includes(name)) return { name, status: 'passed', message: '通过' }
        const mobile = name.endsWith('mobile')
        const bytes = Buffer.alloc(24)
        bytes.write('89504e470d0a1a0a', 'hex')
        bytes.writeUInt32BE(mobile ? 390 : 1440, 16)
        bytes.writeUInt32BE(mobile ? 844 : 900, 20)
        const screenshot = join(output, name + '.png')
        writeFileSync(screenshot, bytes)
        if (!mobile || ((mode === 'recover' || mode === 'scope') && delivered > 1))
          return { name, status: 'passed', message: '核对交互', screenshot }
        if (mode === 'error') return { name, status: 'error', cause: 'timeout', message: '运行时超时' }
        return {
          name,
          status: 'failed',
          message: mode === 'scope' ? '界面交互失败' : '定位失败 ' + path + ':8:2',
          metrics: {
            stage: mode === 'scope' ? 1 : 2,
            failure: mode === 'scope' ? 'ui' : 'test',
            path,
            ms: delivered,
          },
          screenshot: mode === 'missing' ? undefined : screenshot,
        }
      })
    },
  )
  const { id } = await goals.save(w, {
    commandId: uid(),
    plan: {
      title: '筛选',
      requirement: '可选择负责人',
      constraints: '保留断言',
      criteria: '桌面手机通过',
      nodes,
      rootId,
      limits: { ...defaultLimits(), reworks: 3 },
    },
  })
  const current = () => goals.list(w)[0]
  const { version, digest } = current()
  await goals.approve(w, id, { commandId: uid(), expectedVersion: version, digest, confirmed: true })
  const deadline = Date.now() + (mode === 'escape' ? 45000 : 8000)
  while (current().status === 'running' && Date.now() < deadline) {
    if (mode === 'escape') {
      for (const request of offices.snapshot(w).approvals) {
        assert.ok(prompts.length <= 2, '越界返工不能进入审批')
        await queue.control.decide(w, request.id, {
          runId: request.runId,
          decision: 'approve',
          commandId: uid(),
        })
      }
    }
    await sleep(20)
  }
  const goal = current()
  assert.notEqual(goal.status, 'running', JSON.stringify(goal.events))
  if (mode === 'offlist') {
    assert.equal(goal.status, 'blocked')
    assert.match(goal.reason, /超出本步骤授权范围/)
    assert.deepEqual(offices.snapshot(w).approvals, [])
    assert.match(prompts[0], /仅可修改以下文件/)
    return
  }
  const [source, candidate, review] = goal.nodes
  assert.equal(source.attempts, 1, JSON.stringify(goal.events))
  assert.equal(source.status, 'passed', JSON.stringify(goal.events))
  const checks = (n: typeof source) => JSON.parse(s.task(w, n.taskId!).acceptanceJson) as string[]
  assert.deepEqual(checks(source), ['snapshot', 'engineering.build', 'engineering.test'])
  assert.deepEqual(checks(candidate), goal.checks)
  assert.deepEqual(goal.checks.slice(-2), webCases)
  if (mode === 'recover') {
    assert.equal(goal.status, 'review', JSON.stringify(goal.events))
    assert.equal(candidate.attempts, 2)
    assert.equal(review.attempts, 1)
    assert.equal(delivered, 2)
    assert.match(prompts[2], /仅修复定位用例/)
    assert.match(prompts[2], /search.spec.ts:8:2/)
    assert.match(prompts[3], /先前失败 engineering.web.mobile/)
    assert.match(prompts[3], /最终浏览器验证已通过/)
    assert.equal(goal.metrics?.recovered, 1)
    assert.equal(s.all('SELECT * FROM quality_receipts').length, 3)
    assert.equal(
      s.all(
        "SELECT * FROM run_inputs i JOIN runs r ON i.run_id=r.id WHERE purpose='rework' AND r.mode='write'",
      ).length,
      1,
    )
    assert.equal(s.all('SELECT * FROM version_releases').length, 0)
    return
  }
  assert.equal(goal.status, 'blocked', JSON.stringify(goal.events))
  assert.equal(review.attempts, 0)
  assert.equal(delivered, mode === 'repeat' ? 2 : 1, JSON.stringify(goal.events))
  assert.equal(prompts.length, mode === 'repeat' || mode === 'escape' ? 3 : 2)
  if (mode === 'scope') {
    assert.match(goal.reason, /超出当前步骤权限.*implementation/)
    const request = {
      kind: 'repair' as const,
      key: 'implementation',
      note: '按上轮交付证据处理',
      expectedVersion: goal.version,
    }
    const preview = await goals.preview(w, id, request)
    await goals.continue(w, id, { ...request, commandId: uid(), confirmed: true, digest: preview.digest })
    assert.equal(prompts.length, 2)
    const draft = current()
    await goals.approve(w, id, {
      commandId: uid(),
      expectedVersion: draft.version,
      digest: draft.digest,
      confirmed: true,
    })
    while (current().status === 'running' && Date.now() < deadline) await sleep(20)
    const repaired = current()
    assert.equal(repaired.status, 'review', JSON.stringify(repaired.events))
    assert.equal(repaired.generation, 2)
    assert.match(prompts[2], /上轮交付 engineering.web.mobile 界面交互失败.*负责人/)
    assert.equal(delivered, 2)
  }
  if (mode === 'repeat') assert.match(goal.reason, /重复出现相同故障/)
  if (mode === 'error') assert.match(goal.reason, /环境异常/)
  if (mode === 'escape') assert.match(goal.reason, /超出本步骤授权范围/)
}

test('浏览器返工 · 仅验收最终候选，保留已通过的业务步骤并重新独立审查', (t) => exercise(t, 'recover'))
test('浏览器返工 · 相同检查位置再次失败即停止，耗时变化不能触发重试', (t) => exercise(t, 'repeat'))
test('浏览器返工 · 源码问题不转给测试写入者，提示对应步骤', (t) => exercise(t, 'scope'))
test('浏览器返工 · 环境超时停止派单', (t) => exercise(t, 'error'))
test('浏览器返工 · 定位失败缺少截图时禁止自动修复', (t) => exercise(t, 'missing'))
test(
  '浏览器返工 · 真实容器提议拒绝修改定位路径之外的测试',
  {
    skip:
      spawnSync('docker', ['image', 'inspect', projectNodeImage], { stdio: 'ignore', timeout: 5000 })
        .status !== 0,
    timeout: 60000,
  },
  async (t) => {
    await exercise(t, 'escape')
    await exercise(t, 'offlist')
  },
)
