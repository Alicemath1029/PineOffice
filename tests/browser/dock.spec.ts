import type { Locator, Page } from '@playwright/test'
import { sampleTitle } from '../../packages/shared/index.js'
import { expect, test } from './fixtures.js'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('全景只突出一张待办，待验收优先于新草稿，标题和去工位指向同一工单', async ({ page, studio }) => {
  const { office } = studio
  const w = office.lobby().workspaces[0].id
  const [owner, other] = office.team(w)
  const original = office.snapshot(w).tasks[0]
  office.store.transaction(() => {
    office.store.run("UPDATE tasks SET status='in_review' WHERE id=?", original.id)
    office.newTask(w, { title: '稍后再做的草稿', employeeId: other.id })
  })
  await studio.open(page)
  const ticket = page.locator('.studio-tickets .task-link')
  await expect(ticket).toHaveCount(1)
  await expect(ticket).toContainText(sampleTitle)
  await expect(ticket).toContainText('待验收')
  await expect(button(page, '走近' + owner.name)).toContainText('待验收')
  await expect(button(page, '新建工单')).toBeEnabled()
  await expect(page.locator('.studio-prompt span')).toBeHidden()
  for (const width of [1051, 1181, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    const shelf = (await page.locator('.studio-shelf').boundingBox())!
    const orbit = (await page.locator('.orbit-tools').boundingBox())!
    const modes = (await page.locator('.mode-tools').boundingBox())!
    expect(shelf.x, '左侧视图不能遮挡待办').toBeGreaterThan(modes.x + modes.width)
    expect(shelf.x + shelf.width, '相机工具不能遮挡待办').toBeLessThan(orbit.x)
  }
  await ticket.click()
  await expect(page.getByRole('dialog')).toContainText(sampleTitle)
  await button(page, '关闭').click()
  await button(page, '去工位').click()
  const summary = page.locator('.dock-seat')
  await expect(summary).toContainText(owner.name)
  await expect(summary).toContainText(sampleTitle)
  await expect(button(page, '查看电脑')).toBeVisible()
  await expect(button(page, '查看工单')).toBeVisible()
  await expect(button(page, '展开工单')).toBeHidden()
  await button(page, '返回办公室').click()
  await expect(button(page, '走近' + owner.name)).toBeFocused()
})

async function swipe(target: Locator, dx: number, dy: number) {
  const page = target.page()
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  const finger = await page.context().newCDPSession(page)
  try {
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await finger.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + dx, y: y + dy }],
    })
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await finger.detach()
  }
}

test.describe('手机工位摘要', () => {
  test.use({
    viewport: { width: 320, height: 740 },
    isMobile: true,
    hasTouch: true,
    contextOptions: { reducedMotion: 'reduce' },
  })
  test('仅把手响应上下滑动，横滑不换人，长标题可以进入工单读全', async ({ page, studio }) => {
    const { office } = studio
    const w = office.lobby().workspaces[0].id
    const title = '修复手机端商品详情标题换行，保留长链接 ' + 'ProductDetail'.repeat(6)
    office.store.transaction(() => office.newTask(w, { title, employeeId: office.team(w)[0].id }))
    await studio.open(page)
    const writes: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET') writes.push(r.method())
    })
    const seat = button(page, '走近小屿')
    await seat.tap()
    const handle = button(page, '展开工单')
    const summary = page.locator('.dock-seat')
    const dialog = page.getByRole('dialog')
    await expect(summary).toContainText(title)
    for (const [width, height] of [
      [320, 740],
      [390, 844],
      [430, 932],
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height })
      for (const name of ['查看工单', '查看电脑', '返回办公室', '上一个工位', '下一个工位']) {
        const control = button(page, name)
        await expect(control).toBeInViewport({ ratio: 1 })
        const box = (await control.boundingBox())!
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      }
      if (width > height) await expect(handle).toBeHidden()
      else await expect(handle).toBeInViewport({ ratio: 1 })
    }
    await swipe(summary, 0, -70)
    await swipe(handle, 72, -15)
    await expect(dialog).toHaveCount(0)
    await expect(summary).toContainText('小屿')
    await swipe(handle, 0, -70)
    await expect(dialog).toHaveCount(1)
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await button(page, '关闭').tap()
    await expect(handle).toBeVisible()
    await button(page, '查看电脑').tap()
    const grip = button(page, '收起面板')
    await expect(grip).toBeVisible()
    await expect(dialog.getByText(title, { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '查看复验' })).toHaveCount(0)
    await swipe(dialog.locator('.agent-empty'), 0, 62)
    await expect(grip).toBeVisible()
    await swipe(grip, 0, 62)
    await expect(dialog).toHaveCount(0)
    await swipe(handle, 0, 58)
    await expect(seat).toBeFocused()
    await expect(dialog).toHaveCount(0)
    await expect(summary).toHaveCount(0)
    expect(writes).toEqual([])
  })
})
