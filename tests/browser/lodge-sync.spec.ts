import { randomUUID } from 'node:crypto'
import type { LodgeFeed } from '../../packages/shared/lodge.js'
import { defaults } from '../../packages/shared/staff.js'
import { expect, test } from './fixtures.js'

test('办公楼只同步可见楼层，其他项目开会和散会时原房间保持选中', async ({ studio, page }) => {
  const { office, origin } = studio
  office.store.transaction(() => {
    for (const name of ['电商管理系统', '个人博客', '松林日记', '下一栋']) office.create(name, [])
  })
  const rooms = office.lobby().workspaces
  const [home, other] = rooms
  await studio.open(page)
  const { csrf } = await (await page.request.get(origin + '/api/session')).json()
  const post = async (path: string, data: object) => {
    const res = await page.request.post(origin + '/api/workspaces/' + other.id + path, {
      headers: { origin, 'x-pine-csrf': csrf },
      data: { commandId: randomUUID(), ...data },
    })
    await expect(res).toBeOK()
    return (await res.json()).id as string
  }
  const settings = defaults('04')
  settings.appearance.clothesColor = '#eeb845'
  const id = await post('/staff/hire', {
    name: '若岚',
    role: '设计师',
    settings,
    workspaceVersion: other.version,
  })
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/lodge')),
    page.getByRole('button', { name: '办公楼总览', exact: true }).click(),
  ])
  const feed: LodgeFeed = await response.json()
  expect(feed.rooms.map((r) => r.id).sort()).toEqual(
    rooms
      .slice(0, 4)
      .map((r) => r.id)
      .sort(),
  )
  expect(feed.rooms.find((r) => r.id === other.id)?.people.find((p) => p.id === id)?.appearance).toEqual(
    settings.appearance,
  )
  const floor = page.locator('.lodge-floor[data-room="' + other.id + '"]')
  const designer = floor.locator('[data-person="' + id + '"]')
  const meeting = floor.locator('[data-activity="meeting"]')
  await expect(page.locator('.lodge')).toHaveAttribute('data-feed', 'live')
  await expect(floor.locator('[data-person]')).toHaveCount(4)
  await expect(designer).toHaveAttribute('data-activity', 'idle')
  const members = [office.team(other.id)[0].id, id]
  const room = await post('/meetings', { members, topic: '退款进度展示' })
  await expect(meeting).toHaveCount(2)
  await expect(designer).toHaveAttribute('data-activity', 'meeting')
  await expect(page.locator('.app')).toHaveAttribute('data-workspace', home.id)
  await post('/meetings/' + room, { action: 'finish', expectedVersion: 0 })
  await expect(designer).toHaveAttribute('data-activity', 'idle')
  await expect(meeting).toHaveCount(0)
  await expect(page.locator('.app')).toHaveAttribute('data-workspace', home.id)
})

test('总览保留工位详情，演练交付后同步最新工单和展示屏', async ({ studio, page }) => {
  const { office, origin } = studio
  await studio.open(page)
  const { id } = office.lobby().workspaces[0]
  const {
    tasks: [task],
    roots,
  } = office.snapshot(id)
  const rootId = roots.find((root) => root.sample)!.id
  const api = origin + '/api/workspaces/' + id
  const { csrf } = await (await page.request.get(origin + '/api/session')).json()
  const { base } = await (await page.request.get(api + '/roots/' + rootId)).json()
  await page.getByRole('button', { name: '办公楼总览', exact: true }).click()
  const floor = page.locator('.lodge-floor')
  const member = floor.locator('[data-person="' + task.employeeId + '"]')
  await expect(member).toContainText('草稿待派')
  await floor.locator('.lodge-crew').click()
  // A developer and a verifier can work on the same ticket simultaneously.
  const owner = office.team(id).find((p) => p.id === task.employeeId)!
  const details = page
    .getByRole('dialog')
    .locator('.lodge-member')
    .filter({
      has: page.getByText(owner.name, { exact: true }),
      hasText: task.title,
    })
  await expect(details).toContainText('草稿待派')
  const res = await page.request.post(api + '/tasks/' + task.id + '/runs', {
    headers: { origin, 'x-pine-csrf': csrf },
    data: {
      commandId: randomUUID(),
      employeeId: task.employeeId,
      rootId,
      expectedBase: base,
      expectedVersion: task.version,
      mode: 'sample',
      sampleFix: true,
      confirmWrite: true,
    },
  })
  expect(res.status()).toBe(202)
  await expect(details).toContainText('待验收', { timeout: 35000 })
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(member).toHaveAttribute('data-activity', 'review')
  await expect(floor.locator('.lodge-monitor')).toBeVisible()
  expect(office.snapshot(id).tasks[0].status).toBe('in_review')
})
