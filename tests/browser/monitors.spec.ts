import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CodexOptions, CodexResult, CodexRun } from '../../apps/server/codex/index.js'
import { createApp } from '../../apps/server/http/app.js'
import { sampleTitle, type Employee, type Run } from '../../packages/shared/index.js'
import { expect, test } from './fixtures.js'

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const bench = (page: Page) => page.getByRole('complementary', { name: '工作台' })
const computer = (scope: Locator, employee: Employee) => button(scope, '查看' + employee.name + '的电脑')
const monitor = (page: Page) => page.getByRole('dialog', { name: '工位屏幕' })
const screen = (d: Locator) => d.locator('.agent-desktop')

async function close(page: Page) {
  await button(page.getByRole('dialog'), '关闭').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

async function selected(d: Locator, employee: Employee, run?: Run, title?: string) {
  await expect(computer(d, employee)).toHaveAttribute('aria-pressed', 'true')
  await expect(d.getByRole('button', { name: /^查看.+的电脑$/, pressed: true })).toHaveCount(1)
  await expect(screen(d)).toHaveAttribute('data-employee-id', employee.id)
  if (!run) {
    await expect(screen(d)).toContainText('等待任务')
    await expect(screen(d)).not.toHaveAttribute('data-run-id', /.+/)
    return
  }
  expect(run.employeeId).toBe(employee.id)
  await expect(screen(d)).toHaveAttribute('data-run-id', run.id)
  await expect(d.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible()
  await expect(button(d, '处理过程')).toHaveAttribute('aria-pressed', 'true')
  await expect(d.locator('.agent-steps')).toBeVisible()
}

const traces = [
  {
    title: '核对商品目录',
    step: '版本控制 · git',
    program: 'git',
    code: 'catalog.ts',
    result: '目录清单比对完毕',
  },
  {
    title: '检查付款流程',
    step: '列出目录 · ls',
    program: 'ls',
    code: 'payment.ts',
    result: '付款条件核对完毕',
  },
]

// Keep both read-only turns running until the browser finishes switching seats.
// All other components, including the scheduler, isolated Git copies, events and screen API, are real.
function sessions() {
  const active = new Map<string, { options: CodexOptions; finish: () => void }>()
  function start(options: CodexOptions): CodexRun {
    const trace = traces.find((x) => options.prompt.includes(x.title))
    if (!trace || options.write) throw new Error('未预期的模型任务')
    const id = basename(options.cwd)
    let resolve!: (result: CodexResult) => void
    const promise = new Promise<CodexResult>((done) => {
      resolve = done
    })
    options.onIdentity(randomUUID(), randomUUID())
    options.onActivity?.({ type: 'command', started: true, program: trace.program })
    options.onScreen?.({ terminal: '不应出现在终端的原始输出' })
    options.onScreen?.({ terminal: '$ ' + trace.program + ' …', code: '// ' + trace.code })
    active.set(id, { options, finish: () => resolve({ status: 'completed', text: trace.result }) })
    const stop = () => resolve({ status: 'interrupted', text: '测试已停止' })
    return {
      result: promise,
      async steer() {},
      async interrupt() {
        stop()
      },
      dispose() {
        active.delete(id)
        stop()
      },
    }
  }
  return { start, active }
}

async function dispatch(page: Page, employee: Employee, title: string) {
  const d = page.getByRole('dialog')
  await button(bench(page), '新建工单').click()
  await d.getByLabel('任务标题').fill(title)
  await button(d, employee.name).click()
  await button(d, '保存草稿').click()
  await expect(button(d, employee.name)).toHaveAttribute('aria-pressed', 'true')
  await expect(button(d, 'Codex 只读')).toHaveAttribute('aria-pressed', 'true')
  await d.getByRole('checkbox', { name: /允许一次 Codex 任务/ }).check()
  await button(d, '确认只读派单').click()
  await expect(d.getByLabel('追加要求')).toBeVisible()
  await close(page)
}

test('工位屏幕 · 两位员工并发处理不同工单，切换和实时更新不串台', async ({ page }) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-monitors-'))
  const fake = sessions()
  try {
    const { api, ticket, offices } = await createApp({
      storage: 'git',
      data,
      codex: true,
      start: fake.start,
      web: resolve('dist/web'),
    })
    try {
      const errors: string[] = []
      page.on('pageerror', (err) => errors.push(err.message))
      const origin = await api.listen({ host: '127.0.0.1', port: 0 })
      await page.goto(origin + '/#entry=' + ticket)
      await expect(page.locator('header')).toContainText('本地已连接')
      const w = offices.lobby().workspaces[0].id
      const employees = offices.team(w)
      const idle = employees[2]
      const d = monitor(page)
      for (const [i, trace] of traces.entries()) await dispatch(page, employees[i], trace.title)
      await expect.poll(() => fake.active.size).toBe(2)
      const runs = offices.snapshot(w).runs.filter((r) => r.status === 'running')
      expect(runs).toHaveLength(2)
      const jobs = employees.slice(0, 2).map((p) => runs.find((r) => r.employeeId === p.id)!)
      await button(bench(page), '团队').click()
      await computer(bench(page), employees[0]).click()
      for (const [i, trace] of traces.entries()) {
        const other = traces[1 - i]
        if (i) await computer(d, employees[i]).click()
        await selected(d, employees[i], jobs[i], trace.title)
        await expect(d.locator('.agent-steps')).toContainText(trace.step)
        await expect(screen(d)).not.toContainText(other.step)
        await button(d, '终端').click()
        await expect(screen(d)).toContainText('$ ' + trace.program + ' …')
        await expect(screen(d)).not.toContainText('$ ' + other.program + ' …')
        await expect(screen(d)).not.toContainText('不应出现在终端的原始输出')
        await button(d, '代码变更').click()
        await expect(screen(d)).toContainText(trace.code)
        await expect(screen(d)).not.toContainText(other.code)
      }

      // Push both updates while the second employee's terminal is selected.
      await button(d, '终端').click()
      fake.active.get(jobs[0].id)!.options.onScreen?.({ terminal: '$ rg …' })
      fake.active.get(jobs[1].id)!.options.onScreen?.({ terminal: '$ tsc …' })
      await expect(screen(d)).toContainText('$ tsc …')
      await expect(screen(d)).not.toContainText('$ rg …')
      await computer(d, idle).click()
      await selected(d, idle)
      await expect(screen(d)).not.toContainText('$ tsc …')
      await computer(d, employees[0]).click()
      await selected(d, employees[0], jobs[0], traces[0].title)
      await button(d, '终端').click()
      await expect(screen(d)).toContainText('$ rg …')
      await expect(screen(d)).not.toContainText('$ tsc …')
      for (const turn of fake.active.values()) turn.finish()
      await expect.poll(() => fake.active.size).toBe(0)
      await button(d, '处理过程').click()
      await expect(d.locator('.agent-steps')).toContainText(traces[0].result)
      await expect(screen(d)).not.toContainText(traces[1].result)
      await close(page)
      await computer(bench(page), idle).click()
      await selected(d, idle)
      expect(errors).toEqual([])
    } finally {
      await api.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})

test('工位屏幕 · 小屏下开发、复测与报告分别归属各自工位 @no-webgl', async ({ page, studio }) => {
  await studio.open(page)
  const w = studio.office.lobby().workspaces[0].id
  const [dev, qa, reporter] = studio.office.team(w)
  const d = monitor(page)
  await computer(bench(page), qa).click()
  await selected(d, qa)
  await close(page)
  await bench(page).getByRole('button').filter({ hasText: sampleTitle }).click()
  const task = page.getByRole('dialog')
  await button(task, '确认演练').click()
  await expect(button(task, '验收')).toBeEnabled({ timeout: 35_000 })
  await close(page)
  const s = studio.office.snapshot(w)
  const revision = s.tasks[0].currentRevisionId
  const implementation = s.runs.find((r) => r.mode === 'sample')!
  const check = s.runs.find((r) => r.mode === 'verify' && r.revisionId === revision)!
  const report = s.runs.find((r) => r.mode === 'report')!
  const steps = d.locator('.agent-steps')
  for (const [person, run] of [
    [dev, implementation],
    [qa, check],
    [reporter, report],
  ] as const) {
    await computer(person === dev ? bench(page) : d, person).click()
    await selected(d, person, run, sampleTitle)
    await expect(steps).toContainText(run.result.split('\n')[0])
    for (const other of [implementation, check, report]) {
      if (other !== run) await expect(steps).not.toContainText(other.result.split('\n')[0])
    }
    if (person === dev) {
      await button(d, '代码变更').click()
      await expect(screen(d)).toContainText('style.css')
    }
    if (person === qa) {
      const shots = s.artifacts.filter((a) => a.runId === check.id && a.kind.startsWith('screenshot.'))
      expect(shots).toHaveLength(2)
      await button(d, '页面').click()
      const img = screen(d).locator('img[src*="/artifacts/"]').first()
      await expect(img).toBeVisible()
      expect(shots.map((a) => '/api/workspaces/' + w + '/artifacts/' + a.id)).toContain(
        await img.getAttribute('src'),
      )
      await expect.poll(() => img.evaluate((n: HTMLImageElement) => n.naturalWidth)).toBeGreaterThan(0)
      await button(d, '查看原始大小').click()
      await button(d, '适应窗口').click()
      const history = d.getByLabel('选择执行记录')
      const baseline = s.runs.find((r) => r.mode === 'verify' && r.id !== check.id)!
      await history.selectOption(baseline.id)
      await selected(d, qa, baseline, sampleTitle)
      await expect(steps).toContainText(baseline.result)
      await expect(steps).not.toContainText(check.result)
      await history.selectOption('')
      await selected(d, qa, check, sampleTitle)
      await expect(steps).toContainText(check.result)
    }
    expect(
      await d.locator('.sheet-content').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
  }
})
