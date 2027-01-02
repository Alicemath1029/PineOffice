import { readFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import { sampleTitle } from '../../packages/shared/index.js'
import { test, expect } from './fixtures.js'

const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole('button', { name, exact: typeof name === 'string' })
const dialog = (page: Page) => page.getByRole('dialog')
const workbench = (page: Page) => page.getByRole('complementary', { name: '工作台' })
const taskCard = (page: Page, title = sampleTitle) =>
  workbench(page).getByRole('button').filter({ hasText: title })
const switcher = (page: Page) => page.getByTitle('切换办公室')
const closeDialog = async (page: Page) => {
  await button(dialog(page), '关闭').click()
  await expect(dialog(page)).toHaveCount(0)
}
async function noOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        Math.max(
          0,
          document.documentElement.scrollWidth - window.innerWidth,
          ...Array.from(
            document.querySelectorAll('dialog[open], .sheet-content'),
            (el) => el.scrollWidth - el.clientWidth,
          ),
        ),
      ),
    )
    .toBeLessThanOrEqual(1)
}

async function compareScreenshots(page: Page, mobile: boolean) {
  const d = dialog(page)
  await button(d, mobile ? /手机端/ : /桌面端/).click()
  await expect(button(d, mobile ? /手机端/ : /桌面端/)).toHaveAttribute('aria-pressed', 'true')
  const sources: string[] = []
  for (const name of ['修改前', '本次结果']) {
    const img = d.getByRole('img', { name })
    await expect(img).toBeVisible()
    await expect
      .poll(() => img.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight]))
      .toEqual(mobile ? [390, 844] : [1440, 900])
    const src = await img.getAttribute('src')
    expect(src).toMatch(/^\/api\/workspaces\/[^/]+\/artifacts\//)
    sources.push(src!)
  }
  expect(sources[0]).not.toEqual(sources[1])
  await button(d, '放大本次结果').click()
  await button(d, '缩小截图').click()
  return sources
}

async function downloadText(page: Page, label: string) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog(page).getByRole('link', { name: label }).click(),
  ])
  expect(await download.failure()).toBeNull()
  return readFile(await download.path(), 'utf8')
}

test('实际交付 · 首版手机失败、退回、复测、下载、验收与刷新持久化', async ({ page, studio }) => {
  await studio.open(page)
  const d = dialog(page)
  const accept = button(d, '验收')
  const trial = button(d, '确认演练')
  const partial = d.getByRole('checkbox', { name: /不完整/ })
  const versions = d.getByRole('combobox', { name: '交付版本' })
  const requests: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST') requests.push(new URL(r.url()).pathname)
  })
  await taskCard(page).click()
  await expect(button(d, '本地演练')).toHaveAttribute('aria-pressed', 'true')
  await partial.check()
  await trial.click()
  await expect(button(d, '退回修改')).toBeVisible({ timeout: 35_000 })
  await expect(accept).toBeDisabled()
  await expect(d.getByText('发现问题', { exact: true })).toBeVisible()
  const failed = await versions.inputValue()
  const [before, broken] = await compareScreenshots(page, true)
  await expect(d.getByText(/^未通过 ·/)).toBeVisible()
  await compareScreenshots(page, false)
  await expect(d.getByText(/^通过 ·/)).toBeVisible()
  await closeDialog(page)
  await button(workbench(page), /1 个问题待处理/).click()
  await expect(versions).toHaveValue(failed)
  expect(requests.filter((url) => url.endsWith('/runs'))).toHaveLength(1)

  await button(d, '退回修改').click()
  await d.getByLabel('退回意见').fill('手机标题完整换行，桌面仍保持单行。')
  await button(d, '确认退回').click()
  await expect(partial).not.toBeChecked()
  await expect(d.getByText(/退回意见.*手机标题完整换行/)).toBeVisible()
  await trial.click()
  await expect(accept).toBeEnabled({ timeout: 35_000 })
  const passed = await versions.inputValue()
  expect(passed).not.toEqual(failed)
  const [original, fixed] = await compareScreenshots(page, true)
  expect(original).toBe(before)
  expect(fixed).not.toBe(broken)
  await expect(d.getByText(/^通过 ·/)).toBeVisible()
  await compareScreenshots(page, false)
  await expect(d.getByText(/^通过 ·/)).toBeVisible()
  await expect(versions.locator('option')).toHaveCount(3)
  await versions.selectOption(failed)
  await expect(d.getByText(/正在查看历史证据/)).toBeVisible()
  await expect(accept.and(page.locator(':enabled'))).toHaveCount(0)
  await versions.selectOption(passed)
  await d.getByText('查看补丁内容', { exact: true }).click()
  await expect(d.getByText(/diff --git a\/style\.css/)).toBeVisible()
  const patch = await downloadText(page, '下载补丁')
  expect(patch).toContain('diff --git a/style.css b/style.css')
  expect(patch).toMatch(/^\+.*white-space:\s*normal/m)
  const report = await downloadText(page, '下载验证报告')
  expect(report).toContain(sampleTitle)
  expect(report).toContain('390 × 844')
  expect(report).toContain('1440 × 900')
  expect(report).toContain('style.css')
  await accept.click()
  await button(d, '确认验收').click()
  await expect(d.getByText('已验收', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.locator('header')).toContainText('本地已连接')
  await expect(button(page, /个问题待处理/)).toHaveCount(0)
  await button(workbench(page), '工单').click()
  await button(workbench(page), '已结束').click()
  await taskCard(page).click()
  await expect(d.getByText('已验收', { exact: true })).toBeVisible()
  await expect(versions).toHaveValue(passed)
  await expect(accept).toHaveCount(0)
  const snapshot = studio.office.snapshot(studio.office.lobby().workspaces[0].id)
  expect(snapshot.tasks).toHaveLength(1)
  expect(snapshot.tasks[0].acceptedBy).toBeTruthy()
  expect(snapshot.runs.map((r) => r.mode).reverse()).toEqual([
    'verify',
    'sample',
    'verify',
    'report',
    'sample',
    'verify',
    'report',
  ])
  expect(snapshot.runs.every((r) => r.status === 'completed')).toBe(true)
  expect(requests.filter((url) => url.endsWith('/runs'))).toHaveLength(2)
  expect(requests.filter((url) => url.endsWith('/decision'))).toHaveLength(2)
})

test('跨窗口工作空间隔离 · 从同名员工到创建工单、暂停、归档和恢复', async ({ page, studio }) => {
  await studio.open(page)
  const d = dialog(page)
  const original = studio.office.lobby().workspaces[0]
  const peer = await page.context().newPage()
  try {
    await peer.goto(studio.origin)
    await expect(switcher(peer)).toContainText(original.name)
    await switcher(page).click()
    await button(d, '新建办公室').click()
    await d.getByLabel('项目名称').fill('记账应用')
    await button(d, '已有团队').click()
    await button(d, '创建并进入').click()
    await expect(switcher(page)).toContainText('记账应用')
    const current = studio.office.lobby().workspaces.find((x) => x.name === '记账应用')!
    const first = studio.office.team(original.id)[0],
      second = studio.office.team(current.id)[0]
    expect(first.name).toBe(second.name)
    expect(first.id).not.toBe(second.id)
    await expect(taskCard(page)).toHaveCount(0)
    await button(workbench(page), '团队').click()
    await button(workbench(page), '添加员工').click()
    await d.getByLabel('姓名').fill('小舟')
    await d.getByLabel('岗位').fill('交互设计师')
    await button(d, '加入办公室').click()
    await expect(button(workbench(page), /^小舟\s+交互设计师/)).toBeVisible()
    await expect(button(workbench(page), '查看小舟的电脑')).toBeVisible()
    await button(workbench(page), '新建工单').click()
    await d.getByLabel('任务标题').fill('记账页筛选设计')
    await button(d, '小舟').click()
    await button(d, '保存草稿').click()
    await expect(d.getByText('记账页筛选设计', { exact: true })).toBeVisible()
    await expect(button(d, '确认只读派单')).toBeDisabled()
    await closeDialog(page)
    await expect(switcher(peer)).toContainText(original.name)
    await expect(taskCard(peer)).toBeVisible()
    await expect(peer.getByText('小舟', { exact: true })).toHaveCount(0)
    await expect(taskCard(peer, '记账页筛选设计')).toHaveCount(0)

    await button(page, '更多选项').click()
    await button(page, '办公室设置').click()
    await button(d, '暂停派单').click()
    await expect(button(d, '恢复派单')).toBeEnabled()
    await button(d, '归档').click()
    await button(d, '确认归档').click()
    await expect(button(d, '恢复到暂停状态')).toBeEnabled()
    await closeDialog(page)
    await expect(button(workbench(page), '新建工单')).toBeDisabled()
    await expect(taskCard(page, '记账页筛选设计')).toBeVisible()
    await button(page, '更多选项').click()
    await button(page, '办公室设置').click()
    await button(d, '恢复到暂停状态').click()
    await expect(button(d, '恢复派单')).toBeEnabled()
    expect(studio.office.store.office(current.id).status).toBe('paused')
    await button(d, '恢复派单').click()
    await expect(button(d, '暂停派单')).toBeEnabled()
    await closeDialog(page)
    await switcher(page).click()
    await button(d, new RegExp(original.name)).click()
    await expect(taskCard(page)).toBeVisible()
    await expect(taskCard(page, '记账页筛选设计')).toHaveCount(0)
    await switcher(page).click()
    await button(d, /记账应用/).click()
    await page.reload()
    await expect(switcher(page)).toContainText('记账应用')
    await expect(taskCard(page, '记账页筛选设计')).toBeVisible()
    expect(studio.office.team(current.id)[0].id).toBe(second.id)
    await expect(switcher(peer)).toContainText(original.name)
  } finally {
    await peer.close()
  }
})

test('总览、巡视与工位切换 · 键盘输入隔离，道具不会发起业务写请求', async ({ page, studio }) => {
  await studio.open(page)
  const stage = page.getByRole('region', { name: '办公室场景' })
  await expect(stage.locator('canvas')).toBeVisible()
  await expect(button(stage, '走近小屿')).toBeVisible()
  const issued: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') issued.push(request.method())
  })
  await expect(stage.locator('.toys')).toBeHidden()
  await button(stage, '互动').click()
  for (const name of ['送咖啡', '捕虫网', '玩具锤']) {
    await button(stage, name).click()
    await button(stage, name).evaluate((el) => {
      for (let i = 1; i < 100; i++) (el as HTMLButtonElement).click()
    })
  }
  await expect(stage.locator('.toys')).toBeVisible()
  await button(stage, '走近小屿').click()
  await expect(stage.locator('.toys')).toBeHidden()
  await expect(button(stage, '查看工单')).toBeVisible()
  await button(stage, '返回办公室').click()
  await button(stage, '互动').click()
  await button(stage, '巡视').click()
  await expect(stage.locator('.toys')).toBeHidden()
  await expect(stage.locator('canvas')).toHaveAttribute('tabindex', '0')
  await page.keyboard.press('n')
  const field = dialog(page).getByLabel('任务标题')
  await field.pressSequentially('wasden?')
  await expect(field).toHaveValue('wasden?')
  await expect(dialog(page)).toHaveAccessibleName('新建工单')
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(stage, '巡视')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(button(stage, '总览')).toHaveAttribute('aria-pressed', 'true')
  await expect(stage.locator('.toys')).toBeHidden()
  await button(stage, '列表').click()
  await expect(stage.locator('canvas')).toHaveCount(0)
  await button(stage, '总览').click()
  await expect(stage.locator('canvas')).toBeVisible()
  expect(issued).toEqual([])
})

test('SSE 断开时阻止新工单，重连后恢复离线期间的变动且不重复', async ({ page, studio }) => {
  await studio.open(page)
  const workspace = studio.office.lobby().workspaces[0]
  const root = page.locator('[data-workspace]')
  const title = '断线期间新增的工单'
  await expect(root).toHaveAttribute('data-workspace', workspace.id)
  await page.context().setOffline(true)
  studio.disconnect()
  try {
    await expect(page.locator('header')).toContainText('重连中')
    await expect(button(workbench(page), '新建工单')).toBeDisabled()
    studio.office.store.transaction(() => {
      studio.office.newTask(workspace.id, { title, employeeId: studio.office.team(workspace.id)[0].id })
    })
    await expect(taskCard(page, title)).toHaveCount(0)
  } finally {
    await page.context().setOffline(false)
  }
  await expect(page.locator('header')).toContainText('本地已连接')
  await expect(taskCard(page, title)).toHaveCount(1)
  await expect(root).toHaveAttribute('data-cursor', String(studio.office.snapshot(workspace.id).cursor))
  await expect(button(workbench(page), '新建工单')).toBeEnabled()
  const subsequent = '已重建事件订阅'
  studio.office.store.transaction(() => {
    studio.office.newTask(workspace.id, {
      title: subsequent,
      employeeId: studio.office.team(workspace.id)[0].id,
    })
  })
  await expect(taskCard(page, subsequent)).toHaveCount(1)
  await expect(page.locator('.studio-tickets .task-link')).toHaveCount(1)
  await button(workbench(page), '工单').click()
  await expect(taskCard(page, subsequent)).toHaveCount(1)
  await expect(taskCard(page, title)).toHaveCount(1)
})

test.describe('小屏设备', { tag: '@no-webgl' }, () => {
  test('无 WebGL 时使用工位列表，在 360px 下完成演练、复核与验收', async ({ page, studio }) => {
    await studio.open(page)
    const d = dialog(page)
    const stage = page.getByRole('region', { name: '办公室场景' })
    await expect(page.locator('[data-workspace]')).toHaveClass(/\bstill\b/)
    await expect(stage.getByText(/已切换到工位列表/)).toBeVisible()
    await expect(stage.locator('canvas')).toHaveCount(0)
    await noOverflow(page)
    await button(stage, /小屿/).click()
    await expect(button(d, '确认演练')).toBeEnabled()
    await noOverflow(page)
    await button(d, '确认演练').click()
    await expect(button(d, '验收')).toBeEnabled({ timeout: 35_000 })
    await noOverflow(page)
    await compareScreenshots(page, true)
    await compareScreenshots(page, false)
    await noOverflow(page)
    await button(d, '验收').click()
    await button(d, '确认验收').click()
    await expect(d.getByText('已验收', { exact: true })).toBeVisible()
    await closeDialog(page)
    await noOverflow(page)
  })
})
