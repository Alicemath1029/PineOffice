import { randomUUID } from 'node:crypto'
import { test, expect } from './fixtures.js'

for (const mobile of [false, true]) {
  test.describe(mobile ? '手机同层切区' : '桌面同层切区', () => {
    if (mobile)
      test.use({
        viewport: { width: 320, height: 640 },
        isMobile: true,
        hasTouch: true,
        contextOptions: { reducedMotion: 'reduce' },
      })
    test('实际到场才增桌，七人共用一个项目，楼外返回协作区，散会后收起空桌', async ({ page, studio }) => {
      const { office, origin } = studio
      const { id } = office.store.transaction(() => office.create('同层项目', [], 'lake', true))
      await studio.open(page)
      const { csrf } = await (await page.request.get(origin + '/api/session')).json()
      const post = async (path: string, data: object) => {
        const res = await page.request.post(origin + '/api/workspaces/' + id + path, {
          headers: { origin, 'x-pine-csrf': csrf },
          data: { commandId: randomUUID(), ...data },
        })
        await expect(res).toBeOK()
        return (await res.json()).id as string
      }
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const scene = page.locator('.stage')
      const canvas = scene.locator('canvas.pine-world')
      const names = scene.locator('[data-seat-id]')
      const floor = page.locator('.lodge-floor[data-room="' + id + '"]')
      await button('办公楼总览').click()
      await floor.locator('.lodge-enter').click()
      await expect(page.locator('.app')).toHaveAttribute('data-workspace', id)
      await expect(canvas).toHaveAttribute('data-world', /\S+/)
      const world = (await canvas.getAttribute('data-world'))!
      await expect(names).toHaveCount(0)
      const request = '在订单页展示退款进度，手机上也要看得清'
      await post('/initial-request', { request, expectedVersion: 0 })
      const members = Array.from({ length: 7 }, (_, n) => ({ name: '成员' + (n + 1), role: '开发' }))
      await post('/assemble', { members, request, expectedVersion: 1 })
      await expect(names).toHaveCount(1)
      await expect(names).toHaveText('成员1')
      await expect(canvas).toHaveAttribute('data-world', world)
      await expect(scene.locator('[data-zone]')).toHaveCount(0)
      const ids = office.team(id).map((p) => p.id)
      const meet = await post('/meetings', { topic: '移动端联调', members: ids.slice(1) })
      await expect(names).toHaveCount(4)
      await expect(canvas).toHaveAttribute('data-world', world)
      const zone = scene.locator('[data-zone="1"]')
      await expect(zone).toBeVisible()
      await expect
        .poll(() =>
          scene.evaluate((root) => {
            const r = root.querySelector('.area-bar')!.getBoundingClientRect()
            const dock = root.querySelector('.stage-bottom')!.getBoundingClientRect()
            return r.bottom <= dock.top && r.left >= 0 && r.right <= innerWidth
          }),
        )
        .toBe(true)
      await zone.click()
      await expect(scene).toHaveAttribute('data-area', '1')
      await expect(names).toHaveCount(3)
      await expect(scene.locator('[data-seat-id="' + ids[6] + '"]')).toBeVisible()
      await expect(canvas).not.toHaveAttribute('data-world', world)
      const side = (await canvas.getAttribute('data-world'))!
      await button('全层').click()
      await expect(page.locator('.floor-compare button')).toHaveCount(2)
      await expect(page.locator('.floor-directory')).toContainText('成员7')
      const search = page.getByRole('searchbox', { name: '查找分区或在场成员' })
      const results = page.locator('.floor-directory button')
      await search.fill('成员8')
      await expect(results).toHaveCount(0)
      await search.fill('主区')
      await expect(results).toHaveCount(1)
      await expect(results).toContainText('成员1')
      await search.fill('成员7')
      await expect(results).toHaveCount(1)
      await expect(results).toContainText('协作区')
      await results.click()
      await button('办公楼总览').click()
      await expect(floor).toHaveAttribute('data-world', side)
      await expect(floor.locator('.lodge-tag')).toHaveCount(3)
      await expect(floor.locator('.lodge-status')).toContainText('2 个区 · 7 人在场')
      await button('返回房间').click()
      await expect(page.locator('.lodge')).toHaveCount(0)
      await expect(canvas).toHaveAttribute('data-world', side)
      await post('/meetings/' + meet, { action: 'finish', expectedVersion: 0 })
      await expect(names).toHaveCount(0)
      await expect(canvas).toHaveAttribute('data-world', side)
      await button('团队').click()
      await button('收起空桌').click()
      await expect(button('收起空桌')).toHaveCount(0)
      await expect(scene).toHaveAttribute('data-area', '0')
      await expect(names).toHaveCount(1)
      expect(office.lobby().workspaces).toHaveLength(2)
      expect(office.snapshot(id).runs).toHaveLength(0)
    })
  })
}
