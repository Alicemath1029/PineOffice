import type { Page } from '@playwright/test'
import { Vector3 } from 'three'
import { Lens } from '../../apps/web/src/scene/camera.js'
import { roomEnvelope } from '../../apps/web/src/scene/framing.js'
import { layout } from '../../apps/web/src/scene/layout.js'
import { expect, test } from './fixtures.js'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('整屋正面两端避开工具栏，地面沿门槛两端和中央都有贴地阴影', async ({ page, studio }) => {
  const width = 1181,
    height = 700
  await page.setViewportSize({ width, height })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.setFixedTime(new Date('2026-12-31T12:00:00+08:00'))
  await studio.open(page)
  await button(page, '整屋取景').click()
  await expect(page.locator('.studio-shelf')).toHaveCount(0)
  const plan = layout(3),
    lens = new Lens(plan)
  lens.resize(width, height)
  lens.toggleWholeRoom()
  const camera = lens.overview(),
    shell = roomEnvelope(plan)
  const sill = new Vector3(shell.halfWidth, shell.floor, shell.front).project(camera)
  const y = ((1 - sill.y) * height) / 2
  const tools = (await page.locator('.orbit-tools').boundingBox())!
  expect(y).toBeLessThan(tools.y)
  const png = await page.locator('canvas.pine-world').screenshot()
  const strips = await page.evaluate(
    async ({ base64, y, half }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const frame = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const ctx = new OffscreenCanvas(frame.width, frame.height).getContext('2d')!
      const center = frame.width / 2
      ctx.drawImage(frame, 0, 0)
      frame.close()
      // Average strips along the edge to avoid depending on a single
      // tile joint or GPU-specific antialiasing.
      return [-0.9, 0, 0.9].map((position) => {
        const x = Math.round(center + position * half)
        return [1, 12].map((offset) => {
          const row = ctx.getImageData(x - 12, Math.round(y) + offset, 24, 1).data
          let light = 0
          for (let i = 0; i < row.length; i += 4) light += row[i] + row[i + 1] + row[i + 2]
          return light / (3 * 24)
        })
      })
    },
    { base64: png.toString('base64'), y, half: (sill.x * width) / 2 },
  )
  for (const [contact, paving] of strips)
    expect(contact, JSON.stringify(strips)).toBeLessThan(paving * 0.92)
})

test('降级到工位列表后收起相机工具 @no-webgl', async ({ page, studio }) => {
  await studio.open(page)
  await expect(page.getByText(/已切换到工位列表/)).toBeVisible()
  await expect(page.locator('.orbit-tools')).toHaveCount(0)
  await expect(page.locator('.roster-grid button')).toHaveCount(3)
})

for (const phone of [false, true]) {
  test.describe(phone ? '手机取景' : '桌面取景', () => {
    test.use({
      viewport: phone ? { width: 360, height: 820 } : { width: 1366, height: 566 },
      isMobile: phone,
      hasTouch: phone,
      contextOptions: { reducedMotion: 'reduce' },
    })

    test('整屋保留朝向，走近员工再返回仍是整屋，指南针还原工位取景', async ({ page, studio }) => {
      await studio.open(page)
      const press = (name: string) => (phone ? button(page, name).tap() : button(page, name).click())
      const yaw = () =>
        page
          .locator('canvas.pine-world')
          .evaluate((c) => parseFloat(getComputedStyle(c).getPropertyValue('--azimuth')))
      const shelf = page.locator('.studio-shelf')
      const home = button(page, '恢复初始视角')
      await expect(shelf).toBeVisible()
      await expect(button(page, '走近阿青')).toBeVisible()
      if (!phone) {
        await press('放大场景')
        await expect(button(page, '还原视角')).toHaveText('120%')
      }
      await press('旋转工具')
      await press('45° 斜视')
      await expect(button(page, '45° 斜视')).toBeHidden()
      await expect.poll(yaw).toBeCloseTo(-Math.PI / 4, 4)
      if (phone) {
        // The front chair is close to the edge in the shifted view. Verify
        // the touch target before zooming out to fit the entire building.
        for (const name of ['走近小屿', '走近阿青', '走近小麦']) {
          await expect(button(page, name)).toBeInViewport({ ratio: 1 })
          await button(page, name).tap({ trial: true })
        }
      }
      await press('整屋取景')
      await expect(shelf).toHaveCount(0)
      if (!phone) await expect(button(page, '还原视角')).toHaveText('100%')
      await expect(button(page, '工位取景')).toBeVisible()
      await expect.poll(yaw).toBeCloseTo(-Math.PI / 4, 4)
      await expect(page.locator('[data-seat-id]:visible')).toHaveCount(3)
      if (phone) {
        for (const [width, height] of [
          [820, 360],
          [360, 820],
        ]) {
          await page.setViewportSize({ width, height })
          await expect.poll(yaw).toBeCloseTo(-Math.PI / 4, 4)
          await expect(button(page, '工位取景')).toBeVisible()
          await expect(shelf).toHaveCount(0)
        }
      }
      await press('走近阿青')
      await expect(button(page, '工位取景')).toHaveCount(0)
      if (phone) await press('返回办公室')
      else {
        await page.locator('.scene-dock.at-desk .dock-seat').hover()
        await page.mouse.wheel(0, 100)
      }
      await expect(button(page, '工位取景')).toBeVisible()
      await expect(shelf).toHaveCount(0)
      await expect.poll(yaw).toBeCloseTo(-Math.PI / 4, 4)
      await press('工位取景')
      await expect(shelf).toBeVisible()
      if (!phone) await expect(button(page, '还原视角')).toHaveText('120%')
      await press('整屋取景')
      await page.keyboard.press('Escape')
      await expect(shelf).toBeVisible()
      await press('整屋取景')
      await press('恢复初始视角')
      await expect(home).toHaveAttribute('data-changed', 'false')
      await expect(button(page, '整屋取景')).toBeVisible()
      await expect(shelf).toBeVisible()
      await expect.poll(yaw).toBeCloseTo(0, 4)
      await press('巡视')
      await expect(button(page, '整屋取景')).toHaveCount(0)
    })

    test('取景、旋转和展开按钮位于屏幕内，避开底部任务栏', async ({ page, studio }) => {
      await studio.open(page)
      const frames = phone
        ? [
            [320, 640],
            [390, 844],
            [667, 375],
            [711, 390],
            [844, 390],
          ]
        : [
            [1051, 800],
            [1181, 800],
            [1366, 566],
          ]
      for (const [width, height] of frames) {
        await page.setViewportSize({ width, height })
        await expect(button(page, '整屋取景')).toBeVisible()
        await expect(page.locator('.studio-shelf')).toBeVisible()
        for (const name of ['整屋取景', '恢复初始视角', '旋转工具', '展开场景']) {
          await expect(button(page, name), `${width}×${height} ${name}`).toBeInViewport({ ratio: 1 })
        }
        const frame = (await page.locator('.orbit-tools').boundingBox())!
        const shelf = (await page.locator('.studio-shelf').boundingBox())!
        if (width === 320) {
          expect(height - shelf.y).toBeLessThanOrEqual(165)
          for (const name of ['整屋取景', '旋转工具', '展开场景', '去工位', '新建工单']) {
            const target = await button(page, name).evaluate((el: HTMLElement) =>
              Math.min(el.offsetWidth, el.offsetHeight),
            )
            expect(target, name).toBeGreaterThanOrEqual(44)
          }
        }
        expect(
          frame.x >= shelf.x + shelf.width ||
            frame.y >= shelf.y + shelf.height ||
            frame.y + frame.height <= shelf.y,
          `${width}×${height} 取景工具与任务栏重叠`,
        ).toBe(true)
      }
      if (phone) {
        await page.setViewportSize({ width: 320, height: 740 })
        await button(page, '展开场景').tap()
        await expect(button(page, '收起场景')).toBeInViewport({ ratio: 1 })
        await button(page, '整屋取景').tap()
        await button(page, '工位取景').tap()
        await button(page, '收起场景').tap()
      }
    })
  })
}
