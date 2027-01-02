import { test, expect } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { httpsStudio } from './https.js'

test.use({ ignoreHTTPSErrors: true })

test('手机进度 · 在已加载但不在最近三条内的工单中搜索并返回 @no-webgl', async ({ page }) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-search-control-'))
  try {
    const app = await httpsStudio({ storage: 'git', data, web: resolve('dist/web') })
    try {
      const o = app.offices,
        w = o.lobby().workspaces[0].id,
        employeeId = o.team(w)[0].id
      const title = '核对 iOS 首页布局'
      o.store.transaction(() => {
        const rows = [title, '修复弹窗焦点', '调整按钮字号', '同步导航状态', '优化桌面布局']
        for (const [i, name] of rows.entries()) {
          const { id } = o.newTask(w, {
            employeeId,
            title: name,
            details: i ? '移动端回归' : '移动端回归 · 在 Safari 确认窄屏没有横向溢出',
          })
          o.store.run('UPDATE tasks SET updated_at=? WHERE id=?', Date.now() + i, id)
        }
      })
      await page.setViewportSize({ width: 320, height: 640 })
      await page.goto(app.origin + '/#entry=' + app.ticket).catch(() => {
        throw Error('无法打开测试入口')
      })
      const section = page.getByRole('region', { name: '工单进度' })
      const search = section.getByLabel('搜索工单', { exact: true })
      const item = section.getByRole('button').filter({ hasText: title })
      const recent = section.getByRole('heading', { name: '最近更新' })
      await expect(recent).toBeVisible()
      await expect(item).toHaveCount(0)
      const original = await section.locator('.task-link').allTextContents()
      expect(original.length).toBe(3)
      await search.fill('移动端回归')
      await expect(section.locator('.task-link')).toHaveCount(5)
      const scroll = () =>
        page.evaluate(() => window.scrollY + (document.querySelector('.aside-scroll')?.scrollTop ?? 0))
      const team = page.getByRole('button', { name: '团队', exact: true })
      await team.focus()
      await page.evaluate(() => {
        window.scrollTo(0, 130)
        if (!window.scrollY) document.querySelector('.aside-scroll')?.scrollTo(0, 130)
      })
      const offset = await scroll()
      expect(offset).toBeGreaterThan(0)
      await page.keyboard.press('Enter')
      await expect(page.getByText(/已切换到工位列表/)).toBeVisible()
      await page.getByRole('button', { name: '进度', exact: true }).tap()
      await expect(search).toHaveValue('移动端回归')
      await expect.poll(scroll).toBe(offset)
      for (const value of ['  ios  ', '  SAFARI  ']) {
        await search.fill(value)
        await expect(item).toBeVisible()
        await expect(section.locator('.task-link')).toHaveCount(1)
      }
      expect(page.url()).toEqual(app.origin + '/')
      expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)

      await item.tap()
      await expect(page.getByRole('dialog').getByRole('heading', { name: title })).toBeVisible()
      await page.goBack()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await search.fill('本次不匹配')
      await expect(item).toHaveCount(0)
      await section.getByRole('button', { name: '清除关键词' }).tap()
      await expect(search).toBeFocused()
      await expect(search).toHaveValue('')
      await expect.poll(() => section.locator('.task-link').allTextContents()).toEqual(original)
      await search.fill('    ')
      await expect(recent).toBeVisible()
      await expect.poll(() => section.locator('.task-link').allTextContents()).toEqual(original)
    } finally {
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})
