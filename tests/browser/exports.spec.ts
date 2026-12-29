import { expect, test } from '@playwright/test'
import { join, resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { uid } from '../../apps/server/store/index.js'
import { setup } from '../workspace/fixture.js'

test('本机所有者核对历史导入、自建项目写授权与验证副本 @no-webgl', async ({ page }) => {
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
  )
  try {
    const {
      w,
      app: { offices: o },
    } = f
    const s = o.store
    await f.run()
    const { id } = s.need<{ id: string }>("SELECT id FROM runs WHERE workspace_id=? AND mode='verify'", w)
    s.run(
      "DELETE FROM commands WHERE name IN ('export.open','export.release') AND json_extract(result_json,'$.runId')=?",
      id,
    )
    const dir = join(s.data, 'copies', w, id)
    await mkdir(dir)
    await writeFile(join(dir, 'proof'), 'record')
    const managed = await o.newProject(w, {
      commandId: uid(),
      name: '本机草稿',
      expectedVersion: s.office(w).version,
    })
    s.transaction(() =>
      o.changeRoot(w, { rootId: managed.id, action: 'read', expectedVersion: s.office(w).version }),
    )
    s.command(w, 'import.intent', { commandId: uid() }, () => ({
      project: 'pine/p' + 'a'.repeat(32),
      digest: 'b'.repeat(64),
      origin: 'c'.repeat(64),
    }))
    const folder = join(f.dir, 'legacy')
    await mkdir(folder)
    await writeFile(join(folder, 'version'), 'old')
    await o.backend.identify(folder)
    await writeFile(join(folder, 'version'), 'new')
    Object.assign(o, { picker: async () => folder })
    const origin = await f.app.api.listen({ host: '127.0.0.1', port: 0 })
    await page.addInitScript((id) => sessionStorage.setItem('pine.office', id), w)
    await page.goto(origin + '/#entry=' + f.app.ticket)
    await expect(page.locator('header')).toContainText('本地已连接')
    const dialog = page.getByRole('dialog')
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    const fits = async () =>
      expect(
        await dialog.locator('.sheet-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true)
    await page.getByRole('button', { name: '办公室设置', exact: true }).click()
    await button('选择本机仓库').click()
    await expect(dialog).toContainText('历史内容与当前目录不同')
    await fits()
    await button('使用历史版本并重新选择原目录').click()
    await expect(dialog).toContainText('legacy')
    await button('授权修改副本').click()
    await button('确认授权修改副本').click()
    await expect(button('授权修改副本')).toHaveCount(0)
    expect(o.root(w, managed.id, true).id).toBe(managed.id)
    await button('关闭').click()
    await page.getByRole('button', { name: '项目中心', exact: true }).click()
    await button('版本中心').click()
    await expect(button('核对并关闭未完成的导入')).toBeDisabled()
    await dialog.getByLabel('导入核对依据').fill('确认导入进程已结束')
    await dialog.getByRole('checkbox', { name: /我已核实导入进程/ }).check()
    await button('核对并关闭未完成的导入').click()
    await expect(button('核对并关闭未完成的导入')).toHaveCount(0)
    await button('核对导出副本').click()
    await expect(button('确认隔离转存')).toBeDisabled()
    await dialog.getByLabel('副本核对依据').fill('核对历史验证进程')
    await dialog.getByRole('checkbox', { name: /我已核实进程结束/ }).check()
    await fits()
    await button('确认隔离转存').click()
    await dialog.getByText(/已保全的导出副本/).click()
    await expect(dialog).toContainText('核对历史验证进程')
    await fits()
  } finally {
    await cleanup()
  }
})
