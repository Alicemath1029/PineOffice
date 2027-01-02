import { test, expect } from './fixtures.js'

test.describe('手机项目房间', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    contextOptions: { reducedMotion: 'reduce' },
  })
  test('新建主题房间，横竖屏展示屏不遮挡工位，切换产物目录后可逐层返回', async ({ page, studio }) => {
    await studio.open(page)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const building = page.getByRole('region', { name: '办公楼总览' })
    const gallery = page.getByRole('dialog', { name: '产物中心' })
    const screen = page.locator('.display-screen')
    const room = page.locator('.app')
    const initial = studio.office.lobby().workspaces[0]
    await button('办公楼总览').tap()
    await building.getByRole('button', { name: '新建项目' }).tap()
    await page.getByLabel('项目名称').fill('山间书屋')
    await button('日式书房').tap()
    await button('创建并进入').tap()
    await expect(page.locator('.top .switch')).toContainText('山间书屋')
    const added = studio.office.lobby().workspaces[1]
    expect(added.theme).toBe('study')
    await expect(room).toHaveAttribute('data-workspace', added.id)
    await expect(page.locator('[data-seat-id]')).toHaveCount(0)
    await expect(screen).toBeInViewport()
    await expect(screen).toContainText('等待首次交付')
    await screen.tap()
    await expect(gallery).toContainText('还没有产物')
    await button('选择项目').tap()
    await gallery.getByRole('button', { name: /松林商店/ }).tap()
    await expect(room).toHaveAttribute('data-workspace', initial.id)
    await expect(gallery).toContainText('还没有产物')
    await page.goBack()
    await expect(gallery).toHaveCount(0)
    for (const [width, height] of [
      [390, 844],
      [844, 390],
    ]) {
      await page.setViewportSize({ width, height })
      await expect(page.locator('[data-seat-id]:visible')).toHaveCount(3)
      await expect(screen).toBeInViewport()
      await expect
        .poll(() =>
          screen.evaluate((el) => {
            const r = el.getBoundingClientRect()
            return Array.from(
              document.querySelectorAll('.studio-brand,.studio-system,[data-seat-id]'),
            ).every((e) => {
              const b = e.getBoundingClientRect()
              return b.bottom <= r.top || b.top >= r.bottom || b.right <= r.left || b.left >= r.right
            })
          }),
        )
        .toBe(true)
    }
    await page.locator('.room-up').tap()
    await expect(room).toHaveAttribute('data-workspace', added.id)
    await page.locator('.room-down').tap()
    await expect(room).toHaveAttribute('data-workspace', initial.id)
    await page.setViewportSize({ width: 390, height: 844 })
    await button('办公楼总览').tap()
    await building.getByRole('button', { name: '产物中心' }).tap()
    await expect(gallery).toContainText('选择项目')
    await gallery.getByRole('button', { name: /山间书屋/ }).tap()
    await expect(gallery).toContainText('还没有产物')
    await page.goBack()
    await expect(gallery).toHaveCount(0)
    await expect(building).toBeVisible()
    await page.goBack()
    await expect(building).toHaveCount(0)
    await expect(screen).toContainText('山间书屋')
    await button('整屋取景').tap()
    await expect(screen).toHaveCount(0)
    await button('产物中心').tap()
    await button('进入项目房间').tap()
    await expect(screen).toBeVisible()
  })

  test('从另一层的小屏查看交付，默认手机截图并依次返回目录和办公楼', async ({ page, studio }) => {
    const { office } = studio
    const original = office.lobby().workspaces[0]
    office.store.transaction(() => {
      office.create('城市漫步', [], 'city')
    })
    await studio.open(page)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const gallery = page.getByRole('dialog', { name: '产物中心' })
    await button('走近' + office.team(original.id)[0].name).tap()
    await page.locator('.scene-dock').getByRole('button', { name: '查看工单' }).tap()
    await button('确认演练').tap()
    await expect(button('验收')).toBeEnabled({ timeout: 35000 })
    await button('关闭').tap()
    await button('办公楼总览').tap()
    await page.getByRole('button', { name: /进入 2F 城市漫步/ }).tap()
    await expect(page.locator('.display-screen')).toContainText('城市漫步')
    await button('办公楼总览').tap()
    await button('查看松林商店的产物').tap()
    await expect(button('手机端')).toHaveAttribute('aria-pressed', 'true')
    await button('版本对比').tap()
    const shots = gallery.locator('.gallery-view img')
    await expect(shots).toHaveCount(2)
    await expect
      .poll(() => shots.evaluateAll((nodes) => nodes.map((el) => (el as HTMLImageElement).naturalWidth)))
      .toEqual([390, 390])
    await page.goBack()
    await expect(gallery).toContainText('全部产物')
    await page.goBack()
    await expect(gallery).toHaveCount(0)
    await expect(button('查看松林商店的产物')).toBeVisible()
    await page.goBack()
    await expect(page.locator('.display-screen')).toContainText('页面预览')
    expect(office.snapshot(original.id).tasks[0].status).toBe('in_review')
  })
})

test('设备没有 WebGL 时可从列表进入产物中心和办公楼 @no-webgl', async ({ page, studio }) => {
  await studio.open(page)
  await page.getByRole('button', { name: '产物中心', exact: true }).tap()
  await expect(page.getByRole('dialog', { name: '产物中心' })).toContainText('还没有产物')
  await page.getByRole('button', { name: '关闭', exact: true }).tap()
  await page.getByRole('button', { name: '办公楼总览', exact: true }).tap()
  await expect(page.getByRole('button', { name: /进入 1F 松林商店/ })).toBeVisible()
})
