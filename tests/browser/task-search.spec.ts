import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { httpsStudio } from './https.js'

const size = { width: 390, height: 844 }
const mobile = { isMobile: true, hasTouch: true, viewport: size, ignoreHTTPSErrors: true }
test.use(mobile)

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })

async function login(page: Page, origin: string, key: string) {
  await page.goto(origin + '/#entry=' + key).catch(() => {
    throw Error('无法打开测试入口')
  })
  await expect(button(page, '全局搜索')).toBeVisible()
  await expect(page.locator('.stage canvas')).toHaveCount(0)
}

test('手机全局搜索 · 高级筛选、分页、重置和详情 @no-webgl', async ({ page }) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-task-search-'))
  const target = '全局搜索条目 目标 Mobile'
  const targetDetails = '说明包含 MangoDetail 关键词'

  try {
    const app = await httpsStudio({ storage: 'git', data, web: resolve('dist/web') })
    try {
      const o = app.offices
      const w = o.lobby().workspaces[0].id
      const employeeId = o.team(w)[0].id
      o.store.transaction(() => {
        for (let index = 0; index < 21; index += 1) {
          const isTarget = index === 20
          const suffix = String(index + 1).padStart(2, '0')
          o.newTask(w, {
            title: isTarget ? target : '全局搜索条目 ' + suffix,
            details: isTarget ? targetDetails : '历史分页内容',
            employeeId,
          })
        }
      })

      await login(page, app.origin, app.ticket)
      await button(page, '全局搜索').tap()

      const modal = page.getByRole('dialog')
      await expect(modal).toBeVisible()
      const keyword = modal.getByLabel('关键词', { exact: true })
      const employee = modal.getByRole('combobox', { name: '负责人', exact: true })
      const status = modal.getByRole('combobox', { name: '状态', exact: true })
      const from = modal.getByLabel('开始日期', { exact: true })
      const to = modal.getByLabel('结束日期', { exact: true })
      const query = button(modal, '查询')
      const reset = button(modal, '重置')
      const loadMore = button(modal, '加载更多')
      const results = modal.getByRole('button').filter({ hasText: '全局搜索条目' })

      await expect(keyword).toBeVisible()
      await expect(employee).toBeVisible()
      await expect(status).toBeVisible()
      await expect(from).toBeVisible()
      await expect(to).toBeVisible()

      await employee.selectOption(employeeId)
      await status.selectOption('draft')
      await from.fill('2000-01-01')
      await to.fill('2099-12-31')
      await query.tap()
      await expect(results).toHaveCount(20)
      await expect(loadMore).toBeVisible()
      await expect(loadMore).toBeEnabled()
      await loadMore.tap()
      await expect(results).toHaveCount(21)

      await keyword.fill('  mObIlE  ')
      await query.tap()
      await expect(results).toHaveCount(1)

      await keyword.fill('  mangodetail  ')
      await query.tap()
      await expect(results).toHaveCount(1)

      await keyword.fill('没有这条工单')
      await query.tap()
      await expect(modal.getByText('没有匹配的工单', { exact: true })).toBeVisible()

      await reset.tap()
      await expect(keyword).toHaveValue('')
      await expect(employee).toHaveValue('')
      await expect(status).toHaveValue('')
      await expect(from).toHaveValue('')
      await expect(to).toHaveValue('')
      await query.tap()
      await expect(results).toHaveCount(20)

      await keyword.fill('mobile')
      await query.tap()
      const targetResult = modal.getByRole('button').filter({ hasText: target })
      await expect(targetResult).toHaveCount(1)
      await targetResult.tap()
      await expect(modal.getByRole('heading', { name: target, exact: true })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})
