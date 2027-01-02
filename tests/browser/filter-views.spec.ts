import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { httpsStudio } from './https.js'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true })
async function search(page: Page, origin: string, ticket: string) {
  await page.goto(origin + '/#entry=' + ticket).catch(() => {
    throw Error('隔离工作室未就绪')
  })
  await button(page, '全局搜索').click()
  await expect(field(page, '视图名称')).toBeVisible()
}
async function fits(page: Page) {
  const pane = page.getByRole('dialog').locator('.sheet-content')
  expect(await pane.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

test('我的筛选视图 · 桌面保存、手机应用和管理、刷新后保持一致 @no-webgl', async ({ browser }) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-view-e2e-'))
  try {
    const app = await httpsStudio({
      storage: 'git',
      data,
      web: resolve(process.env.PINE_PREVIEW_TEST_WEB || 'dist/web'),
    })
    try {
      const w = app.offices.lobby().workspaces[0].id
      const employeeId = app.offices.team(w)[0].id
      const seed = '需要跟进的红松'
      app.offices.store.transaction(() => {
        app.offices.newTask(w, { employeeId, title: seed, details: '高优先级' })
        app.offices.newTask(w, { employeeId, title: '另一条草稿', details: '不符合筛选条件' })
      })
      const launch = { ignoreHTTPSErrors: true, reducedMotion: 'reduce' as const }
      const desktop = await browser.newPage({ ...launch, viewport: { width: 1440, height: 900 } })
      const mobile = await browser.newPage({
        ...launch,
        viewport: { width: 320, height: 720 },
        isMobile: true,
        hasTouch: true,
      })
      try {
        await search(desktop, app.origin, app.ticket)
        await field(desktop, '关键词').fill('红松')
        const combo = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
        await combo(desktop, '负责人').selectOption(employeeId)
        await combo(desktop, '状态').selectOption('draft')
        await desktop.getByLabel('开始日期', { exact: true }).fill('2024-01-01')
        await desktop.getByLabel('结束日期', { exact: true }).fill('2099-12-31')
        const name = '跟进中的草稿'
        await field(desktop, '视图名称').fill(name)
        await button(desktop, '保存视图').click()
        await expect(button(desktop, name)).toBeVisible()
        await fits(desktop)
        await desktop.reload()
        await button(desktop, '全局搜索').click()
        await expect(button(desktop, name)).toBeVisible()
        await search(mobile, app.origin, app.issueEntry!())
        await button(mobile, name).tap()
        await expect(field(mobile, '关键词')).toHaveValue('红松')
        await expect(combo(mobile, '负责人')).toHaveValue(employeeId)
        await expect(combo(mobile, '状态')).toHaveValue('draft')
        await expect(mobile.getByLabel('开始日期', { exact: true })).toHaveValue('2024-01-01')
        await expect(mobile.getByLabel('结束日期', { exact: true })).toHaveValue('2099-12-31')
        await expect(mobile.getByRole('dialog').getByText(seed, { exact: true })).toBeVisible()
        await expect(mobile.getByRole('dialog').getByText('另一条草稿')).toHaveCount(0)
        await fits(mobile)
        await button(mobile, name).evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await test.info().attach('筛选视图', { body: await mobile.screenshot(), contentType: 'image/png' })
        const panel = mobile.getByRole('region', { name: '我的筛选视图' })
        await panel.getByRole('button', { name: '重命名', exact: true }).tap()
        const renamed = '本周跟进的草稿'
        await field(mobile, '重命名 ' + name).fill(renamed)
        await fits(mobile)
        await panel.getByRole('button', { name: '保存', exact: true }).tap()
        await expect(button(mobile, renamed)).toBeVisible()
        await expect(button(mobile, name)).toHaveCount(0)
        await desktop.reload()
        await button(desktop, '全局搜索').click()
        await expect(button(desktop, renamed)).toBeVisible()
        const drop = panel.getByRole('button', { name: '删除', exact: true })
        for (const confirmed of [false, true]) {
          const received = mobile.waitForEvent('dialog')
          const tap = drop.tap()
          const dialog = await received
          const prompt = dialog.message()
          await (confirmed ? dialog.accept() : dialog.dismiss())
          await tap
          expect(prompt).toContain(renamed)
          if (!confirmed) await expect(button(mobile, renamed)).toBeVisible()
        }
        await expect(button(mobile, renamed)).toHaveCount(0)
        await desktop.reload()
        await button(desktop, '全局搜索').click()
        await expect(desktop.getByText('暂无筛选视图', { exact: true })).toBeVisible()
        await expect(button(desktop, renamed)).toHaveCount(0)
      } finally {
        await mobile.close()
        await desktop.close()
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})
