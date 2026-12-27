import { test, expect } from './fixtures.js'

test('手机设置容器限制和强制隔离，离开再打开仍保留 @no-webgl', async ({ page, studio }) => {
  await studio.open(page)
  const dialog = page.getByRole('dialog')
  const open = async () => {
    await page.getByRole('button', { name: '项目中心', exact: true }).click()
    await dialog.getByRole('button', { name: '项目隔离', exact: true }).click()
    await expect(dialog.getByRole('combobox', { name: 'AI 工作区' })).toBeVisible()
  }
  await open()
  const mode = dialog.getByRole('combobox', { name: 'AI 工作区' })
  await expect(mode).toHaveValue('local')
  await dialog.getByRole('checkbox', { name: /强制容器/ }).check()
  await expect(mode).toHaveValue('container')
  await expect(mode).toBeDisabled()
  const memory = dialog.getByRole('spinbutton', { name: /内存上限/ })
  const save = dialog.getByRole('button', { name: '保存隔离设置' })
  await memory.fill('384')
  await expect(save).toBeDisabled()
  await expect(dialog.getByRole('alert')).toContainText('预留')
  await memory.fill('1024')
  await save.click()
  await expect(dialog.getByRole('status')).toContainText('已保存')
  await dialog.locator('summary').click()
  expect(await dialog.locator('.sheet-content').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  )
  await dialog.getByRole('button', { name: '关闭' }).click()
  await open()
  await expect(memory).toHaveValue('1024')
  await expect(mode).toHaveValue('container')
  await dialog.getByRole('button', { name: '恢复默认' }).click()
  await expect(mode).toHaveValue('local')
  await expect(mode).toBeEnabled()
})
