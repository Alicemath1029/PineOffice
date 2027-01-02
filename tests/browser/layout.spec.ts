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
  await expect(page.locator('.nameplate')).toHaveCount(3)
  for (const plate of await page.locator('.nameplate').all())
    await expect(plate).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.task-link').first()).toBeInViewport({ ratio: 1 })
  await button(page, '团队').click()
  await expect(page.locator('.person')).toHaveCount(3)
  for (const item of await page.locator('.person').all()) await expect(item).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.task-link').first()).toBeInViewport({ ratio: 1 })
  await button(page, '收起工作台').click()
  await expect(page.locator('.toys')).toBeHidden()
  await button(page, '互动').click()
  await expect(page.locator('.toys')).toBeVisible()
  await expect(page.locator('.toys img')).toHaveCount(3)
  for (const img of await page.locator('.toys img').all()) {
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(144)
  }
  await button(page, '互动').click()
  await expect(page.locator('.toys')).toBeHidden()
  for (const width of [320, 360, 390, 565, 801, 920, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(button(page, '展开场景')).toBeInViewport({ ratio: 1 })
    await checkTools(page)
    await button(page, '互动').click()
    await expect(page.locator('.stage .toys')).toBeVisible()
    await checkTools(page)
    await button(page, '走近小屿').click()
    await expect(page.locator('.stage .toys')).toBeHidden()
    await checkTools(page)
    await button(page, '返回办公室').click()
    await expect(button(page, '互动')).toBeVisible()
    await expect(page.locator('.stage .toys')).toBeHidden()
  }
})

test.describe('触屏办公室', () => {
  test.use({ hasTouch: true, isMobile: true, contextOptions: { reducedMotion: 'reduce' } })

  test('六人团队横竖屏切换时姓名牌可点，控制条和搜索按钮不裁字', async ({ page, studio }) => {
    const o = studio.office
    const workspace = o.lobby().workspaces[0].id
    for (const [name, role] of [
      ['小岚', '交互设计师'],
      ['林舟', '前端工程师'],
      ['北辰', '审查员'],
    ]) {
      o.store.transaction(() => o.hire(workspace, name, role, o.store.office(workspace).version))
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await studio.open(page)
    const plates = page.locator('.nameplate')
    const search = button(page, '全局搜索')
    for (const [width, height] of [
      [320, 740],
      [397, 844],
      [430, 844],
      [801, 390],
      [844, 390],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height })
      await checkTools(page)
      await expect(plates).toHaveCount(6)
      await expect
        .poll(
          () =>
            plates.evaluateAll((buttons) =>
              buttons
                .filter((el) => {
                  const box = el.getBoundingClientRect()
                  const target = document.elementFromPoint(
                    box.left + box.width / 2,
                    box.top + box.height / 2,
                  )
                  return box.width < 44 || box.height < 44 || !el.contains(target)
                })
                .map((el) => el.getAttribute('aria-label')),
            ),
          { message: width + 'px 下被遮挡的工位' },
        )
        .toEqual([])
      await expect(search).toBeVisible()
      await expect
        .poll(() =>
          search.evaluate((el) =>
            Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight),
          ),
        )
        .toBeLessThanOrEqual(1)
      if (width === 397 || width === 801) {
        await button(page, '走近小麦').tap()
        await expect(button(page, '查看电脑')).toBeVisible()
        await expect(page.locator('.dock-seat')).toContainText('小麦')
        await checkTools(page)
        for (const name of ['查看电脑', '返回办公室']) {
          const box = (await button(page, name).boundingBox())!
          expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
        }
        await button(page, '返回办公室').tap()
        await expect(button(page, '走近小麦')).toBeFocused()
      }
    }
  })
})
