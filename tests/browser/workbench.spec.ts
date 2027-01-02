import { sampleTitle } from '../../packages/shared/index.js'
import { test, expect } from './fixtures.js'

test('办公室首屏展示工位，查看电脑和工作台后返回同一团队', async ({ page, studio }) => {
  const scenes: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (/^\/assets\/OfficeScene-.*\.js$/.test(path)) scenes.push(path)
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await studio.open(page)
  const app = page.locator('.app')
  const stage = page.getByRole('region', { name: '办公室场景' })
  await expect(app).toHaveAttribute('data-mode', 'office')
  await expect(stage.locator('canvas.pine-world')).toBeVisible()
  await expect(button('走近小屿')).toBeVisible()
  expect(scenes).toHaveLength(1)
  await button('走近小屿').click()
  await stage.getByRole('button', { name: '查看电脑', exact: true }).click()
  const screen = page.getByRole('dialog', { name: '工位屏幕' })
  await expect(screen.getByRole('button', { name: '查看小屿的电脑', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await screen.getByRole('button', { name: '关闭', exact: true }).click()
  await button('返回办公室').click()
  await button('工作台').click()
  await expect(app).toHaveAttribute('data-mode', 'work')
  await expect(page.getByRole('heading', { name: '工作台' })).toBeVisible()
  await expect(page.locator('.stage canvas')).toHaveCount(0)
  await expect(page.locator('.task-link').filter({ hasText: sampleTitle })).toBeVisible()
  await button('打开工单看板').click()
  await expect(page.getByRole('dialog', { name: '工单看板' })).toBeVisible()
  await button('关闭').click()
  await button('动态').click()
  await expect(page.getByRole('heading', { name: '办公室动态' })).toBeVisible()
  await button('工作台').click()
  await button('3D 办公室').click()
  await expect(app).toHaveAttribute('data-mode', 'office')
  await expect(stage.locator('canvas.pine-world')).toBeVisible()
  await expect(button('走近小屿')).toBeVisible()
  await expect(page.locator('.task-link').filter({ hasText: sampleTitle })).toBeVisible()
  expect(scenes).toHaveLength(1)
})

test('工作台筛选当前待办，切换列表和窗口宽度不丢失长标题工单', async ({ page, studio }) => {
  const o = studio.office
  const w = o.lobby().workspaces[0].id
  const title = '验收记录' + 'LongTaskTitle'.repeat(9)
  o.store.transaction(() => {
    const { id } = o.newTask(w, { title, details: 'MobileTest'.repeat(100), employeeId: o.team(w)[0].id })
    o.store.run("UPDATE tasks SET status='in_review' WHERE id=?", id)
  })
  await studio.open(page)
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  const bucket = page.getByRole('group', { name: '按工单状态筛选' })
  const review = bucket.getByRole('button', { name: /待验收/ })
  await expect(review).toContainText('1')
  await review.click()
  await expect(page.locator('.task-link')).toHaveCount(1)
  await expect(page.locator('.task-link')).toContainText(title)
  await bucket.getByRole('button', { name: /全部待办/ }).click()
  await expect(page.locator('.task-link')).toHaveCount(2)
  await page.getByRole('button', { name: '全部工单', exact: true }).click()
  await expect(page.getByRole('button', { name: '全部', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  for (const width of [1024, 920, 801, 390, 320]) {
    await page.setViewportSize({ width, height: 780 })
    await expect(page.locator('.app')).toHaveAttribute('data-mode', width > 800 ? 'work' : 'mobile')
    await expect(page.getByText(title, { exact: true })).toBeVisible()
    await expect
      .poll(() =>
        page.evaluate(() =>
          [
            document.documentElement,
            ...document.querySelectorAll('header,aside,.work-page,.work-scroll,.tabs,.task-link'),
          ]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.className),
        ),
      )
      .toEqual([])
  }
})
