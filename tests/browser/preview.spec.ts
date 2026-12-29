import { test, expect } from '@playwright/test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSample } from '../../apps/server/checkout/index.js'
import { createApp } from '../../apps/server/http/app.js'

test('项目预览 · 草稿试跑、静态断言、双端截图与保存方案', async ({ page }) => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'pine-preview-')))
  try {
    const root = join(temp, 'site')
    await createSample(root)
    const { offices, api, ticket } = await createApp({
      storage: 'git',
      data: join(temp, 'data'),
      web: resolve(process.env.PINE_PREVIEW_TEST_WEB || 'dist/web'),
      grants: [{ path: root, write: false }],
      codex: false,
    })
    try {
      const lobby = offices.lobby(),
        w = lobby.workspaces[0]
      offices.store.transaction(() => offices.mount(w.id, lobby.available[0].id, w.version))
      const origin = await api.listen({ host: '127.0.0.1', port: 0 })
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(origin + '/#entry=' + ticket)
      const dialog = page.getByRole('dialog')
      const button = (name: string) => dialog.getByRole('button', { name, exact: true })
      const open = async () => {
        await page.getByRole('button', { name: '项目中心', exact: true }).click()
        await button('项目预览').click()
        await expect(dialog.getByLabel('静态目录')).toHaveValue('.')
      }
      await open()
      await expect(dialog).toContainText('还没有预览记录')
      await button('添加页面').click()
      await dialog.getByLabel('页面路径 2').fill('/../outside')
      await button('运行预览').click()
      await expect(dialog.getByRole('alert')).toContainText('站内路径')
      await button('移除页面 2').click()
      await dialog.getByLabel('目标元素 1').fill('h1')
      await dialog.getByLabel('包含文案 1').fill('松林周末')
      await dialog.getByLabel('检查页面和目标元素水平溢出').uncheck()
      await dialog.getByLabel('npm test').check()
      await button('运行预览').click()
      await expect(dialog.getByRole('alert')).toContainText('信任')
      await dialog.getByLabel('npm test').uncheck()
      const scripts = dialog.getByLabel('允许在离线浏览器执行本地页面脚本')
      await expect(scripts).not.toBeChecked()
      await scripts.check()
      await expect(dialog.getByText('准备固定版本镜像')).toHaveCount(0)
      await button('运行预览').click()
      await expect(dialog.getByRole('alert')).toContainText('信任')
      await dialog.getByLabel('信任此仓库并允许隔离执行').check()
      await scripts.uncheck()
      await scripts.check()
      await expect(dialog.getByLabel('信任此仓库并允许隔离执行')).not.toBeChecked()
      await dialog.getByLabel('信任此仓库并允许隔离执行').check()
      await button('运行预览').click()
      await expect(dialog).toContainText('2 / 2 项通过')
      const image = dialog.getByRole('img', { name: /截图/ })
      await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(1440)
      await dialog.getByRole('button', { name: /手机端/ }).click()
      await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(390)
      await dialog.getByLabel('后续工单启用这套验收条件').check()
      await dialog.getByLabel('信任此仓库并允许隔离执行').check()
      await button('保存方案').click()
      await expect(dialog).toContainText('已保存方案 v1')
      await button('关闭').click()
      await open()
      await expect(dialog.getByLabel('包含文案 1')).toHaveValue('松林周末')
      await expect(scripts).toBeChecked()
      await expect(dialog.getByLabel('后续工单启用这套验收条件')).toBeChecked()
      await expect(dialog).toContainText('2 / 2 项通过')
      await page.setViewportSize({ width: 360, height: 800 })
      await expect(dialog.getByLabel('页面路径 1')).toBeVisible()
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
      expect(
        await dialog.locator('.sheet-content').evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true)
      expect(errors).toEqual([])
    } finally {
      await page.close()
      await api.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
