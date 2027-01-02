import type { Page } from '@playwright/test'
import { test, expect } from './fixtures.js'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const prompt = '给团队安排一件事…'

test('湖畔工作室 · 切换光照不重建镜头、不修改房间，隐藏场景仍能急停', async ({ page, studio }) => {
  await page.clock.setFixedTime(new Date('2026-12-28T12:08:00+08:00'))
  await studio.open(page)
  const { office } = studio,
    w = office.lobby().workspaces[0].id
  const room = office.snapshot(w).room
  const scene = page.locator('.app')
  const canvas = page.locator('canvas.pine-world')
  const handle = await canvas.elementHandle()
  if (!handle) throw new Error('未加载场景')
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET') writes.push(r.method())
  })
  await expect(scene).toHaveAttribute('data-studio', 'day')
  await expect(page.locator('.studio-panel')).toHaveCount(0)
  await expect(button(page, prompt)).toBeVisible()
  await button(page, '放大场景').click()
  await expect(button(page, '还原视角')).toHaveText('120%')
  for (const time of ['sunset', 'night', 'day']) {
    await page.locator('.studio-clock').click()
    await expect(scene).toHaveAttribute('data-studio', time)
    await expect(button(page, '还原视角')).toHaveText('120%')
  }
  expect(await handle.evaluate((node) => node.isConnected)).toBe(true)
  expect(office.snapshot(w).room).toEqual(room)
  await page.keyboard.press('h')
  await expect(button(page, '显示场景控件')).toBeVisible()
  await expect(button(page, '紧急停止')).toBeVisible()
  await expect(button(page, prompt)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await button(page, '团队').click()
  await expect(page.locator('.studio-panel')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(button(page, prompt)).toBeVisible()
  expect(writes).toEqual([])
})

for (const mobile of [false, true]) {
  test(
    '湖畔工作室 · ' + (mobile ? '手机' : '桌面') + '快速录入、选择成员和保存只产生草稿',
    async ({ page, studio }) => {
      if (mobile) await page.setViewportSize({ width: 360, height: 780 })
      await studio.open(page)
      const office = studio.office,
        w = office.lobby().workspaces[0].id
      const second = office.team(w)[1]
      const original = office.snapshot(w)
      const summary = '商品卡标题自适应'
      const text = summary + '\n手机端换行，桌面端单行。保留 ? / n h 等特殊字符。'
      const d = page.getByRole('dialog')
      await button(page, prompt).click()
      await d.getByLabel('任务描述').fill(text)
      await d.getByLabel('负责人').selectOption(second.id)
      await expect.poll(() => d.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await expect(button(page, '保存草稿')).toBeInViewport()
      if (!mobile) {
        await button(page, '详细设置').click()
        await expect(d.getByLabel('任务标题')).toHaveValue(summary)
        await expect(d.getByLabel('任务说明')).toHaveValue(text)
        await expect(button(page, second.name)).toHaveAttribute('aria-pressed', 'true')
      }
      expect(office.snapshot(w).tasks.length).toBe(original.tasks.length)
      await button(page, '保存草稿').click()
      await expect(d.getByRole('heading', { name: summary, exact: true })).toBeVisible()
      const after = office.snapshot(w)
      expect(after.tasks).toHaveLength(original.tasks.length + 1)
      expect(after.tasks.find((t) => t.title === summary)).toMatchObject({
        details: text,
        employeeId: second.id,
        status: 'draft',
      })
      expect(after.runs).toEqual(original.runs)
    },
  )
}

test('草稿负责人离开后保留原文并要求明确重新选择', async ({ page, studio }) => {
  const office = studio.office,
    w = office.lobby().workspaces[0].id
  const { StaffDirectory, staffFor } = await import('../../apps/server/domain/staff.js')
  const [first, second] = office.team(w)
  const directory = new StaffDirectory(office)
  await studio.open(page)
  await button(page, prompt).click()
  const brief = page.getByLabel('任务描述'),
    select = page.getByLabel('负责人', { exact: true })
  await brief.fill('保留未保存的设计要求')
  await select.selectOption(second.id)
  office.store.transaction(() =>
    directory.retire(w, second.id, {
      commandId: crypto.randomUUID(),
      expectedVersion: staffFor(office, w, second.id).version,
      workspaceVersion: office.store.office(w).version,
      successorId: first.id,
      confirmed: true,
    }),
  )
  await expect(select).toHaveValue('')
  await expect(page.getByRole('alert')).toContainText('原负责人已离开团队')
  await expect(button(page, '保存草稿')).toBeDisabled()
  await select.selectOption(first.id)
  await expect(brief).toHaveValue('保留未保存的设计要求')
  await expect(button(page, '保存草稿')).toBeEnabled()
})

test('首张工单迟到的保存响应不会替换随后输入的草稿', async ({ page, studio }) => {
  await studio.open(page)
  let resume!: () => void
  const waiting = new Promise<void>((resolve) => {
    resume = resolve
  })
  let received!: () => void
  const saving = new Promise<void>((resolve) => {
    received = resolve
  })
  await page.route(
    '**/tasks',
    async (route) => {
      const response = await route.fetch()
      received()
      await waiting
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  const brief = page.getByLabel('任务描述')
  try {
    await button(page, prompt).click()
    await brief.fill('首张草稿')
    await button(page, '保存草稿').click()
    await saving
    await button(page, '关闭').click()
    await button(page, prompt).click()
    await brief.fill('下一张未保存的草稿')
    const accepted = page.waitForResponse(
      (r) => r.url().endsWith('/tasks') && r.request().method() === 'POST',
    )
    resume()
    await accepted
    await expect(page.locator('.studio-tickets')).toContainText('首张草稿')
    await expect(brief).toHaveValue('下一张未保存的草稿')
  } finally {
    resume()
  }
})

test.describe('手机巡视', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  test('竖屏与横屏的摇杆不会被底栏挡住', async ({ page, studio }) => {
    await studio.open(page)
    await button(page, '巡视').tap()
    for (const [width, height] of [
      [390, 844],
      [320, 600],
      [844, 390],
      [667, 375],
    ]) {
      await page.setViewportSize({ width, height })
      const stick = page.locator('.pine-joystick')
      await expect(stick).toBeVisible()
      await expect
        .poll(() =>
          stick.evaluate((el) => {
            const r = el.getBoundingClientRect()
            return [
              [0.5, 0.5],
              [0.5, 0.14],
              [0.5, 0.86],
              [0.82, 0.5],
              [0.19, 0.5],
            ].every(([x, y]) =>
              el.contains(document.elementFromPoint(r.x + x * r.width, r.y + y * r.height)),
            )
          }),
        )
        .toBe(true)
    }
  })
})

test('键盘能进入互动道具，收起团队或工单时回到原入口', async ({ page, studio }) => {
  await studio.open(page)
  const interact = button(page, '互动')
  await interact.press('Enter')
  await page.keyboard.press('Tab')
  await expect(button(page, '送咖啡')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(interact).toBeFocused()
  for (const name of ['团队', '工单']) {
    await button(page, name).press('Enter')
    await expect(button(page, '收起工作台')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(button(page, name)).toBeFocused()
  }
  await page.setViewportSize({ width: 360, height: 740 })
  await button(page, '团队').press('Enter')
  await expect(button(page, '收起工作台')).toBeFocused()
  await expect(page.locator('.stage')).toHaveJSProperty('inert', true)
  await page
    .locator('.nameplate')
    .first()
    .evaluate((el: HTMLElement) => el.focus())
  await expect(button(page, '收起工作台')).toBeFocused()
  await expect(button(page, '紧急停止')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.stage')).toHaveJSProperty('inert', false)
  await expect(button(page, '团队')).toBeFocused()
  await expect(button(page, '走近小屿')).toBeVisible()
})
