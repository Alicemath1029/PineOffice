import { expect, test, type Page, type Locator } from '@playwright/test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createApp } from '../../apps/server/http/app.js'
import { layerCLI } from '../../apps/server/workspace/layer-cli.js'

type Offices = Awaited<ReturnType<typeof createApp>>['offices']
async function owner(page: Page, storage: 'git' | 'layerfs', run: (offices: Offices) => Promise<void>) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-goals-browser-')))
  if (storage === 'layerfs') {
    // Never recursively remove data that may still contain a live mount.
    console.log('LayerFS test data retained for safe offline cleanup ' + dir)
  }
  const data = join(dir, 'office')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { api, ticket, offices } = await createApp({
    data,
    storage,
    codex: false,
    web: resolve(process.env.PINE_LAYERFS_TEST_WEB || 'dist/web'),
  })
  try {
    const origin = await api.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(origin + '/#entry=' + ticket)
    await expect(page.locator('header')).toContainText('本地已连接')
    await run(offices)
    expect(errors).toEqual([])
  } finally {
    await api.close()
    if (storage === 'layerfs')
      expect(await layerCLI(join(data, 'layerfs'))('workspace', 'list')).toEqual({ items: [] })
    else await rm(dir, { recursive: true, force: true })
  }
}

async function fits(dialog: Locator) {
  expect(
    await dialog.locator('.sheet-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true)
}

test('LayerFS · 研发目标重新规划、授权、自动返工与人工复核', async ({ page }) => {
  test.skip(process.env.PINE_LAYERFS_LIVE !== '1', '需要真实 LayerFS 宿主挂载')
  await owner(page, 'layerfs', async () => {
    const dialog = page.getByRole('dialog')
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    await page.getByRole('button', { name: '项目中心' }).click()
    await button('研发目标').click()
    await button('使用商品页返工演练').click()
    await button('添加步骤').click()
    await dialog.getByLabel('第 2 步任务').fill('确认商品页标题完整显示')
    await dialog.getByLabel('第 2 步的前置步骤').selectOption('n1')
    await expect(dialog.getByLabel('第 1 步的前置步骤')).toBeDisabled()
    const desktop = page.viewportSize()!
    await page.setViewportSize({ width: 320, height: 760 })
    await fits(dialog)
    await button('保存草稿').click()
    await expect(dialog).toContainText('依赖第 1 步')
    await fits(dialog)
    await page.setViewportSize(desktop)
    await expect(button('授权并启动')).toBeDisabled()
    await button('重新规划').click()
    await button('删除第 2 步').click()
    await dialog.getByLabel('总尝试次数').fill('2')
    await button('保存新版草稿').click()
    const version = dialog.getByLabel('计划版本')
    await expect(version).toHaveValue('2')
    await version.selectOption('1')
    await expect(dialog).toContainText('这是历史计划')
    await expect(button('授权并启动')).toHaveCount(0)
    await version.selectOption('2')
    await expect(button('授权并启动')).toBeDisabled()
    await dialog.getByRole('checkbox', { name: /我已核对第 2 版/ }).check()
    await button('授权并启动').click()
    await expect(dialog).toContainText('待复核', { timeout: 50000 })
    await expect(dialog).toContainText('返工 1 次')
    await expect(button('确认完成目标')).toBeDisabled()
    await button('复核交付').click()
    await button('验收').click()
    await button('确认验收').click()
    await expect(button('版本中心')).toBeVisible()
    await button('查看研发目标').click()
    await dialog.getByRole('checkbox', { name: /我已复核结果/ }).check()
    await button('确认完成目标').click()
    await expect(dialog).toContainText('已完成')
    await expect(button('重新规划')).toHaveCount(0)

    await button('全部目标').click()
    await button('使用商品页返工演练').click()
    await dialog.getByLabel('目标名称').fill('限制返工次数')
    await dialog.getByLabel('单步返工上限').fill('0')
    await button('保存草稿').click()
    await dialog.getByRole('checkbox', { name: /我已核对第 1 版/ }).check()
    await button('授权并启动').click()
    await expect(dialog).toContainText('需人工处理', { timeout: 25000 })
    await expect(dialog).toContainText('已达到自动返工上限')
    await expect(dialog).toContainText('尝试 1 次')
    await button('取消目标').click()
    await button('确认取消目标').click()
    await expect(dialog).toContainText('已取消')
    await expect(button('重新规划')).toHaveCount(0)
  })
})

test('Git 兼容 · 移动端紧急停止、刷新后仍锁定和人工解除 @no-webgl', async ({ page }) => {
  await owner(page, 'git', async (offices) => {
    // Simulate a persisted Git receipt after a crash, without performing any remote operation.
    const w = offices.lobby().workspaces[0].id
    const receipt = crypto.randomUUID()
    offices.store.run(
      "INSERT INTO git_operations(id,workspace_id,root_id,kind,branch,state,created_at) VALUES(?,?,?,'branch','release','unconfirmed',?)",
      receipt,
      w,
      offices.snapshot(w).roots[0].id,
      Date.now(),
    )
    const dialog = page.getByRole('dialog')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('项目中心').click()
    await expect(dialog).toContainText('项目中心')
    await expect(button('研发目标')).toHaveCount(0)
    await button('关闭').click()
    await button('紧急停止').click()
    await dialog.getByLabel('停止原因').fill('检查运行结果')
    await button('确认紧急停止').click()
    const alert = page.getByRole('alert').filter({ hasText: '所有办公室锁定' })
    await expect(alert).toBeVisible()
    await page.reload()
    await expect(alert).toBeVisible()
    await button('查看与解除').click()
    await expect(dialog).toContainText('检查运行结果')
    await expect(button('确认解除锁定')).toBeDisabled()
    await dialog.getByLabel('解除理由').fill('已核对')
    await expect(button('确认解除锁定')).toBeDisabled()
    await dialog.getByRole('checkbox', { name: /人工核对以上 1 项旧 Git 操作/ }).check()
    await fits(dialog)
    await button('确认解除锁定').click()
    await expect(alert).toHaveCount(0)
    await expect(button('紧急停止')).toBeVisible()
    expect(
      offices.store.need<{ state: string }>('SELECT state FROM git_operations WHERE id=?', receipt).state,
    ).toBe('unconfirmed')
  })
})
