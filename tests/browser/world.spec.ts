import { build } from 'esbuild'
import { test, expect } from '@playwright/test'
import type { auditRooms } from '../scene/world-audit.js'

test('共享房间的双向镜头逐帧保持每个三维物体的世界坐标', async ({ page }) => {
  const result = await build({
    entryPoints: ['tests/scene/world-audit.ts'],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'rooms',
  })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' || /INVALID_OPERATION|INVALID_VALUE/.test(message.text()))
      errors.push(message.text())
  })
  await page.addScriptTag({ content: result.outputFiles[0].text })
  const report = await page.evaluate(() =>
    (
      window as Window & typeof globalThis & { rooms: { auditRooms: typeof auditRooms } }
    ).rooms.auditRooms(),
  )
  expect(report.frames).toBe(99)
  expect(report.objects).toBeGreaterThan(100)
  expect(errors).toEqual([])
})
