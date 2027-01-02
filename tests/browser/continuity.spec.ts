import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures.js'

// Record the actual scene instance on the selected floor while the lens moves.
// Subscribe before the click so a busy browser cannot miss a short transition.
async function traceScene(page: Page, room: string) {
  return page.evaluateHandle((room) => {
    const samples = new Set<string>()
    function sample() {
      const lodge = document.querySelector<HTMLElement>('.lodge[data-moving=true]')
      const floor = lodge?.querySelector<HTMLElement>(`.lodge-floor[data-room="${room}"]`)
      if (lodge && floor?.dataset.world) samples.add(lodge.dataset.direction + '/' + floor.dataset.world)
    }
    const observer = new MutationObserver(sample)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ['data-world', 'data-moving', 'data-direction'],
    })
    return () => {
      observer.disconnect()
      return [...samples]
    }
  }, room)
}

for (const mobile of [false, true]) {
  test.describe(mobile ? '竖屏触控' : '桌面', () => {
    if (mobile) test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    test('总览拉远、原房间推进和跨项目进出始终复用对应的室内场景', async ({ page, studio }) => {
      const { office } = studio
      const home = office.lobby().workspaces[0].id
      const other = office.store.transaction(() => {
        const { id } = office.create('城市画室', [], 'city')
        office.hire(id, '若岚', '设计师', office.store.office(id).version)
        return id
      })
      await studio.open(page)
      const lodge = page.locator('.lodge')
      const canvas = page.locator('canvas.pine-world')
      const floor = (id: string) => lodge.locator(`.lodge-floor[data-room="${id}"]`)
      const press = (button: Locator) => (mobile ? button.tap() : button.click())

      async function travel(room: string, direction: 'in' | 'out', button: Locator) {
        const outside = direction === 'out'
        const source = outside ? canvas : floor(room)
        await expect(source).toHaveAttribute('data-world', /\S+/)
        const world = (await source.getAttribute('data-world'))!
        const trace = await traceScene(page, room)
        try {
          await press(button)
          if (outside) {
            await expect(lodge).toHaveAttribute('data-feed', 'live')
            await expect(floor(room).locator('.lodge-enter')).toBeVisible()
            await expect(lodge).not.toHaveAttribute('data-moving')
            await expect(floor(room)).toHaveAttribute('data-world', world)
          } else {
            await expect(lodge).toHaveCount(0)
            await expect(page.locator('.app')).toHaveAttribute('data-workspace', room)
            await expect(canvas).toHaveAttribute('data-world', world)
            await expect(page.locator('[data-seat-id]:visible')).toHaveCount(office.team(room).length)
          }
          expect(await trace.evaluate((finish) => finish())).toEqual([direction + '/' + world])
        } finally {
          await trace.dispose()
        }
        return world
      }

      const open = page.getByRole('button', { name: '办公楼总览', exact: true })
      // The world UUID alone does not detect recreating a WebGL context
      // and uploading the same geometry on each flight.
      const original = await canvas.evaluateHandle((el) => el)
      const sameSurface = async (target: Locator) => {
        expect(await target.evaluate((el, source) => el === source, original)).toBe(true)
      }
      const initial = await travel(home, 'out', open)
      await sameSurface(lodge.locator('.lodge-live'))
      const neighbour = await floor(other).getAttribute('data-world')
      expect(neighbour).toBeTruthy()
      expect(await travel(home, 'in', floor(home).locator('.lodge-enter'))).toBe(initial)
      await sameSurface(canvas)
      expect(await travel(home, 'out', open)).toBe(initial)
      await expect(floor(other)).toHaveAttribute('data-world', neighbour!)
      const studioWorld = await travel(other, 'in', floor(other).locator('.lodge-enter'))
      await sameSurface(canvas)
      await original.dispose()
      expect(studioWorld).not.toBe(initial)
      // Four staggered desks form two groups on desktop and a single aisle
      // on a phone. Foreground labels must not cover the people behind.
      const sideTags = page.locator('[data-seat-id]:is([data-edge=left],[data-edge=right])')
      await expect(sideTags).toHaveCount(mobile ? 3 : 2)
      for (const tag of await sideTags.all()) await tag.click({ trial: true })
      expect(await travel(other, 'out', open)).toBe(studioWorld)
      await expect(floor(home)).toHaveAttribute('data-world', initial)
      await expect(floor(other).locator('[data-person]')).toHaveCount(4)
    })
  })
}

test('四层拉远期间转屏，新布局仍能进房、转动和再次拉远', async ({ page, studio }) => {
  const { office } = studio
  office.store.transaction(() => {
    for (const name of ['湖边', '设计室', '工作间']) office.create(name, [])
  })
  await studio.open(page)
  const open = page.getByRole('button', { name: '办公楼总览', exact: true })
  await open.click()
  await page.locator('.lodge[data-painted][data-direction=out]').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  const lodge = page.locator('.lodge')
  await expect(lodge).not.toHaveAttribute('data-moving')
  await expect(lodge.locator('.lodge-floor[data-world]')).toHaveCount(4)
  await expect(lodge.locator('.lodge-tag[data-located]')).toHaveCount(12)
  await lodge.locator('.lodge-enter[aria-current=location]').click()
  await expect(lodge).toHaveCount(0)
  const canvas = page.locator('.pine-world')
  await expect(canvas).toBeVisible()
  await expect(page.locator('[data-seat-id]:visible')).toHaveCount(3)
  await page.mouse.move(120, 400)
  await page.mouse.down()
  await page.mouse.move(188, 400, { steps: 6 })
  await page.mouse.up()
  await expect
    .poll(() =>
      canvas.evaluate((el) =>
        Math.abs(parseFloat((el.parentElement as HTMLElement).style.getPropertyValue('--azimuth'))),
      ),
    )
    .toBeGreaterThan(0.01)
  await open.click()
  await expect(lodge.locator('.lodge-tag[data-located]')).toHaveCount(12)
  await expect(lodge.locator('canvas.lodge-live')).toHaveCount(1)
})

test('手动拖转并放大后，从总览进入原房间保留方位、缩放与工位投影', async ({ page, studio }) => {
  await studio.open(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const canvas = page.locator('canvas.pine-world')
  const seats = page.locator('[data-seat-id]')
  const zoom = button('还原视角')
  const bearing = () =>
    canvas.evaluate((el) => parseFloat(el.parentElement!.style.getPropertyValue('--azimuth')))
  const positions = () =>
    seats.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { left, top } = (node as HTMLElement).style
        return [left, top]
      }),
    )
  await expect(page.locator('[data-seat-id]:visible')).toHaveCount(3)
  await expect.poll(bearing).toBeCloseTo(0, 6)
  await button('放大场景').click()
  await expect(zoom).toHaveText('120%')
  const box = await canvas.boundingBox()
  if (!box) throw Error('三维场景未启动')
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - box.width * 0.15, y + 35, { steps: 10 })
  await page.mouse.up()
  // Wait for the release snap before recording all three seat projections.
  await expect.poll(bearing).toBeCloseTo(-Math.PI / 4, 6)
  const anchors = await positions()
  for (const entry of [/^进入 1F /, /^返回房间$/]) {
    await button('办公楼总览').click()
    await page.getByRole('button', { name: entry }).click()
    await expect(page.locator('.lodge,.lodge-arrival')).toHaveCount(0)
    await expect(zoom).toHaveText('120%')
    await expect.poll(bearing).toBeCloseTo(-Math.PI / 4, 6)
    await expect.poll(positions).toEqual(anchors)
  }
})
