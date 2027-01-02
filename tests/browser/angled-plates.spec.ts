import { Vector3 } from 'three'
import { Lens } from '../../apps/web/src/scene/camera.js'
import { layout } from '../../apps/web/src/scene/layout.js'
import { test, expect } from './fixtures.js'

test('接近正侧面时木框遮住窗景，松手后总览对正两侧地台', async ({ page, studio }) => {
  await page.setViewportSize({ width: 1366, height: 566 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.setFixedTime(new Date('2026-12-31T22:00:00+08:00'))
  await studio.open(page)
  await expect(page.locator('[data-seat-id]:visible')).toHaveCount(3)
  const canvas = page.locator('canvas.pine-world')
  const { x, y, width, height } = (await canvas.boundingBox())!
  const yaw = () => canvas.evaluate((c) => parseFloat(getComputedStyle(c).getPropertyValue('--azimuth')))
  for (const side of [1, -1]) {
    const angle = (side * 81 * Math.PI) / 180
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width * (0.5 - side * 0.67 * 0.45), y + height / 2, { steps: 8 })
    await expect.poll(yaw).toBeCloseTo(-angle, 2)
    if (side > 0) {
      // Across the rear jamb only the dark wood should be visible. Previously
      // the lake and its bright reflections protruded behind the right post.
      const plan = layout(3)
      const lens = new Lens(plan)
      lens.resize(width, height)
      lens.rotate(angle)
      const p = new Vector3(plan.halfWidth, 2.55, plan.back - 0.08).project(lens.overview())
      const encoded = (await canvas.screenshot()).toString('base64')
      const rgb = await page.evaluate(
        async ({ encoded, u, v }) => {
          const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
          const frame = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
          const ctx = new OffscreenCanvas(frame.width, frame.height).getContext('2d')!
          ctx.drawImage(frame, 0, 0)
          frame.close()
          return [...ctx.getImageData(u, v, 1, 1).data].slice(0, 3)
        },
        { encoded, u: (width * (1 + p.x)) / 2, v: (height * (1 - p.y)) / 2 },
      )
      expect(Math.max(...rgb), JSON.stringify(rgb)).toBeLessThan(60)
    }
    await page.mouse.up()
    await expect.poll(yaw).toBeCloseTo((-side * Math.PI) / 2, 5)
    await page.getByRole('button', { name: '恢复初始视角' }).click()
    await expect.poll(yaw).toBeCloseTo(0, 5)
  }
})

test('夜间总览左右旋转 36° 后，姓名牌仍指向自己的工位', async ({ page, studio }) => {
  await page.setViewportSize({ width: 1366, height: 566 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.setFixedTime(new Date('2026-12-31T22:00:00+08:00'))
  await studio.open(page)
  const plates = page.locator('[data-seat-id]:visible')
  await expect(plates).toHaveCount(3)
  const { x, y, width, height } = (await page.locator('canvas.pine-world').boundingBox())!
  const plan = layout(3)
  const start = { x: x + width * 0.5, y: y + height * 0.69 }
  for (const direction of [1, -1]) {
    // Two independent drags exercise the shallowest pitch, without relying
    // on a diagonal drag clearing the horizontal-orbit dead zone.
    for (const [dx, dy] of [
      [(-direction * width * 0.67 * 36) / 180, 0],
      [0, -height * 0.36],
    ]) {
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + dx, start.y + dy, { steps: 6 })
      await page.mouse.up()
    }
    const lens = new Lens(plan)
    lens.resize(width, height)
    lens.rotate((direction * Math.PI) / 5, -1)
    const camera = lens.overview()
    const near = direction > 0 ? 2 : 0
    await expect(plates.nth(near)).toHaveAttribute('data-edge', direction > 0 ? 'right' : 'left')
    const scale = lens.pixelsPerUnit
    for (const [i, seat] of plan.seats.entries()) {
      const label = plates.nth(i)
      const head = new Vector3(seat.x, 1.3, seat.z).project(camera)
      const hx = x + ((1 + head.x) * width) / 2,
        hy = y + ((1 - head.y) * height) / 2
      const box = (await label.boundingBox())!
      if (i === near || i === 1) {
        const sign = i === near ? direction : -direction
        const tip = sign > 0 ? box.x : box.x + box.width
        expect(sign * (tip - hx)).toBeGreaterThan(scale * 0.23)
        expect(Math.abs(tip - hx)).toBeLessThan(scale * 0.6)
        expect(Math.abs(box.y + box.height / 2 - hy)).toBeLessThan(12)
      } else {
        expect(Math.abs(box.x + box.width / 2 - hx)).toBeLessThan(2)
        expect(box.y + box.height).toBeLessThan(hy)
      }
      await label.click({ trial: true })
    }
    await page.getByRole('button', { name: '恢复初始视角' }).click()
    await expect(plates.nth(near)).toHaveAttribute('data-edge', '')
  }
})
