import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { setup } from '../workspace/fixture.js'
import { defaultLimits } from '../../packages/shared/goals.js'
import { defaultProject } from '../../packages/shared/project.js'
import { uid } from '../../apps/server/store/index.js'

async function studio(page: Page, site = false) {
  let cleanup: () => Promise<void> = async () => {}
  const f = await setup(
    {
      after(fn) {
        cleanup = async () => {
          await (fn as () => Promise<void>)()
        }
      },
      diagnostic(message) {
        console.log(message)
      },
    },
    false,
    resolve(process.env.PINE_LAYERFS_TEST_WEB || 'dist/web'),
    site,
  )
  const login = async () => {
    const origin = await f.app.api.listen({ host: '127.0.0.1', port: 0 })
    await page.addInitScript((id) => sessionStorage.setItem('pine.office', id), f.w)
    await page.goto(origin + '/#entry=' + f.app.ticket)
    await expect(page.locator('header')).toContainText('本地已连接')
  }
  const dialog = page.getByRole('dialog')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const open = async (title: string) => {
    await page.getByRole('button', { name: '项目中心', exact: true }).click()
    await button(title).click()
  }
  return { f, login, cleanup, dialog, button, open }
}

test('协作审查标明候选和运行，按账单核对缺失用量 @no-webgl', async ({ page }) => {
  const { f, login, cleanup, dialog, button, open } = await studio(page)
  try {
    f.behavior.reportUsage = false
    const first = await f.run()
    await login()
    const fits = async () =>
      expect(
        await dialog.locator('.sheet-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true)
    await open('用量与预算')
    await expect(dialog).toContainText('1 次费用未知')
    await dialog.getByText('按账单核对', { exact: true }).click()
    await dialog.getByLabel('输入 Token（含缓存）').fill('12')
    await dialog.getByLabel('缓存 Token').fill('2')
    await dialog.getByLabel('输出 Token').fill('4')
    await dialog.getByLabel('实付费用（美元）').fill('0.36')
    await dialog.getByLabel('核对依据').fill('十二月账单')
    await fits()
    await dialog.getByRole('checkbox', { name: /已核对运行和账单/ }).check()
    await button('确认核对用量').click()
    await expect(dialog).toContainText('本机所有者已核对')
    await expect(dialog).toContainText('十二月账单')
    await expect(dialog).toContainText('0 次费用未知')
    await expect(dialog.locator('.usage-totals')).toContainText('$0.36')
    await expect(dialog.locator('.usage-totals')).toContainText('16')
    await button('关闭').click()
    f.behavior.reportUsage = true
    await open('团队协作')
    await button('讨论与委派').click()
    await dialog.getByRole('combobox', { name: '操作' }).selectOption('review')
    await dialog.getByLabel('讨论内容').fill('检查候选')
    await dialog.getByRole('checkbox', { name: /候选修订/ }).check()
    await button('发送给成员').click()
    await expect(dialog).toContainText('当前版本 · 审查修订 ' + first.body.revisionId.slice(0, 12))
    await expect(dialog.locator('.coop-thread')).toContainText('运行')
    await fits()
    await button('关闭').click()
    await open('工单看板')
    await dialog.getByRole('button', { name: /管理工单 · 讨论/ }).click()
    await expect(dialog.getByLabel('任务标题')).toHaveAttribute('readonly', '')
    await expect(dialog.getByLabel('任务说明')).toHaveAttribute('readonly', '')
    await expect(dialog.getByLabel('负责人')).toBeDisabled()
    await expect(dialog.getByLabel('优先级')).toBeEnabled()
  } finally {
    await cleanup()
  }
})

test('版本中心在目标待复核时保留下载，确认目标完成后才展示发布', async ({ page }) => {
  const { f, login, cleanup, dialog, button, open } = await studio(page, true)
  try {
    const { w, rootId, app } = f
    const { goals, s } = app.queue
    s.run(
      'INSERT INTO project_config VALUES(?,?,1,?)',
      w,
      rootId,
      JSON.stringify({ ...defaultProject(), enabled: true }),
    )
    const { id } = await goals.save(w, {
      commandId: uid(),
      plan: {
        title: '检查静态项目',
        requirement: '更新项目',
        criteria: '页面可用',
        constraints: '',
        rootId,
        limits: defaultLimits(),
        nodes: [
          {
            key: 'first',
            mode: 'write',
            employeeId: app.offices.team(w)[0].id,
            title: '交付首页',
            dependsOn: [],
          },
        ],
      },
    })
    const g = goals.current(w, id)
    await goals.approve(w, id, {
      commandId: uid(),
      confirmed: true,
      expectedVersion: g.version,
      digest: g.digest,
    })
    await expect.poll(() => goals.current(w, id).status, { timeout: 30000 }).toBe('review')
    await login()
    const goal = async () => {
      await open('研发目标')
      await dialog.getByRole('button', { name: /检查静态项目/ }).click()
    }
    await goal()
    await button('复核交付').click()
    await button('验收').click()
    await button('确认验收').click()
    await button('版本中心').click()
    await expect(dialog).toContainText('请先在研发目标中确认完成')
    await expect(dialog.getByRole('link', { name: '下载源码包' })).toBeVisible()
    await expect(button('发布到主分支')).toHaveCount(0)
    await button('关闭').click()
    await goal()
    await dialog.getByRole('checkbox', { name: /我已复核结果/ }).check()
    await button('确认完成目标').click()
    await expect(dialog).toContainText('已完成')
    await button('关闭').click()
    await open('版本中心')
    await expect(button('发布到主分支')).toBeVisible()
    expect(f.behavior.publications).toBe(0)
  } finally {
    await cleanup()
  }
})
