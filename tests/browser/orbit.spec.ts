import { Vector3 } from 'three'
import type { Page } from '@playwright/test'
import { Lens } from '../../apps/web/src/scene/camera.js'
import { layout, localToWorld, portraitLayout } from '../../apps/web/src/scene/layout.js'
import { expect, test } from './fixtures.js'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const home = (page: Page) => button(page, '恢复初始视角')
const label = (page: Page) =>
  page
    .locator('[data-seat-id]')
    .first()
    .evaluate((el: HTMLElement) => ({
      x: parseFloat(el.style.left),
      y: parseFloat(el.style.top),
    }))
async function scene(page: Page) {
  await expect(page.locator('[data-seat-id]:visible')).toHaveCount(3)
  const box = await page.locator('canvas.pine-world').boundingBox()
  if (!box) throw Error('三维场景未启动')
  return box
}

// Project real monitor coordinates through the public camera, then click
// through the canvas. No scene state or pick handlers are mocked.
function screenPoint(box: Awaited<ReturnType<typeof scene>>, index: number, yaw = 0) {
  const plan = layout(3, portraitLayout(3, box.width, box.height))
  const lens = new Lens(plan)
  lens.resize(box.width, box.height)
  if (yaw) lens.rotate(yaw - lens.overview().rotation.y)
  // The employee's head obscures the right half of the centre screen
  // from a level camera. Use the exposed title area at the left.
  const monitor = localToWorld(plan.seats[index], yaw ? 0.215 : -0.34, yaw ? -0.91 : -0.826)
  const p = new Vector3(monitor.x, 1.32, monitor.z).project(lens.overview())
  return { x: box.x + ((1 + p.x) * box.width) / 2, y: box.y + ((1 - p.y) * box.height) / 2 }
}

// Side and rear views align to the walls. A staggered row keeps its depth
// offsets, so compare projected distances rather than coincident labels.
async function alignmentError(
  page: Page,
  box: Awaited<ReturnType<typeof scene>>,
  yaw: number,
  pitchDelta = 0,
) {
  const plan = layout(3)
  const lens = new Lens(plan)
  lens.resize(box.width, box.height)
  lens.rotate(yaw - lens.overview().rotation.y, pitchDelta)
  const camera = lens.overview()
  const expected = plan.seats.map(
    (seat) => (new Vector3(seat.x, 1.26, seat.z).project(camera).x * box.width) / 2,
  )
  const x = await page
    .locator('[data-seat-id]')
    .evaluateAll((labels) => labels.map((el) => parseFloat((el as HTMLElement).style.left)))
  return Math.max(...expected.map((p, i) => Math.abs(x[i] - x[1] - (p - expected[1]))))
}

async function pick(page: Page, point: { x: number; y: number }, id: string) {
  await page.mouse.click(point.x, point.y)
  const d = page.getByRole('dialog', { name: '工位屏幕' })
  await expect(d.locator('.agent-desktop')).toHaveAttribute('data-employee-id', id)
  await d.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(d).toHaveCount(0)
}

async function reset(page: Page, start: Awaited<ReturnType<typeof label>>) {
  await home(page).click()
  await expect(home(page)).toHaveAttribute('data-changed', 'false')
  await expect(page.locator('.zoom-tools [aria-label="还原视角"]')).toHaveText('100%')
  await expect.poll(() => label(page)).toEqual(start)
}

test.use({ contextOptions: { reducedMotion: 'reduce' } })

test('拖动画面环绕，平移、缩放和恢复正面，显示器正反两面均可点选', async ({ page, studio }) => {
  await studio.open(page)
  const box = await scene(page)
  const people = studio.office.team(studio.office.lobby().workspaces[0].id)
  const front = screenPoint(box, 1)
  const start = await label(page)
  await pick(page, front, people[1].id)
  await page.mouse.move(front.x, front.y)
  await page.mouse.down()
  await page.mouse.move(front.x - box.width * 0.32, front.y + 70, { steps: 10 })
  await page.mouse.up()
  await expect(home(page)).toHaveAttribute('data-changed', 'true')
  await expect.poll(() => label(page)).not.toEqual(start)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await reset(page, start)

  await page.mouse.move(front.x, front.y)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(front.x + 45, front.y + 26, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect.poll(() => label(page)).toEqual({ x: start.x + 45, y: start.y + 26 })
  await page.mouse.wheel(0, -180)
  await expect(page.locator('.zoom-tools [aria-label="还原视角"]')).not.toHaveText('100%')
  await reset(page, start)
  await button(page, '旋转工具').click()
  await button(page, '向左旋转').click()
  await expect.poll(() => label(page)).not.toEqual(start)
  await button(page, '向右旋转').click()
  await expect.poll(() => label(page)).toEqual(start)
  for (let i = 0; i < 6; i++) await button(page, '向右旋转').click()
  await button(page, '对正视角').click()
  await expect.poll(() => alignmentError(page, box, Math.PI)).toBeLessThanOrEqual(1)
  await pick(page, screenPoint(box, 2, Math.PI), people[2].id)
  await reset(page, start)
})

test('展开后横拖容忍小幅上下抖动，主动倾斜仍可调节俯角', async ({ page, studio }) => {
  await studio.open(page)
  const prior = await scene(page)
  const original = await label(page)
  await button(page, '展开场景').click()
  // The stage already spans the viewport. Expand removes the floating
  // ticket bar without changing the camera or its world-space projection.
  await expect(page.locator('.studio-shelf')).toHaveCount(0)
  expect(prior.width).toBe(page.viewportSize()!.width)
  await expect.poll(() => label(page)).toEqual(original)
  const box = await scene(page)
  const start = await label(page)
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 180, y + 5, { steps: 6 })
  await expect.poll(() => label(page)).not.toEqual(start)
  await page.mouse.move(x, y - 6, { steps: 6 })
  await expect.poll(() => label(page)).toEqual(start)
  await page.mouse.move(x, y + 100, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await label(page)).y).not.toEqual(start.y)
  await reset(page, start)
})

test('高俯角停在 85° 自动对正侧面，自由转动后可以手动对正', async ({ page, studio }) => {
  await studio.open(page)
  const box = await scene(page)
  const x = box.x + box.width * 0.66,
    y = box.y + box.height * 0.27
  async function drag(degrees: number, dy: number) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - (box.width * 0.67 * degrees) / 180, y + dy * box.height, { steps: 10 })
    await page.mouse.up()
  }
  const sideError = () => alignmentError(page, box, Math.PI / 2, 0.43 * 1.68)
  await drag(85, 0.43)
  await expect.poll(sideError).toBeLessThanOrEqual(1)
  const aligned = await label(page)
  await expect(page.locator('[data-seat-id]:visible')).toHaveCount(3)
  const header = await page.locator('header').boundingBox()
  const bar = await page.locator('.stage-top').boundingBox()
  for (const plate of await page.locator('[data-seat-id]').all()) {
    const box = (await plate.boundingBox())!
    expect(box.y).toBeGreaterThan(header!.y + header!.height)
    expect(box.y + box.height).toBeLessThan(bar!.y)
    await plate.click({ trial: true })
  }
  await drag(26, 0)
  await expect.poll(sideError).toBeGreaterThan(5)
  await button(page, '旋转工具').click()
  await button(page, '对正视角').click()
  await expect.poll(() => label(page)).toEqual(aligned)
  await expect.poll(sideError).toBeLessThanOrEqual(1)
  await expect(page.locator('.zoom-tools [aria-label="还原视角"]')).toHaveText('100%')
})

test.describe('触控总览', () => {
  test.use({ viewport: { width: 390, height: 840 }, hasTouch: true, isMobile: true })
  test('单指拖动不误触工位，双指可平移和缩放', async ({ page, studio }) => {
    await studio.open(page)
    const box = await scene(page)
    const start = await label(page)
    const finger = await page.context().newCDPSession(page)
    const move = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: [number, number][]) =>
      finger.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({
          x: box.x + x * box.width,
          y: box.y + y * box.height,
          id,
        })),
      })
    try {
      await move('touchStart', [0.55, 0.55])
      await move('touchMove', [0.44, 0.62])
      await move('touchMove', [0.21, 0.67])
      await move('touchEnd')
      await expect(home(page)).toHaveAttribute('data-changed', 'true')
      await expect.poll(() => label(page)).not.toEqual(start)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await reset(page, start)
      await move('touchStart', [0.25, 0.59], [0.67, 0.59])
      await move('touchMove', [0.32, 0.65], [0.74, 0.65])
      await expect.poll(async () => (await label(page)).x).toBeGreaterThan(start.x + 9)
      await expect(page.locator('.zoom-tools [aria-label="还原视角"]')).toHaveText('100%')
      await expect.poll(async () => (await label(page)).y).toBeGreaterThan(start.y + 7)
      await move('touchMove', [0.12, 0.65], [0.82, 0.65])
      await move('touchEnd')
      await expect(page.locator('.zoom-tools [aria-label="还原视角"]')).not.toHaveText('100%')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await reset(page, start)
    } finally {
      await finger.detach()
    }
  })
})
