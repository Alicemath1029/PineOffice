import { expect, test } from '@playwright/test'
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createApp } from '../../apps/server/http/app.js'
import { layerCLI } from '../../apps/server/workspace/layer-cli.js'

test('LayerFS · 策略改进离线评测、人工试用与撤回', async ({ page }) => {
  test.skip(process.env.PINE_LAYERFS_LIVE !== '1', '需要真实 LayerFS 宿主挂载')
  test.setTimeout(150_000)
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-learning-browser-')))
  // Do not recursively remove a workspace in the event of an interrupted mount.
  console.log('LayerFS test data retained for safe offline cleanup ' + dir)
  const data = join(dir, 'office')
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const { api, ticket } = await createApp({
    data,
    storage: 'layerfs',
    codex: false,
    web: resolve(process.env.PINE_LAYERFS_TEST_WEB || 'dist/web'),
  })
  const dialog = page.getByRole('dialog')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const state = dialog.getByRole('status')
  const checkbox = dialog.getByRole('checkbox', { name: /我已核对项目与评测记录/ })
  const reason = dialog.getByLabel('操作理由')
  const fits = async () => {
    expect(
      await dialog.locator('.sheet-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true)
  }
  const visit = async (name: string) => {
    await page.getByRole('button', { name: '项目中心', exact: true }).click()
    await button(name).click()
  }
  const rehearse = async (number: number) => {
    await visit('研发目标')
    await button('使用商品页返工演练').click()
    await dialog.getByLabel('目标名称').fill('策略演练 ' + number)
    await button('保存草稿').click()
    await dialog.getByRole('checkbox', { name: /我已核对第 1 版/ }).check()
    await button('授权并启动').click()
    await expect(dialog).toContainText('待复核', { timeout: 45_000 })
    await expect(dialog).toContainText('返工 1 次')
    await button('关闭').click()
  }
  try {
    const origin = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(origin + '/#entry=' + ticket)
    await expect(page.locator('header')).toContainText('本地已连接')
    await visit('策略改进')
    await expect(dialog).toContainText('还没有策略提议')
    await button('生成提议并评测').click()
    await expect(state).toHaveText('评测未通过')
    await expect(button('确认批准试用')).toHaveCount(0)
    await button('关闭').click()

    await rehearse(1)
    await rehearse(2)
    await visit('策略改进')
    await button('生成提议并评测').click()
    await expect(state).toHaveText('待审批')
    await expect(dialog).toContainText('离线评测通过')
    await expect(button('确认批准试用')).toBeDisabled()
    await expect(checkbox).toBeDisabled()
    await fits()
    const desktop = page.viewportSize()!
    await page.setViewportSize({ width: 320, height: 760 })
    await dialog.getByText('查看 2 份验收凭证').click()
    await expect(dialog.getByRole('button', { name: /查看原工单/ })).toHaveCount(2)
    await dialog.locator('summary').filter({ hasText: '提议摘要' }).click()
    await fits()
    await reason.fill('先观察一次对手机端问题的发现顺序')
    await dialog.getByLabel('试用次数').selectOption('2')
    await checkbox.check()
    await dialog.getByLabel('试用次数').selectOption('1')
    await expect(checkbox).not.toBeChecked()
    await expect(button('确认批准试用')).toBeDisabled()
    await checkbox.check()
    await button('确认批准试用').click()
    await expect(state).toHaveText('试用中')
    await expect(dialog).toContainText('本阶段已用 0 / 1 次')
    await expect(button('生成提议并评测')).toBeDisabled()
    await fits()
    await button('关闭').click()
    await page.setViewportSize(desktop)

    await rehearse(3)
    await visit('策略改进')
    await expect(state).toHaveText('待采纳')
    await expect(dialog).toContainText('试用 · 首次失败提前')
    await expect(button('查看工单')).toBeVisible()
    await expect(button('确认限期采纳')).toBeDisabled()
    await reason.fill('试用有改善，继续限期观察')
    await checkbox.check()
    await button('确认限期采纳').click()
    await expect(state).toHaveText('已限期采纳')
    await expect(dialog).toContainText('本阶段已用 0 / 10 次')
    await expect(button('确认撤回策略')).toBeDisabled()
    await reason.fill('恢复桌面端优先')
    await checkbox.check()
    await button('确认撤回策略').click()
    await expect(state).toHaveText('已撤回')
    await expect(button('生成提议并评测')).toBeEnabled()

    await page.reload()
    await visit('策略改进')
    await expect(state).toHaveText('已撤回')
    await expect(dialog).toContainText('恢复桌面端优先')
    await expect(dialog).toContainText('试用 · 首次失败提前')
    await expect(checkbox).toHaveCount(0)
    await dialog.getByLabel('提议记录').selectOption({ index: 1 })
    await expect(state).toHaveText('评测未通过')
    await button('生成提议并评测').click()
    await expect(state).toHaveText('待审批')
    await reason.fill('等待补充样本')
    await checkbox.check()
    await button('拒绝提议').click()
    await expect(reason).toHaveValue('')
    await expect(checkbox).not.toBeChecked()
    await reason.fill('补充不同工单后重新评测')
    await checkbox.check()
    await button('确认拒绝提议').click()
    await expect(state).toHaveText('已拒绝')
    expect(errors).toEqual([])
  } finally {
    await api.close()
    expect(await layerCLI(join(data, 'layerfs'))('workspace', 'list')).toEqual({ items: [] })
  }
})
