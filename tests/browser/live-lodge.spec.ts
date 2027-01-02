import { expect, test } from './fixtures.js'
import type { Page } from '@playwright/test'

const overview = (page: Page) => page.getByRole('button', { name: '办公楼总览', exact: true })
const enter = (page: Page) => page.getByRole('button', { name: /^进入 2F 画室/ })

// Observe the viewport used by the actual shared renderer, including the brief
// hand-off canvas that spans the Studio remount. Don't assume fixed frame times.
function watchEntry(page: Page) {
  return page.evaluate(() => {
    const lodge = document.querySelector('.lodge')!
    const canvas = lodge.querySelector<HTMLCanvasElement>('canvas.lodge-live')!
    const gl = canvas.getContext('webgl2')!
    const heights = new Set<number>()
    let bridge = false
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof HTMLCanvasElement && node.matches('.lodge-arrival')) bridge = true
    })
    observer.observe(document.body, { childList: true })
    return new Promise<{ frames: number; bridge: boolean }>((resolve) => {
      function sample() {
        if (!lodge.isConnected) {
          observer.disconnect()
          resolve({ frames: heights.size, bridge })
          return
        }
        if (lodge.hasAttribute('data-moving')) heights.add(gl.getParameter(gl.VIEWPORT)[3])
        requestAnimationFrame(sample)
      }
      sample()
    })
  })
}

test.describe('手机楼层推镜', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test('点击房间时共享画布连续推进，抵达后移除转场画面', async ({ page, studio }) => {
    const { office } = studio
    const room = office.store.transaction(() => office.create('画室', [], 'study'))
    await studio.open(page)
    await overview(page).tap()
    await expect(page.locator('.lodge')).toHaveAttribute('data-engine', 'webgl')
    await expect(page.locator('.lodge-tag[data-located]')).toHaveCount(6)
    await expect(page.locator('canvas.lodge-live')).toHaveCount(1)
    const [animation] = await Promise.all([watchEntry(page), enter(page).tap()])
    expect(animation.frames).toBeGreaterThan(1)
    expect(animation.bridge).toBe(true)
    await expect(page.locator('.app')).toHaveAttribute('data-workspace', room.id)
    await expect(page.locator('canvas.pine-world')).toBeVisible()
    await expect(page.locator('.lodge-arrival, .lodge-live')).toHaveCount(0)
    await expect(page.locator('[data-seat-id]:visible')).toHaveCount(3)
  })
})

test('推镜途中按 Esc 从当前位置退回楼层，保留原项目与房间', async ({ page, studio }) => {
  const { office } = studio
  const room = office.store.transaction(() => office.create('画室', []))
  await studio.open(page)
  const home = await page.locator('.app').getAttribute('data-workspace')
  await overview(page).click()
  const lodge = page.locator('.lodge')
  const floor = lodge.locator(`.lodge-floor[data-room="${room.id}"]`)
  await expect(floor).toHaveAttribute('data-world', /\S+/)
  await expect(lodge).not.toHaveAttribute('data-moving')
  const world = await floor.getAttribute('data-world')
  await enter(page).click()
  await expect(lodge).toHaveAttribute('data-direction', 'in')
  // Cancel from the middle of the move. Record the reversal even when a
  // slow test runner reads the page after the animation has finished.
  const reversed = await lodge.evaluate(async (node) => {
    await new Promise((resolve) => setTimeout(resolve, 280))
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await new Promise(requestAnimationFrame)
    return node.getAttribute('data-direction')
  })
  expect(reversed).toBe('out')
  await expect(lodge).not.toHaveAttribute('data-moving')
  await expect(floor).toHaveAttribute('data-world', world!)
  await expect(page.locator('.app')).toHaveAttribute('data-workspace', home!)
  await expect(page.locator('.lodge-arrival')).toHaveCount(0)
})

test('切栋丢弃迟到的旧响应，断网隐藏工位并恢复新栋', async ({ page, studio }) => {
  const { office } = studio
  office.store.transaction(() => {
    for (const name of ['画室', '工坊', '书房', '茶室']) office.create(name, [])
  })
  const last = office.lobby().workspaces[4]
  const lodge = page.locator('.lodge')
  await studio.open(page)
  let send!: () => void
  const gate = new Promise<void>((resolve) => (send = resolve))
  let held = false
  await page.route(
    (url) => url.pathname.endsWith('/lodge'),
    async (route) => {
      const response = await route.fetch()
      held = true
      await gate
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await overview(page).click()
  try {
    await expect.poll(() => held).toBe(true)
    await lodge.getByRole('button', { name: /^B 栋/ }).click()
    await expect(lodge).toHaveAttribute('data-feed', 'live')
  } finally {
    send()
  }
  const floor = lodge.locator('.lodge-floor')
  await expect(floor).toHaveAttribute('data-room', last.id)
  await expect(floor.locator('[data-person]')).toHaveCount(3)
  // Keep the selected wing offline until both the status and the staff
  // reflect the outage. A late request from the old wing must not consume it.
  const selectedFeed = (url: URL) =>
    url.pathname.endsWith('/lodge') && url.searchParams.get('ids') === last.id
  await page.route(selectedFeed, (route) => route.abort('failed'))
  try {
    await expect(lodge).toHaveAttribute('data-feed', 'offline')
    await expect(floor.locator('[data-person]')).toHaveCount(0)
  } finally {
    await page.unroute(selectedFeed)
  }
  await expect(lodge).toHaveAttribute('data-feed', 'live')
  await expect(floor).toHaveAttribute('data-room', last.id)
  await expect(floor.locator('[data-person]')).toHaveCount(3)
})

test('减少动态时实时工位仍可用，直接进入房间', async ({ page, studio }) => {
  const { office } = studio
  const room = office.store.transaction(() => office.create('画室', []))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await studio.open(page)
  await overview(page).click()
  await expect(page.locator('.lodge')).toHaveAttribute('data-reduced', 'true')
  await expect(page.locator('.lodge-tag[data-located]')).toHaveCount(6)
  const [animation] = await Promise.all([watchEntry(page), enter(page).click()])
  expect(animation).toEqual({ frames: 0, bridge: false })
  await expect(page.locator('.app')).toHaveAttribute('data-workspace', room.id)
})

test('没有 WebGL 时能查看员工及实时工位并进入房间 @no-webgl', async ({ page, studio }) => {
  const { office } = studio
  const room = office.store.transaction(() => office.create('画室', []))
  await studio.open(page)
  await overview(page).tap()
  await expect(page.locator('.lodge')).toHaveAttribute('data-engine', 'list')
  await expect(page.locator('.lodge-rows [data-person]')).toHaveCount(6)
  await page.getByRole('button', { name: '查看画室的实时工位' }).tap()
  const dialog = page.getByRole('dialog', { name: /画室.*实时工位/ })
  for (const member of office.team(room.id)) await expect(dialog).toContainText(member.name)
  await dialog.getByRole('button', { name: '进入房间' }).tap()
  await expect(page.locator('.app')).toHaveAttribute('data-workspace', room.id)
  await expect(page.locator('.lodge-arrival')).toHaveCount(0)
})

test('可中途取消推进，图形上下文丢失后保留实时工位与进入入口', async ({ studio, page }) => {
  const { office } = studio
  const room = office.store.transaction(() => office.create('画室', []))
  const resources: string[] = []
  page.on('request', (request) => resources.push(new URL(request.url()).pathname))
  await studio.open(page)
  await overview(page).click()
  const lodge = page.locator('.lodge')
  await expect(lodge.locator('[data-located]')).toHaveCount(6)
  expect(
    resources.filter((path) => /\/(lake|pine|city|study)(-room)?-[^/]+\.webp$/.test(path)),
  ).toHaveLength(0)
  await enter(page).click()
  await expect(lodge).toHaveAttribute('data-moving', 'true')
  await page.keyboard.press('Escape')
  await expect(lodge).not.toHaveAttribute('data-moving')
  await expect(enter(page)).toBeVisible()
  await lodge.locator('canvas.lodge-live').evaluate((element: HTMLCanvasElement) => {
    element.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext()
  })
  await expect(lodge).toHaveAttribute('data-engine', 'list')
  await expect(lodge.locator('.lodge-rows [data-person]')).toHaveCount(6)
  await enter(page).click()
  await expect(page.locator('.app')).toHaveAttribute('data-workspace', room.id)
})
