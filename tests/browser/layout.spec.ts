import { test, expect } from './fixtures.js'
import type { Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function checkTools(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const stage = document.querySelector('.stage')!.getBoundingClientRect()
        return Array.from(document.querySelectorAll<HTMLElement>('.stage-top button,.stage-bottom button'))
          .filter((el) => {
            if (!el.getClientRects().length) return false
            const box = el.getBoundingClientRect()
            return (
              box.left < stage.left ||
              box.right > stage.right ||
              box.bottom > stage.bottom ||
              box.top < stage.top ||
              el.scrollHeight > el.clientHeight + 1 ||
              el.scrollWidth > el.clientWidth + 1
            )
          })
          .map((el) => el.getAttribute('aria-label') || el.textContent)
      }),
    )
    .toEqual([])
}

test('调节总览比例并还原，巡视与特写按钮不裁字', async ({ page, studio }) => {
  await studio.open(page)
  const reset = button(page, '还原视角')
  const smaller = button(page, '缩小场景')
  await expect(button(page, '走近小屿')).toBeVisible()
  await expect(smaller).toBeDisabled()
  await button(page, '放大场景').click()
  await expect(reset).toHaveText('120%')
  await expect(smaller).toBeEnabled()
  await button(page, '走近阿青').click()
  await checkTools(page)
  await button(page, '返回办公室').click()
  await expect(reset).toHaveText('120%')
  await smaller.click()
  await expect(reset).toHaveText('100%')
  await page.mouse.move(300, 340)
  await page.mouse.wheel(0, -160)
  await expect(reset).not.toHaveText('100%')
  await reset.click()
  await expect(reset).toHaveText('100%')
  await expect(smaller).toBeDisabled()
  await button(page, '巡视').click()
  await checkTools(page)
  await page.keyboard.press('Escape')
  await expect(button(page, '总览')).toHaveAttribute('aria-pressed', 'true')
})

test('窄屏全景和工具栏可用，三位员工和第一张待办同时可见', async ({ page, studio }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await studio.open(page)
  await expect(button(page, '走近小屿')).toBeVisible()
  await expect(page.locator('.person')).toHaveCount(3)
  for (const item of await page.locator('.person').all()) await expect(item).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.task-link').first()).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.toys img')).toHaveCount(3)
  for (const img of await page.locator('.toys img').all()) {
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(144)
  }
  for (const width of [320, 360, 390, 565, 801, 920, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(button(page, '展开场景')).toBeInViewport({ ratio: 1 })
    await checkTools(page)
    await button(page, '走近小屿').click()
    await checkTools(page)
    await button(page, '返回办公室').click()
    await expect(page.locator('.stage .toys')).toBeVisible()
  }
})
