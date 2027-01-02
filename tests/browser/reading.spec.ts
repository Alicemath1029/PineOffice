import { test, expect } from './fixtures.js'
import { sampleTitle } from '../../packages/shared/index.js'

for (const phone of [false, true]) {
  test.describe(phone ? '手机工位' : '桌面工位', () => {
    test.use(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {})
    test('从实现核对同一修订的复验，逐层返回保留阅读位置，不代替验收', async ({ page, studio }) => {
      await studio.open(page)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const dock = page.locator('.scene-dock')
      const office = studio.office
      const w = office.lobby().workspaces[0].id
      const [dev, qa] = office.team(w)
      const dialog = page.getByRole('dialog')
      await button('走近' + dev.name).click()
      await dock.getByRole('button', { name: '查看工单' }).click()
      await button('确认演练').click()
      await expect(button('验收')).toBeEnabled({ timeout: 35000 })
      await button('关闭').click()
      await expect(page.locator('canvas[data-travelling]')).toHaveCount(0)
      const s = office.snapshot(w)
      const revision = s.tasks[0].currentRevisionId!
      const verify = s.runs.find((r) => r.revisionId === revision && r.mode === 'verify')!
      const source = s.revisions.find((v) => v.id === revision)!.sourceRunId!
      const writes: string[] = []
      page.on('request', (r) => {
        if (r.method() !== 'GET') writes.push(r.method())
      })
      await button('查看电脑').click()
      await expect(dialog).toContainText(sampleTitle)
      await expect(dialog.locator('.agent-desktop')).toHaveAttribute('data-run-id', source)
      await expect(dialog.getByRole('button', { name: '紧急停止' })).toBeVisible()
      if (!phone) await expect(dialog).toHaveAttribute('data-side', 'right')
      const code = dialog.locator('.agent-source')
      await expect(code).toContainText('style.css')
      const position = await code.evaluate((el) => {
        el.scrollTop = 54
        el.scrollLeft = 21
        return [el.scrollTop, el.scrollLeft]
      })
      expect(position[0] + position[1]).toBeGreaterThan(0)
      await button('查看复验').click()
      const review = dialog.locator('.review-reader')
      await expect(review).toHaveAttribute('data-revision', revision)
      await expect(review).toHaveAttribute('data-verify', verify.id)
      await expect(review).toContainText('实现 · ' + dev.name)
      await expect(review).toContainText('复验 · ' + qa.name)
      await expect(review).toContainText('待验收')
      for (const name of ['修改前', '本次结果']) {
        await expect
          .poll(() =>
            dialog
              .getByRole('img', { name, exact: true })
              .evaluate((el: HTMLImageElement) => el.naturalWidth),
          )
          .toBeGreaterThan(0)
      }
      await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      await button('放大本次结果').click()
      const back = async () => {
        if (phone) await page.goBack()
        else await page.keyboard.press('Escape')
      }
      await expect(button('缩小截图')).toBeVisible()
      await back()
      await expect(button('放大本次结果')).toBeFocused()
      await back()
      await expect(button('查看复验')).toBeFocused()
      await expect(code).toBeVisible()
      expect(await code.evaluate((el) => [el.scrollTop, el.scrollLeft])).toEqual(position)
      await dialog.getByRole('button', { name: '查看工单' }).click()
      await expect(button('验收')).toBeEnabled()
      await expect(dialog.getByRole('button', { name: '紧急停止' })).toBeVisible()
      await expect(dialog.getByRole('combobox', { name: '交付版本' })).toHaveValue(revision)
      await button('返回电脑').click()
      await expect(code).toBeVisible()
      await back()
      await expect(dialog).toHaveCount(0)
      await expect(button('查看电脑')).toBeFocused()
      if (phone) await back()
      else {
        await page.mouse.move(720, 390)
        await page.mouse.wheel(0, 120)
      }
      await expect(button('走近' + dev.name)).toBeVisible()
      expect(writes).toEqual([])
      expect(office.snapshot(w).tasks[0].status).toBe('in_review')
    })
  })
}

test('已返工的历史电脑保留原失败截图，用户可显式跳到当前版本', async ({ page, studio }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await studio.open(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const w = studio.office.lobby().workspaces[0].id
  await button('走近小屿').click()
  await page.locator('.scene-dock').getByRole('button', { name: '查看工单' }).click()
  await dialog.getByRole('checkbox', { name: /不完整/ }).check()
  await button('确认演练').click()
  await expect(button('退回修改')).toBeEnabled({ timeout: 35000 })
  const first = studio.office.snapshot(w)
  const historical = first.tasks[0].currentRevisionId!
  const implementation = first.revisions.find((v) => v.id === historical)!.sourceRunId!
  const failed = first.runs.find((r) => r.mode === 'verify' && r.revisionId === historical)!
  const shot = first.artifacts.find((a) => a.runId === failed.id && a.kind === 'screenshot.mobile')!
  await button('退回修改').click()
  await dialog.getByLabel('退回意见').fill('请修复手机端标题')
  await button('确认退回').click()
  await button('确认演练').click()
  await expect(button('验收')).toBeEnabled({ timeout: 35000 })
  const current = studio.office.snapshot(w).tasks[0].currentRevisionId!
  expect(current).not.toBe(historical)
  await button('关闭').click()
  await button('查看电脑').click()
  await dialog.getByLabel('选择执行记录').selectOption(implementation)
  await button('查看复验').click()
  const review = dialog.locator('.review-reader')
  await expect(review).toHaveAttribute('data-revision', historical)
  await expect(review).toHaveAttribute('data-verify', failed.id)
  await expect(review).toContainText('历史修订')
  await expect(review).toContainText('未通过')
  await expect(review.getByRole('img', { name: '本次结果' })).toHaveAttribute(
    'src',
    '/api/workspaces/' + w + '/artifacts/' + shot.id,
  )
  await button('查看当前版本').click()
  const version = dialog.getByRole('combobox', { name: '交付版本' })
  await expect(version).toHaveValue(current)
  await button('返回电脑').click()
  await expect(review).toHaveAttribute('data-revision', historical)
  await button('返回电脑').click()
  await dialog.getByRole('button', { name: '查看工单' }).click()
  await expect(version).toHaveValue(historical)
  await expect(button('验收')).toHaveCount(0)
  await button('返回电脑').click()
  await expect(dialog.getByLabel('选择执行记录')).toHaveValue(implementation)
})
