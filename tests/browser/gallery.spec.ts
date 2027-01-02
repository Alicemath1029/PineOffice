import { test, expect } from './fixtures.js'
import { sampleTitle } from '../../packages/shared/index.js'

test('成果展示屏 · 核对基线与交付、工单返回、固定报告并恢复自动展示', async ({ page, studio }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await studio.open(page)
  const office = studio.office
  const w = office.lobby().workspaces[0].id
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const display = page.getByRole('button', { name: /^成果展示屏/ })
  const gallery = page.getByRole('dialog', { name: '产物中心' })
  const entry = (kind: string) =>
    gallery.getByRole('button', { name: new RegExp(kind) }).filter({ hasText: sampleTitle })

  await expect(display).toContainText('等待首次交付')
  await page
    .getByRole('complementary', { name: '工作台' })
    .getByRole('button')
    .filter({ hasText: sampleTitle })
    .click()
  await button('确认演练').click()
  await expect(button('验收')).toBeEnabled({ timeout: 35_000 })
  await button('关闭').click()
  await expect(display).toContainText('页面预览')
  await expect(display).toContainText(sampleTitle)

  const snapshot = office.snapshot(w)
  const revision = snapshot.tasks[0].currentRevisionId!
  const baseline = snapshot.revisions.find((v) => !v.sourceRunId)!.id
  const asset = (id: string, kind: string) => {
    const file = snapshot.artifacts.find((a) => a.revisionId === id && a.kind === kind)!
    return '/api/workspaces/' + w + '/artifacts/' + file.id
  }
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET') writes.push(new URL(r.url()).pathname)
  })

  await display.click()
  const images = gallery.getByAltText(/桌面端|手机端/)
  await expect(button('桌面端')).toHaveAttribute('aria-pressed', 'true')
  await expect(images).toHaveAttribute('src', asset(revision, 'screenshot.desktop'))
  await button('版本对比').click()
  await button('手机端').click()
  await expect(images).toHaveCount(2)
  for (const [index, id] of [baseline, revision].entries()) {
    const image = images.nth(index)
    await expect(image).toHaveAttribute('src', asset(id, 'screenshot.mobile'))
    await expect
      .poll(() => image.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight]))
      .toEqual([390, 844])
  }
  await gallery.getByRole('button', { name: /放大截图.*原始基线/ }).click()
  await expect(button('缩小截图')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(button('缩小截图')).toHaveCount(0)
  await expect(images).toHaveCount(2)

  await entry('代码变更').click()
  await expect(gallery.locator('pre.gallery-code')).toContainText('diff --git a/style.css b/style.css')
  await entry('检查结果').click()
  await expect(gallery.getByRole('heading', { name: /项检查通过/ })).toBeVisible()
  await entry('交付报告').click()
  const report = gallery.getByRole('link', { name: '下载报告' })
  await expect(report).toHaveAttribute('href', asset(revision, 'report'))
  await expect(gallery.locator('pre.gallery-copy')).toContainText(sampleTitle)
  await gallery.getByRole('button', { name: '查看工单' }).click()
  await expect(page.getByRole('combobox', { name: '交付版本' })).toHaveValue(revision)
  await button('返回产物中心').click()
  await expect(report).toHaveAttribute('href', asset(revision, 'report'))
  expect(writes).toEqual([])

  await button('放到展示屏').click()
  await expect(gallery).toHaveCount(0)
  await expect(display).toContainText('交付报告')
  await page.reload()
  await expect(display).toContainText('交付报告')
  await display.click()
  await expect(report).toHaveAttribute('href', asset(revision, 'report'))
  await button('恢复自动展示').click()
  await expect(display).toContainText('页面预览')
  const endpoint = '/api/workspaces/' + w + '/showcase'
  expect(writes).toEqual([endpoint, endpoint])
  expect(office.snapshot(w).tasks[0].status).toBe('in_review')
})
