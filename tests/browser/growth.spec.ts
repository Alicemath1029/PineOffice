import { expect, test } from '@playwright/test'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createApp } from '../../apps/server/http/app.js'
import { Client, id, scope } from '../http/client.js'

test('工作室年鉴 · 导出晨报、荣誉与已验收作品证据', async ({ page }) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'pine-book-')))
  const config = {
    data: join(base, 'data'),
    web: resolve(process.env.PINE_PREVIEW_TEST_WEB || 'dist/web'),
    codex: false,
  }
  try {
    const warmup = await createApp({ ...config, storage: 'git' })
    const c = new Client(warmup, await warmup.api.listen({ host: '127.0.0.1', port: 0 }))
    let title = ''
    try {
      await c.login()
      const w = (await c.lobby()).workspaces[0].id
      const { path, body } = await c.sample(w)
      await c.json(c.write(path, body), 202)
      const {
        tasks: [t],
      } = await c.until(w, (s) => s.tasks[0].status === 'in_review')
      title = t.title
      await c.json(
        c.write(scope(w) + '/tasks/' + t.id + '/decision', {
          commandId: id(),
          decision: 'accept',
          expectedVersion: t.version,
          revisionId: t.currentRevisionId,
        }),
      )
    } finally {
      await warmup.api.close()
    }
    const { api, ticket } = await createApp({ ...config, storage: 'git' })
    try {
      const origin = await api.listen({ host: '127.0.0.1', port: 0 })
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(origin + '/#entry=' + ticket)
      const d = page.getByRole('dialog')
      const btn = (name: string) => d.getByRole('button', { name, exact: true })
      await page.getByRole('button', { name: '项目中心', exact: true }).click()
      await btn('工作室年鉴').click()
      await expect(d).toContainText('昨日工作')
      const [download] = await Promise.all([page.waitForEvent('download'), btn('导出晨报').click()])
      expect(await readFile(await download.path(), 'utf8')).toContain('今日计划')
      await btn('成长与荣誉').click()
      await expect(d).toContainText('1 项内置练习单独收录')
      await btn('作品展厅').click()
      await expect(d).toContainText(title)
      await d.getByLabel('作品类型').selectOption('project')
      await expect(d).toContainText('没有符合条件的作品')
      await d.getByLabel('作品类型').selectOption('sample')
      await expect(d).toContainText(title)
      await expect
        .poll(() => d.locator('.year-picture img').evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(1440)
      await d.getByLabel(title + '的截图').selectOption('1')
      await expect
        .poll(() => d.locator('.year-picture img').evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(390)
      const [report] = await Promise.all([
        page.waitForEvent('download'),
        d.getByRole('link', { name: '报告', exact: true }).click(),
      ])
      expect(await readFile(await report.path(), 'utf8')).toContain(title)
      await page.setViewportSize({ width: 360, height: 800 })
      expect(
        await d.locator('.sheet-content').evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true)
      await btn(title).click()
      await expect(d).toContainText('已验收')
      expect(errors).toEqual([])
    } finally {
      await page.close()
      await api.close()
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
