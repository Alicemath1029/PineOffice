import { test as base, expect, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createApp } from '../../apps/server/http/app.js'

type Studio = {
  origin: string
  open(page: Page): Promise<void>
  office: Awaited<ReturnType<typeof createApp>>['offices']
  disconnect(): void
}

export const test = base.extend<{ studio: Studio }>({
  studio: async ({}, use) => {
    const data = await mkdtemp(join(tmpdir(), 'pine-e2e-'))
    try {
      const { api, ticket, offices } = await createApp({
        storage: 'git',
        data,
        web: resolve('dist/web'),
        codex: false,
      })
      const errors: string[] = []
      try {
        const origin = await api.listen({ host: '127.0.0.1', port: 0 })
        await use({
          origin,
          office: offices,
          disconnect() {
            api.server.closeAllConnections()
          },
          async open(page) {
            page.on('pageerror', (error) => errors.push(error.message))
            await page.goto(origin + '/#entry=' + ticket)
            await expect(page.locator('header')).toContainText('本地已连接')
            await expect(page).toHaveURL(origin + '/')
          },
        })
        expect(errors, '页面未捕获异常').toEqual([])
      } finally {
        await api.close()
      }
    } finally {
      await rm(data, { recursive: true, force: true })
    }
  },
})

export { expect }
