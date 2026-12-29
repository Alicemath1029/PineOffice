import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { httpsStudio } from './https.js'

const size = { width: 390, height: 844 }
const mobile = { isMobile: true, hasTouch: true, viewport: size, ignoreHTTPSErrors: true }
test.use(mobile)

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const progress = (page: Page) => page.getByRole('region', { name: '工单进度' })
const task = (page: Page, title: string) => progress(page).getByRole('button').filter({ hasText: title })
const filter = (page: Page, name: string) =>
  progress(page).getByRole('group').getByRole('button').filter({ hasText: name })
const empty = (page: Page) => progress(page).getByText('没有找到匹配的工单', { exact: true })

async function login(page: Page, origin: string, key: string) {
  await page.goto(origin + '/#entry=' + key).catch(() => {
    throw Error('无法打开测试入口')
  })
  await expect(progress(page)).toBeVisible()
  expect(page.url() === origin + '/').toBe(true)
  await expect(page.locator('.stage canvas')).toHaveCount(0)
}

test('手机进度搜索 · 标题、说明和状态交集 @no-webgl', async ({ page }) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-mobile-progress-search-'))
  const title = '移动端 MobileTitle 草稿'
  const details = '说明包含 CitrusDetail 关键词'
  const titleNeedle = '  mobiletitle  '
  const detailsNeedle = '  citrusdetail  '

  try {
    const app = await httpsStudio({ storage: 'git', data, web: resolve('dist/web') })
    try {
      const o = app.offices
      const w = o.lobby().workspaces[0].id
      const employeeId = o.team(w)[0].id
      o.store.transaction(() => {
        o.newTask(w, { title, details, employeeId })
      })

      await login(page, app.origin, app.ticket)
      await button(page, '团队').tap()
      await button(page, '进度').tap()

      const search = progress(page).getByRole('searchbox', { name: '搜索工单' })
      await expect(search).toBeVisible()
      await expect(task(page, title)).toBeVisible()

      await search.fill(titleNeedle)
      await expect(task(page, title)).toBeVisible()

      await search.fill(detailsNeedle)
      await expect(task(page, title)).toBeVisible()

      await search.fill('不存在的工单关键词')
      await expect(task(page, title)).toHaveCount(0)
      await expect(empty(page)).toBeVisible()

      await search.fill(titleNeedle)
      await expect(task(page, title)).toBeVisible()
      const active = filter(page, '进行中')
      await active.tap()
      await expect(active).toHaveAttribute('aria-pressed', 'true')
      await expect(task(page, title)).toHaveCount(0)
      await expect(empty(page)).toBeVisible()

      await active.tap()
      await expect(active).toHaveAttribute('aria-pressed', 'false')
      await expect(task(page, title)).toBeVisible()

      await button(page, '清除关键词').tap()
      await expect(search).toHaveValue('')
      await expect(search).toBeFocused()
      await expect(progress(page).getByRole('heading', { name: '最近更新', exact: true })).toBeVisible()
      await expect(task(page, title)).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})
