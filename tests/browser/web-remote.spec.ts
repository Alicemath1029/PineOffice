import { test, expect } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { httpsStudio } from './https.js'

test.use({ ignoreHTTPSErrors: true })
test('移动 Web · 独立入口、网络恢复、会话切换与退出 @no-webgl', async ({ page, context }) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-remote-'))
  try {
    const app = await httpsStudio({ storage: 'git', data, web: resolve('dist/web'), codex: false })
    const { origin } = app
    try {
      const writes: string[] = []
      page.on('request', (request) => {
        if (request.method() !== 'GET') writes.push(new URL(request.url()).pathname)
      })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const open = async (link: string) => {
        const field = page.getByLabel('本站访问链接')
        await expect(field).toHaveAttribute('type', 'password')
        await field.evaluate((node, entry) => {
          ;(node as HTMLInputElement).value = entry
        }, link)
        await button('打开工作室').tap()
      }
      const connected = () => expect(page.locator('header')).toContainText('服务器已连接')
      const logout = async () => {
        await button('项目中心').tap()
        await button('访问权限').tap()
        await button('退出此设备').tap()
        await expect(page.getByLabel('本站访问链接')).toBeVisible()
      }
      await page.goto(origin)
      const manifest = await context.request.get(origin + '/app.webmanifest')
      expect(manifest.headers()['content-type']).toContain('application/manifest+json')
      expect(await manifest.json()).toMatchObject({ start_url: '/', scope: '/', display: 'standalone' })
      await open('https://other.example/#entry=' + app.ticket)
      await expect(page.getByText('请粘贴本站的完整访问链接。')).toBeVisible()
      expect(writes).toEqual([])
      const entry = origin + '/#entry=' + app.ticket
      await open(entry)
      await connected()
      expect(page.url() === origin + '/').toBe(true)
      const cookies = await context.cookies(origin + '/api/session')
      expect(cookies.some((c) => c.httpOnly && c.secure && c.sameSite === 'Strict')).toBe(true)
      await context.setOffline(true)
      await expect(page.locator('header')).toContainText('重连中')
      const resumed = page.waitForResponse((res) => res.url().includes('/state?') && res.ok())
      await context.setOffline(false)
      await resumed
      await connected()
      expect(writes).toEqual(['/api/session'])
      const second = await context.newPage()
      await second.goto(origin)
      await expect(second.locator('header')).toContainText('服务器已连接')
      await logout()
      await open(entry)
      await expect(page.getByText(/入口已使用或过期/)).toBeVisible()
      await open(origin + '/#entry=' + app.issueEntry!())
      await connected()
      await second.bringToFront()
      await expect(second.getByLabel('本站访问链接')).toBeVisible()
      await page.bringToFront()
      await connected()
      await logout()
    } finally {
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})
