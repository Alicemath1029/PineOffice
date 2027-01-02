import { expect, test } from '@playwright/test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { layout, gridPoint } from '../../packages/shared/floorplan.js'
import { createApp } from '../../apps/server/http/app.js'

for (const mobile of [false, true]) {
  test('办公室装修 · 平面图摆放、避障、天气与持久化' + (mobile ? ' @no-webgl' : ''), async ({ page }) => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'pine-decor-')))
    try {
      const { api, ticket, offices } = await createApp({
        storage: 'git',
        data: join(base, 'data'),
        web: resolve(process.env.PINE_PREVIEW_TEST_WEB || 'dist/web'),
        codex: false,
      })
      try {
        const origin = await api.listen({ host: '127.0.0.1', port: 0 })
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        await page.goto(origin + '/#entry=' + ticket)
        const d = page.getByRole('dialog')
        const btn = (name: string) => d.getByRole('button', { name, exact: true })
        const open = async () => {
          await page.getByRole('button', { name: '项目中心', exact: true }).click()
          await btn('办公室装修').click()
          await expect(d.getByLabel('天气')).toBeVisible()
        }
        await open()
        await d.getByLabel('时间').selectOption('night')
        await d.getByLabel('天气').selectOption('rain')
        await d.getByLabel('左窗边').selectOption('coffee')
        await btn('阅读灯').click()
        const map = d.getByRole('img', { name: '家具摆放平面图' })
        async function click(x: number, z: number) {
          const p = await map.evaluate(
            (svg: SVGSVGElement, [x, z]) => {
              const pos = new DOMPoint(x, z).matrixTransform(svg.getScreenCTM()!)
              const rect = svg.getBoundingClientRect()
              return { x: pos.x - rect.x, y: pos.y - rect.y }
            },
            [x, z],
          )
          await map.click({ position: p })
        }
        await click(0, -1.24)
        await expect(d.getByRole('alert')).toContainText('冲突')
        const placement = gridPoint(layout(3), { x: 6, z: 1 })
        await click(placement.x, placement.z)
        await expect(d).toContainText('已摆放 1 / 8')
        await btn('查看 3D 效果').click()
        if (mobile) await expect(d).toContainText('此设备使用平面图')
        else await expect(btn('返回平面图')).toBeVisible()
        await btn('应用装修').click()
        await expect(d).toHaveCount(0)
        const room = offices.snapshot(offices.lobby().workspaces[0].id).room!
        expect(room.version).toBe(1)
        expect(room.items).toEqual([{ kind: 'lamp', x: 6, z: 1 }])
        await open()
        await expect(d.getByLabel('天气')).toHaveValue('rain')
        await expect(d.getByLabel('时间')).toHaveValue('night')
        await expect(d.getByLabel('左窗边')).toHaveValue('coffee')
        expect(
          await d.locator('.sheet-content').evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true)
        await btn('恢复默认布置').click()
        await expect(d.getByLabel('天气')).toHaveValue('clear')
        await btn('取消').click()
        expect(offices.snapshot(offices.lobby().workspaces[0].id).room).toEqual(room)
        expect(errors).toEqual([])
      } finally {
        await page.close()
        await api.close()
      }
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
}
