import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page, type Locator } from '@playwright/test'
import { createApp } from '../../apps/server/http/app.js'
import {
  defaultLimits,
  type Goal,
  type GoalPlan,
  type GoalReference,
  type GoalStep,
  type ContinuationPreview,
  type GoalContinuation,
} from '../../packages/shared/goals.js'
import { fixture } from '../workspace/fixture.js'
import { webCases } from '../../packages/shared/project.js'

const button = (where: Page | Locator, name: string) => where.getByRole('button', { name, exact: true })
const digest = 'a'.repeat(64)
const proof = 'b'.repeat(64)

function sample(rootId: string, [a, b, c]: string[], title: string, status: Goal['status']): Goal {
  const steps: GoalStep[] = [
    {
      key: 'source',
      title: '实现目录分页',
      mode: 'write',
      writeScope: 'source',
      employeeId: a,
      dependsOn: [],
    },
    {
      key: 'test',
      title: '补充分页测试',
      mode: 'write',
      writeScope: 'tests',
      employeeId: b,
      dependsOn: [],
    },
    { key: 'merge', title: '集成两份结果', mode: 'write', employeeId: a, dependsOn: ['source', 'test'] },
    {
      key: 'review',
      title: '复核分页行为',
      mode: 'read',
      review: true,
      employeeId: c,
      dependsOn: ['merge'],
    },
  ]
  const now = Date.now()
  const blocked = status === 'blocked'
  return {
    id: randomUUID(),
    generation: 1,
    version: 8,
    status,
    digest,
    plan: {
      rootId,
      title,
      requirement: '为目录添加分页',
      criteria: '不遗漏末页项目',
      constraints: '保留现有快捷键',
      limits: defaultLimits(),
      nodes: steps,
    },
    engineering: { image: 'sha256:' + proof, digest, checks: ['build', 'test'] },
    base: '32' + digest,
    checks: ['snapshot', 'engineering.build', 'engineering.test'],
    approvedAt: now - 85000,
    expiresAt: now + 100000,
    createdAt: now - 100000,
    updatedAt: now,
    usage: {
      attempts: blocked ? 2 : 5,
      calls: blocked ? 2 : 5,
      tokens: blocked ? 420 : 2240,
      dollars: 0.1,
      unknown: 0,
    },
    metrics: blocked
      ? { members: 2, writes: 2, firstPass: 1, reworks: 0, recovered: 0, approvals: 2, elapsedMs: 20000 }
      : { members: 3, writes: 3, firstPass: 2, reworks: 1, recovered: 1, approvals: 4, elapsedMs: 85000 },
    history: [],
    events: [],
    reason: blocked ? '分页测试未通过' : '',
    nodes: steps.map((n, i) => {
      const waiting = blocked && i > 1
      const failed = blocked && i === 1
      return {
        ...n,
        status: waiting ? 'waiting' : failed ? 'blocked' : 'passed',
        attempts: waiting ? 0 : 1,
        taskId: waiting ? null : randomUUID(),
        runId: waiting ? null : randomUUID(),
        revisionId: waiting || n.review ? null : randomUUID(),
        outputDigest: waiting ? null : digest,
        reason: failed ? '末页断言失败' : '',
        delivery: n.key === 'merge',
      }
    }),
  }
}

function nextPlan(source: Goal, kind: GoalContinuation['kind'], note: string): ContinuationPreview {
  const ref = (key: string): GoalReference => {
    const n = source.nodes.find((n) => n.key === key)!
    return { key, runId: n.runId!, taskId: n.taskId!, revisionId: n.revisionId, digest: n.outputDigest! }
  }
  const repair = kind === 'repair'
  const plan: GoalPlan = {
    ...source.plan,
    nodes: repair
      ? source.plan.nodes
      : source.plan.nodes
          .slice(2)
          .map((n) => (n.key === 'merge' ? { ...n, title: '基于交付实现追加要求', dependsOn: [] } : n)),
    continuation: {
      kind,
      note,
      generation: source.generation,
      digest: source.digest,
      ...(repair ? { key: 'test' } : {}),
      retained: repair ? [ref('source')] : [],
      seeds: [ref(repair ? 'test' : 'merge')],
    },
  }
  return { plan, digest: proof }
}

// Real browser and logged-in owner. Intercept only the goal endpoints so
// both prior outcomes can be inspected without starting a model or Docker.
async function studio(
  page: Page,
  exercise: (
    dialog: Locator,
    commands: Record<string, unknown>[],
    pause: (lock: boolean) => void,
    changeRound: (status: 'running' | 'blocked' | 'review') => void,
  ) => Promise<void>,
  prepare?: (w: string, review: Goal) => Promise<void>,
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-goal-round-ui-')))
  const root = join(dir, 'source')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await mkdir(root)
    await writeFile(join(root, 'index.html'), '<h1>目录</h1>')
    const app = await createApp({
      data: join(dir, 'studio'),
      web: resolve(process.env.PINE_LAYERFS_TEST_WEB || 'dist/web'),
      storage: 'layerfs',
      grants: [{ path: root, write: true }],
      layerCall: fixture(dir).call,
      codex: false,
    })
    try {
      const o = app.offices
      const rootId = o.lobby().available[0].id
      const w = o.store.transaction(() => o.create('研发室', [rootId])).id
      const people = o.team(w).map((p) => p.id)
      const prior = sample(rootId, people, '按范围修复', 'blocked')
      const completed = sample(rootId, people, '交付后继续', 'completed')
      const review = sample(rootId, people, '等待复核', 'review')
      await prepare?.(w, review)
      const solo = sample(rootId, people, '单人执行中', 'running')
      solo.metrics = {
        members: 1,
        approvals: 1,
        writes: 1,
        firstPass: 1,
        reworks: 0,
        recovered: 0,
        elapsedMs: 4800,
      }
      solo.usage = { attempts: 1, calls: 1, tokens: 301, dollars: 0.01, unknown: 0 }
      const goals = [prior, completed, review, solo]
      const commands: Record<string, unknown>[] = []
      const path = '/api/workspaces/' + w + '/goals'
      await page.route(new RegExp(path + '(/.*)?$'), async (route) => {
        const request = route.request()
        const action = new URL(request.url()).pathname.slice(path.length)
        if (request.method() === 'GET' && !action) return route.fulfill({ json: goals })
        const body = request.postDataJSON()
        commands.push({ action, ...body })
        const goal = goals.find((g) => action.startsWith('/' + g.id + '/'))
        if (goal && body.expectedVersion === goal.version && action.endsWith('/replan')) {
          const { limits, ...fixed } = goal.plan
          const { limits: proposed, ...updated } = body.plan
          if (JSON.stringify(fixed) !== JSON.stringify(updated))
            return route.fulfill({ status: 409, json: { message: '仅允许修改预算' } })
          goal.history.unshift(structuredClone(goal))
          goal.generation++
          goal.version++
          goal.plan = { ...goal.plan, limits: proposed }
          return route.fulfill({ json: { id: goal.id } })
        }
        if (
          goal &&
          body.expectedVersion === goal.version &&
          (body.kind === 'repair' || body.kind === 'extend')
        ) {
          const { plan, digest } = nextPlan(goal, body.kind, body.note)
          if (action.endsWith('/continue/preview')) return route.fulfill({ json: { plan, digest } })
          if (action.endsWith('/continue') && body.confirmed && body.digest === digest) {
            const old = structuredClone(goal)
            goal.history.unshift(old)
            goal.generation++
            goal.version++
            goal.status = 'draft'
            goal.reason = ''
            goal.plan = plan
            goal.nodes = plan.nodes.map((n) => ({
              ...n,
              delivery: n.key === 'merge',
              attempts: 0,
              status: 'waiting',
              reason: '',
              taskId: null,
              runId: null,
              revisionId: null,
              outputDigest: null,
            }))
            goal.approvedAt = null
            goal.expiresAt = null
            goal.metrics = undefined
            goal.usage = { attempts: 0, calls: 0, tokens: 0, dollars: 0, unknown: 0 }
            return route.fulfill({ json: { id: goal.id } })
          }
        }
        await route.fulfill({ status: 409, json: { message: '需要重新核对来源' } })
      })
      const origin = await app.api.listen({ host: '127.0.0.1', port: 0 })
      await page.addInitScript((workspace) => sessionStorage.setItem('pine.office', workspace), w)
      await page.goto(origin + '/#entry=' + app.ticket).catch(() => {
        throw Error('无法打开测试入口')
      })
      const d = page.getByRole('dialog')
      await button(page, '项目中心').click()
      await button(d, '研发目标').click()
      await exercise(
        d,
        commands,
        (lock) => {
          o.store.transaction(() => o.manage(w, o.store.office(w).version, lock ? 'paused' : 'active'))
        },
        (status) => {
          prior.approvedAt ??= Date.now()
          prior.version++
          prior.status = status
          o.store.transaction(() => o.store.event(w, 'goal.updated', '目标状态已变更'))
        },
      )
      expect(errors).toEqual([])
    } finally {
      await app.api.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function fits(d: Locator) {
  expect(await d.locator('.sheet-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
    true,
  )
}

test('工程目标 · 精准返工预览、来源核对与重新授权', async ({ page }) => {
  await studio(page, async (d, commands, _pause, changeRound) => {
    await d.getByRole('button', { name: /按范围修复/ }).click()
    await expect(button(d, '继续开发')).toHaveCount(0)
    await expect(button(d, '重新规划')).toBeVisible()
    await button(d, '精准返工').click()
    await expect(d.getByLabel('返工步骤')).toHaveValue('test')
    await expect(d.getByLabel('返工步骤').locator('option')).toHaveCount(4)
    await expect(d).toContainText('末页断言失败')
    await expect(button(d, '预览新计划')).toBeDisabled()
    await d.getByLabel('修复说明').fill('  确认最后一页仅有一条记录  ')
    await button(d, '预览新计划').click()
    const steps = d.getByRole('list', { name: '新一轮执行范围' }).getByRole('listitem')
    await expect(steps).toHaveCount(4)
    await expect(steps.nth(0)).toContainText('保留结果')
    await expect(steps.nth(1)).toContainText('从来源修订返工')
    await expect(steps.nth(2)).toContainText('重新执行')
    await expect(steps.nth(3)).toContainText('独立审查')
    await expect(button(d, '保存新版草稿')).toBeDisabled()
    const check = d.getByLabel(/我已核对来源/)
    await check.check()
    await button(d, '返回修改').click()
    await expect(d.getByLabel('修复说明')).toHaveValue(/最后一页/)
    await button(d, '预览新计划').click()
    await expect(check).not.toBeChecked()
    await check.check()
    await button(d, '保存新版草稿').click()
    await expect(d.getByLabel('计划版本')).toHaveValue('2')
    await expect(d).toContainText('从第 1 版精准返工')
    await expect(button(d, '授权并启动')).toBeDisabled()
    await expect(d.getByLabel(/我已核对第 2 版/)).not.toBeChecked()
    expect(commands).toHaveLength(3)
    expect(commands[0]).toMatchObject({
      kind: 'repair',
      key: 'test',
      note: '确认最后一页仅有一条记录',
      expectedVersion: 8,
    })
    expect(commands[2]).toMatchObject({
      kind: 'repair',
      key: 'test',
      digest: proof,
      confirmed: true,
      expectedVersion: 8,
    })
    expect(commands[2]).not.toHaveProperty('plan')
    await button(d, '调整预算').click()
    await expect(d.getByLabel('目标名称')).toHaveCount(0)
    await expect(d.getByLabel('执行方式')).toHaveCount(0)
    await d.getByLabel('Token 上限').fill('75000')
    await button(d, '保存新版草稿').click()
    await expect(d.getByLabel('计划版本')).toHaveValue('3')
    await expect(button(d, '授权并启动')).toBeDisabled()
    expect(commands[3]).toMatchObject({
      expectedVersion: 9,
      plan: {
        limits: { tokens: 75000 },
        continuation: { generation: 1, kind: 'repair', key: 'test', digest },
      },
    })
    await d.getByLabel('计划版本').selectOption('1')
    await expect(button(d, '精准返工')).toHaveCount(0)
    await expect(button(d, '授权并启动')).toHaveCount(0)
    await expect(d.getByRole('region', { name: '本版执行效率' })).toContainText('多人 · 2 人')
    await d.getByLabel('计划版本').selectOption('3')
    await button(d, '调整预算').click()
    changeRound('running')
    await expect(d).toContainText('仅未授权的续作草稿可调整预算')
    await expect(button(d, '保存新版草稿')).toHaveCount(0)
    await button(d, '返回目标').click()
    await expect(button(d, '调整预算')).toHaveCount(0)
    await expect(button(d, '重新规划')).toHaveCount(0)
    await expect(button(d, '精准返工')).toHaveCount(0)
    changeRound('blocked')
    await expect(button(d, '精准返工')).toBeVisible()
    await expect(button(d, '调整预算')).toHaveCount(0)
    changeRound('review')
    await expect(button(d, '继续开发')).toBeVisible()
    await expect(button(d, '精准返工')).toBeVisible()
    await expect(button(d, '调整预算')).toHaveCount(0)
    expect(commands).toHaveLength(4)
  })
})

test('工程目标 · 单人多人统计和交付后继续开发 @no-webgl', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await studio(page, async (d, commands, pause) => {
    await d.getByText(/工程执行效率/).click()
    const summary = d.getByRole('table', { name: '单人和多人执行效率' })
    await expect(summary.getByRole('row').filter({ hasText: '首轮通过' })).toContainText('5 / 8 步')
    await expect(summary.getByRole('row').filter({ hasText: '人工审批请求' })).toContainText('10 次')
    await expect(summary.getByRole('row').filter({ hasText: '已报 Token' })).toContainText('301')
    await expect(summary.getByRole('row').filter({ hasText: '平均耗时' })).toContainText('4 秒')
    await fits(d)
    await d.getByRole('button', { name: /等待复核/ }).click()
    await expect(button(d, '精准返工')).toBeVisible()
    await expect(button(d, '继续开发')).toBeVisible()
    await button(d, '全部目标').click()
    await d.getByRole('button', { name: /交付后继续/ }).click()
    await expect(button(d, '精准返工')).toHaveCount(0)
    await button(d, '继续开发').click()
    await expect(d.getByLabel('返工步骤')).toHaveCount(0)
    await d.getByLabel('追加要求').fill('加上跳至第一页的操作')
    await button(d, '预览新计划').click()
    await d.getByText(/从来源交付继续/).click()
    await expect(d).toContainText('来源修订')
    await fits(d)
    await d.getByLabel(/我已核对来源/).check()
    pause(true)
    await expect(button(d, '预览新计划')).toBeDisabled()
    pause(false)
    await button(d, '预览新计划').click()
    await expect(d.getByLabel(/我已核对来源/)).not.toBeChecked()
    await d.getByLabel(/我已核对来源/).check()
    await button(d, '保存新版草稿').click()
    await expect(d.getByLabel('计划版本')).toHaveValue('2')
    await expect(button(d, '授权并启动')).toBeDisabled()
    await fits(d)
    expect(commands).toHaveLength(3)
    expect(commands[2]).toMatchObject({
      kind: 'extend',
      note: '加上跳至第一页的操作',
      digest: proof,
      confirmed: true,
    })
    expect(commands[2]).not.toHaveProperty('key')
  })
})

test('工程目标 · 浏览器报告只显示同一修订和验证的截图，保留返工来源', async ({ page }) => {
  await studio(
    page,
    async (d) => {
      await d.getByRole('button', { name: /等待复核/ }).click()
      const report = d.getByRole('region', { name: '浏览器验收报告' })
      await expect(report).toContainText('独立审查通过 1 / 1')
      await expect(report).toContainText('交付步骤自动返工 1 次')
      await expect(report).toContainText('2,240 Token')
      await expect(report).toContainText('手机端 · 390 × 844')
      await expect(report).toContainText('桌面端 · 1440 × 900')
      await expect(report).toContainText('缺少匹配本轮验证的截图')
      await expect(report.getByText('查看桌面截图')).toHaveCount(0)
      await expect(report).not.toContainText('过期结果')
      await report.getByText('查看手机截图').click()
      await button(report, '放大手机截图').click()
      await button(report, '缩小截图').click()
      await report.getByText('查看返工前的检查结果').click()
      await expect(report.getByText(/task-search.spec.ts:48/)).toBeVisible()
      await fits(d)
      await page.setViewportSize({ width: 320, height: 740 })
      await fits(d)
      await button(d, '全部目标').click()
      await d.getByRole('button', { name: /交付后继续/ }).click()
      await expect(report).toHaveCount(0)
    },
    async (w, goal) => {
      // Only the presentation is exercised here. Mock the verification rows
      // and the screenshot response, keeping the real owner shell and dialog.
      goal.checks.push(...webCases)
      goal.engineering!.web = {
        version: 1,
        app: 'pineoffice',
        steps: [{ action: 'visible', role: 'button', name: '全局搜索' }],
      }
      const delivery = goal.nodes.find((n) => n.delivery)!
      delivery.attempts = 2
      const { runId, taskId, revisionId } = delivery
      const [desktop, mobile] = webCases
      const base = '**/workspaces/' + w + '/'
      await page.route(base + 'artifacts/new-shot', (route) =>
        route.fulfill({
          contentType: 'image/png',
          body: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP99djxmgAAAABJRU5ErkJggg==',
            'base64',
          ),
        }),
      )
      await page.route(base + 'state?view=recent', async (route) => {
        const response = await route.fetch()
        const json = await response.json()
        const verify = { taskId, mode: 'verify', kind: 'verification', status: 'completed' }
        json.runs.push(
          { ...verify, id: 'replaced', revisionId, attempt: 4 },
          { ...verify, id: 'verify', revisionId, attempt: 6 },
          { ...verify, id: 'prior', revisionId: 'old', attempt: 2 },
          { id: runId, taskId, mode: 'write', inputRevisionIds: ['old'], status: 'completed' },
        )
        json.revisions.push(
          { id: revisionId, taskId, treeHash: digest, sourceRunId: runId },
          { id: 'old', taskId, treeHash: proof, sourceRunId: 'previous' },
        )
        json.checks.push(
          { caseId: mobile, runId: 'replaced', revisionId, status: 'failed', summary: '过期结果' },
          {
            caseId: mobile,
            runId: 'prior',
            revisionId: 'old',
            status: 'failed',
            summary: 'tests/browser/task-search.spec.ts:48:21',
          },
          ...webCases.map((caseId) => ({
            caseId,
            runId: 'verify',
            revisionId,
            status: 'passed',
            summary: '已核对筛选条件',
          })),
        )
        json.artifacts.push(
          { id: 'old-shot', kind: 'screenshot.' + desktop, revisionId, runId: 'replaced' },
          { id: 'other-shot', kind: 'screenshot.' + desktop, revisionId: 'old', runId: 'verify' },
          { id: 'new-shot', kind: 'screenshot.' + mobile, revisionId, runId: 'verify' },
        )
        await route.fulfill({ response, json })
      })
    },
  )
})
