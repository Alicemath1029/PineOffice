import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.js'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const home = (page: Page) => button(page, '还原工位视角')
const labels = (page: Page) =>
  page.locator('[data-seat-id]').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { left, top } = (node as HTMLElement).style
      return [left, top]
    }),
  )

async function enter(page: Page) {
  await button(page, '走近阿青').click()
  await expect(home(page)).toHaveAttribute('data-changed', 'false')
  const box = await page.locator('canvas.pine-world').boundingBox()
  if (!box) throw Error('未进入三维工位')
  return box
}

test.use({ contextOptions: { reducedMotion: 'reduce' } })

async function timberMargins(page: Page, rows: number[], from: number, to: number) {
  // Sample the visible timber, not just the outer geometry. A pale end
  // face can blend into the backdrop even when the camera is square.
  const png = await page.locator('canvas.pine-world').screenshot()
  return page.evaluate(
    async ({ encoded, rows, from, to }) => {
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
      const frame = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const { width, height } = frame
      const g = new OffscreenCanvas(width, height).getContext('2d')!
      g.drawImage(frame, 0, 0)
      frame.close()
      return rows.map((y) => {
        const row = g.getImageData(0, y, width, 1).data
        const isWood = (x: number) => row[x * 4] - row[x * 4 + 2] > 22 && row[x * 4 + 1] < 130
        const margin = (right: boolean) => {
          for (let i = from; i < to; i++) if (isWood(right ? width - 1 - i : i)) return i
          throw new Error('未找到木饰边，采样行 ' + y)
        }
        return [margin(false), margin(true)]
      })
    },
    { encoded: png.toString('base64'), rows, from, to },
  )
}

test('室内取景的左右窗框保持竖直', async ({ page, studio }) => {
  await page.setViewportSize({ width: 1290, height: 552 })
  await page.clock.setFixedTime(new Date('2026-12-28T12:00:00+08:00'))
  await studio.open(page)
  await expect(button(page, '走近阿青')).toBeVisible()
  // Isolate the two mullions either side of the central desk, below
  // the blinds and above the first monitor. Check each edge independently.
  const edges = await timberMargins(page, [82, 124, 166, 208], 385, 455)
  for (const side of [0, 1]) {
    const samples = edges.map((row) => row[side])
    expect(Math.max(...samples) - Math.min(...samples), JSON.stringify(edges)).toBeLessThanOrEqual(1)
  }
})

test('整屋取景的两侧木梁和墙脚上下对齐', async ({ page, studio }) => {
  await page.setViewportSize({ width: 1290, height: 552 })
  await page.clock.setFixedTime(new Date('2026-12-28T12:00:00+08:00'))
  await studio.open(page)
  await button(page, '整屋取景').click()
  await expect(button(page, '工位取景')).toBeVisible()
  await expect(button(page, '恢复初始视角')).toHaveAttribute('data-changed', 'true')
  const edges = await timberMargins(page, [90, 195, 285, 420, 463], 0, 430)
  const margins = edges.flat()
  expect(Math.max(...margins) - Math.min(...margins), JSON.stringify(edges)).toBeLessThanOrEqual(1)
})

test('三维场景加载完成前不接受旋转和缩放，首次点击生效', async ({ page, studio }) => {
  let resume!: () => void
  const loading = new Promise<void>((resolve) => {
    resume = resolve
  })
  await page.route(/\/assets\/OfficeScene-[^/]+\.js$/, async (route) => {
    await loading
    await route.continue()
  })
  const opening = studio.open(page)
  const right = button(page, '向右旋转')
  const zoom = button(page, '放大场景')
  try {
    await expect(page.getByText('正在布置工位…')).toBeVisible()
    await expect(right).toBeHidden()
    await expect(zoom).toBeHidden()
  } finally {
    resume()
    await opening
  }
  await button(page, '旋转工具').click()
  await right.click()
  await expect(button(page, '恢复初始视角')).toHaveAttribute('data-changed', 'true')
  await zoom.click()
  await expect(button(page, '还原视角')).toHaveText('120%')
})

test('工位可环绕一圈、俯仰和复位，拖动不误触，返回后保留总览角度和缩放', async ({ page, studio }) => {
  await studio.open(page)
  await button(page, '旋转工具').click()
  await button(page, '向右旋转').click()
  await expect(button(page, '恢复初始视角')).toHaveAttribute('data-changed', 'true')
  await button(page, '放大场景').click()
  await expect(button(page, '还原视角')).toHaveText('120%')
  const baseline = await labels(page)
  const box = await enter(page)
  const reset = home(page)
  const drag = async (dx: number, dy: number) => {
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2
    await page.mouse.move(x - dx / 2, y - dy / 2)
    await page.mouse.down()
    await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 8 })
    await page.mouse.up()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  // Two same-direction half turns pass the back of the desk and return to the starting angle.
  const dx = await page.locator('canvas.pine-world').evaluate((el) => el.clientWidth * 0.67)
  await drag(dx, 0)
  await expect(reset).toHaveAttribute('data-changed', 'true')
  await drag(dx, 0)
  await expect(reset).toHaveAttribute('data-changed', 'false')
  await drag(0, 125)
  await expect(reset).toHaveAttribute('data-changed', 'true')
  await page.mouse.wheel(0, -150)
  await expect(button(page, '还原视角')).not.toHaveText('100%')
  await reset.click()
  await expect(button(page, '还原视角')).toHaveText('100%')
  await expect(reset).toHaveAttribute('data-changed', 'false')
  await button(page, '旋转工具').click()
  const right = button(page, '向右旋转工位')
  for (let i = 0; i < 12; i++) {
    await right.click()
    await expect(reset).toHaveAttribute('data-changed', i === 11 ? 'false' : 'true')
  }
  await button(page, '向左旋转工位').click()
  await expect(reset).toHaveAttribute('data-changed', 'true')
  await button(page, '查看电脑').click()
  const screen = page.getByRole('dialog', { name: '工位屏幕' })
  await expect(screen.getByRole('button', { name: '查看阿青的电脑', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await screen.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(reset).toHaveAttribute('data-changed', 'true')
  await button(page, '返回办公室').click()
  await expect(button(page, '还原视角')).toHaveText('120%')
  await expect.poll(() => labels(page)).toEqual(baseline)
})

test('工位滚轮缩小先恢复默认比例，再返回原全景与姓名牌焦点', async ({ page, studio }) => {
  await studio.open(page)
  await button(page, '旋转工具').click()
  await button(page, '向右旋转').click()
  await button(page, '放大场景').click()
  const scale = button(page, '还原视角')
  await expect(scale).toHaveText('120%')
  const baseline = await labels(page)
  for (const magnify of [false, true]) {
    const box = await enter(page)
    await expect(scale).toHaveText('100%')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    if (magnify) {
      await page.mouse.wheel(0, -150)
      await expect(scale).not.toHaveText('100%')
      await page.mouse.wheel(0, 150)
      await expect(scale).toHaveText('100%')
      await expect(button(page, '返回办公室')).toBeVisible()
    }
    await page.mouse.wheel(0, 100)
    await expect(button(page, '走近阿青')).toBeFocused()
    await expect(scale).toHaveText('120%')
    await expect.poll(() => labels(page)).toEqual(baseline)
  }
})

test('窗景随本地时间明暗变化，切回应用保留工位镜头', async ({ page, studio }) => {
  const noon = new Date('2026-12-28T12:00:00+08:00')
  await page.clock.setFixedTime(noon)
  await studio.open(page)
  await enter(page)
  await button(page, '旋转工具').click()
  await button(page, '向右旋转工位').click()
  await page.keyboard.press('Escape')
  await expect(button(page, '向右旋转工位')).toBeHidden()
  await expect(button(page, '返回办公室')).toBeVisible()
  await button(page, '放大场景').click()
  await expect(button(page, '还原视角')).toHaveText('115%')
  const canvas = page.locator('canvas.pine-world')
  const original = await canvas.elementHandle()
  if (!original) throw Error('工位画布未加载')
  // Sample the rendered frame, including the windows, without relying on
  // WebGL preserving its drawing buffer or on exact GPU-specific pixels.
  const brightness = async () => {
    const png = await canvas.screenshot()
    return page.evaluate(async (encoded) => {
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
      const frame = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const g = new OffscreenCanvas(32, 24).getContext('2d')!
      g.drawImage(frame, 0, 0, 32, 24)
      frame.close()
      const pixels = g.getImageData(0, 0, 32, 24).data
      let total = 0
      for (let i = 0; i < pixels.length; i += 4) total += pixels[i] + pixels[i + 1] + pixels[i + 2]
      return total / (32 * 24 * 3)
    }, png.toString('base64'))
  }
  const resume = async (at: Date) => {
    await page.clock.setFixedTime(at)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  }
  const day = await brightness()
  await resume(new Date('2026-12-28T22:00:00+08:00'))
  await expect.poll(brightness).toBeLessThan(day - 8)
  await resume(noon)
  await expect.poll(brightness).toBeGreaterThan(day - 3)
  expect(await original.evaluate((el) => el.isConnected)).toBe(true)
  await expect(home(page)).toHaveAttribute('data-changed', 'true')
  await expect(button(page, '还原视角')).toHaveText('115%')
})

test.describe('触控工位', () => {
  test.use({ viewport: { width: 390, height: 840 }, hasTouch: true, isMobile: true })
  test('单指拖动旋转工位不打开电脑，触屏可还原', async ({ page, studio }) => {
    await studio.open(page)
    const box = await enter(page)
    const finger = await page.context().newCDPSession(page)
    const move = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0) =>
      finger.send('Input.dispatchTouchEvent', {
        type,
        touchPoints:
          type === 'touchEnd' ? [] : [{ id: 0, x: box.x + x * box.width, y: box.y + 0.52 * box.height }],
      })
    try {
      await move('touchStart', 0.72)
      await move('touchMove', 0.54)
      await move('touchMove', 0.24)
      await move('touchEnd')
    } finally {
      await finger.detach()
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(home(page)).toHaveAttribute('data-changed', 'true')
    await home(page).tap()
    await expect(home(page)).toHaveAttribute('data-changed', 'false')
  })
})
