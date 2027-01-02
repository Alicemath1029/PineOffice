import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { CodexOptions, CodexResult, CodexRun } from '../../apps/server/codex/index.js'
import { httpsStudio } from './https.js'

test.use({ ignoreHTTPSErrors: true })
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const progress = (page: Page) => page.getByRole('region', { name: '工单进度' })
const begin = (d: Locator) => button(d, '确认并开始')
const authorization = (d: Locator) => d.getByRole('checkbox', { name: /我已核对分工/ })
const delivery = (d: Locator) => d.locator('.general-text')

async function login(page: Page, origin: string, ticket: string, space: string) {
  await page.addInitScript((id) => sessionStorage.setItem('pine.office', id), space)
  await page.goto(origin + '/#entry=' + ticket).catch(() => {
    throw Error('无法打开测试入口')
  })
  await expect(button(page, '项目中心')).toBeVisible()
}

type Studio = { origin: string; space: string; calls: CodexOptions[] }
// Real HTTPS, queue, receipts and browser. Only the model process is replaced.
async function withStudio(
  page: Page,
  run: (studio: Studio) => Promise<void>,
  executor?: false | ((call: number) => CodexRun),
) {
  const data = await mkdtemp(join(tmpdir(), 'pine-general-'))
  const calls: CodexOptions[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  function start(options: CodexOptions): CodexRun {
    options.onDispatch?.()
    options.onIdentity(randomUUID(), randomUUID())
    calls.push(options)
    if (executor) return executor(calls.length)
    return {
      result: Promise.resolve({
        status: 'completed',
        text: '第 ' + calls.length + ' 份文本\n列出活动与预算 <b>纯文本</b>',
      }),
      async steer() {},
      async interrupt() {},
      dispose() {},
    }
  }
  try {
    const app = await httpsStudio({
      data,
      storage: 'git',
      web: resolve(process.env.PINE_PREVIEW_TEST_WEB || 'dist/web'),
      codex: executor !== false,
      start,
    })
    try {
      const { id: space } = app.offices.store.transaction(() => app.offices.create('活动策划室', []))
      await login(page, app.origin, app.ticket, space)
      await run({ calls, origin: app.origin, space })
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
}

async function draft(page: Page, title: string) {
  await button(page, '新建工单').click()
  const d = dialog(page)
  await expect(button(d, '研发工单')).toHaveAttribute('aria-pressed', 'true')
  await button(d, '通用任务').click()
  await d.getByLabel('任务标题').fill(title)
  return d
}

async function authorize(d: Locator) {
  await expect(begin(d)).toBeDisabled()
  await authorization(d).check()
  await begin(d).click()
}

test('通用任务 · 无仓库分工、退回重做、逐项验收与能力成长', async ({ page }) => {
  await withStudio(page, async ({ calls }) => {
    const d = await draft(page, '策划一场公益活动')
    await d.getByLabel('任务说明与材料').fill('20 人参加，周末半天')
    await d.getByLabel('交付形式').selectOption('plan')
    await d.getByLabel('验收标准').fill('列出活动安排\n写出预算')
    await button(d, '3 人').click()
    await button(d, '预览分工').click()
    const assignments = d.getByRole('list', { name: '本轮分工' })
    await expect(assignments.getByRole('listitem')).toHaveCount(3)
    await expect(assignments).toContainText('档案岗位')
    await expect(assignments).toContainText('接收')
    await expect(authorization(d)).toHaveAccessibleName(/调用模型 3 次/)
    expect(calls).toHaveLength(0)
    await authorize(d)
    await expect(delivery(d)).toContainText('第 3 份文本')
    await expect(delivery(d)).toContainText('<b>纯文本</b>')
    await expect(delivery(d).locator('b')).toHaveCount(0)
    expect(calls).toHaveLength(3)
    expect(calls.every((c) => !c.write)).toBe(true)
    expect(calls[2].prompt).toContain('第 1 份文本')
    expect(calls[2].prompt).toContain('第 2 份文本')
    await button(d, '退回修改').click()
    await expect(button(d, '确认退回')).toBeDisabled()
    await d.getByLabel('退回意见').fill('请细化人均预算')
    await button(d, '确认退回').click()
    await button(d, '1 人').click()
    await button(d, '预览分工').click()
    await expect(authorization(d)).toHaveAccessibleName(/调用模型 1 次/)
    expect(calls).toHaveLength(3)
    await authorize(d)
    await expect(delivery(d)).toContainText('第 4 份文本')
    expect(calls[3].prompt).toContain('请细化人均预算')
    expect(calls[3].prompt).toContain('第 3 份文本')
    const accept = button(d, '确认验收')
    await d.getByLabel('查看轮次').selectOption('1')
    await expect(delivery(d)).toContainText('第 3 份文本')
    await expect(accept).toHaveCount(0)
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      d.getByRole('link', { name: '下载文本' }).click(),
    ])
    expect(await readFile(await download.path(), 'utf8')).toEqual(await delivery(d).textContent())
    await d.getByLabel('查看轮次').selectOption('')
    await expect(accept).toBeDisabled()
    await d.getByLabel('列出活动安排').check()
    await expect(accept).toBeDisabled()
    await d.getByLabel('写出预算').check()
    await accept.click()
    await expect(d.getByRole('heading', { name: /已验收/ })).toBeVisible()
    await button(d, '关闭').click()
    await button(page, '项目中心').click()
    await button(d, '工作室年鉴').click()
    await button(d, '成长与荣誉').click()
    const skills = d.getByRole('region', { name: '通用任务能力成长' })
    await expect(skills.getByText(/1 次/)).toHaveCount(1)
    await expect(d).toContainText('已验收 0 项正式交付')
    expect(calls).toHaveLength(4)
  })
})

async function fits(d: Locator) {
  expect(
    await d.evaluate((node) =>
      [node, ...node.querySelectorAll('.sheet-content,.general')].every(
        (e) => e.scrollWidth <= e.clientWidth + 1,
      ),
    ),
  ).toBe(true)
}

test('通用任务 · 核对未知状态后重新授权，停止整轮分工', async ({ page }) => {
  const interrupted: number[] = []
  await withStudio(
    page,
    async ({ calls }) => {
      const d = await draft(page, '整理春季活动计划')
      await button(d, '1 人').click()
      await button(d, '预览分工').click()
      await authorize(d)
      const release = button(d, '释放工位')
      await expect(release).toBeDisabled()
      await expect(button(d, '查询执行结果')).toHaveCount(0)
      await expect(button(d, '预览分工')).toHaveCount(0)
      await d.getByLabel('我已确认外部进程结束').check()
      await release.click()
      await button(d, '3 人').click()
      await button(d, '预览分工').click()
      expect(calls).toHaveLength(1)
      await authorize(d)
      await expect.poll(() => calls.length).toBeGreaterThan(1)
      await button(d, '停止本轮全部步骤').click()
      await expect(button(d, '预览分工')).toBeVisible()
      await expect(button(d, '确认验收')).toHaveCount(0)
      await expect(delivery(d)).toHaveCount(0)
      expect(calls.length).toBeLessThan(4)
      expect(interrupted).toHaveLength(calls.length - 1)
    },
    (call) => {
      let finish!: (result: CodexResult) => void
      const result = new Promise<CodexResult>((resolve) => {
        finish = resolve
      })
      if (call === 1) finish({ status: 'unknown', text: '结果待人工核对' })
      return {
        result,
        async interrupt() {
          interrupted.push(call)
          finish({ status: 'interrupted', text: '已停止' })
        },
        async steer() {},
        dispose() {
          finish({ status: 'unknown', text: '服务已关闭' })
        },
      }
    },
  )
})

test('通用任务 · 手机答复、离线保护与成员只读 @no-webgl', async ({ page, browser }) => {
  const viewport = { width: 320, height: 700 }
  await page.setViewportSize(viewport)
  await withStudio(page, async ({ origin, calls, space }) => {
    const title = '怎样给活动取名？'
    const d = await draft(page, title)
    await fits(d)
    await button(d, '预览分工').click()
    await expect(authorization(d)).toHaveAccessibleName(/调用模型 1 次/)
    await fits(d)
    await authorization(d).check()
    await page.context().setOffline(true)
    await expect(begin(d)).toBeDisabled()
    expect(calls).toHaveLength(0)
    await page.context().setOffline(false)
    await begin(d).click()
    await expect(delivery(d)).toContainText('第 1 份文本')
    await expect(button(d, '确认验收')).toBeDisabled()
    await fits(d)
    await button(d, '返回工作台').click()
    await button(page, '项目中心').click()
    await button(d, '访问权限').click()
    await d.getByLabel('账号名称').fill('活动协作')
    await d.getByRole('combobox', { name: '权限' }).selectOption('editor')
    await button(d, '创建访问链接').click()
    const link = await d.getByLabel('访问链接', { exact: true }).inputValue()
    const ticket = new URLSearchParams(new URL(link).hash.slice(1)).get('entry')!
    const member = await browser.newPage({
      viewport,
      ignoreHTTPSErrors: true,
      hasTouch: true,
      isMobile: true,
    })
    try {
      await login(member, origin, ticket, space)
      await progress(member).getByRole('button').filter({ hasText: title }).click()
      const review = dialog(member)
      await expect(delivery(review)).toContainText('第 1 份文本')
      await expect(button(review, '确认验收')).toHaveCount(0)
      await expect(button(review, '退回修改')).toHaveCount(0)
      await fits(review)
      await button(review, '返回工作台').click()
      await button(member, '新建工单').click()
      await expect(button(review, '保存草稿')).toBeVisible()
      await expect(button(review, '通用任务')).toHaveCount(0)
    } finally {
      await member.close()
    }
    expect(calls).toHaveLength(1)
  })
})

test('通用任务 · 没有执行器也可预览分工', async ({ page }) => {
  await withStudio(
    page,
    async ({ calls }) => {
      const d = await draft(page, '为社区书房撰写招募文案')
      await button(d, '预览分工').click()
      await expect(d.getByRole('list', { name: '本轮分工' })).toBeVisible()
      await expect(d).toContainText('执行器')
      await expect(begin(d)).toHaveCount(0)
      expect(calls).toHaveLength(0)
    },
    false,
  )
})
