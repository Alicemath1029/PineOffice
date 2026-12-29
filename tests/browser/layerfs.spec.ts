import { setup } from '../workspace/fixture.js'
import { expect, test, type Page } from '@playwright/test'
import { httpsStudio } from './https.js'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createApp } from '../../apps/server/http/app.js'
import { layerCLI } from '../../apps/server/workspace/layer-cli.js'

test('LayerFS · 授权项目在独立挂载中交付，下载源码与二次确认发布', async ({ page }) =>
  delivery(page, false))
test.describe('Web 服务', () => {
  test.use({ ignoreHTTPSErrors: true })
  test('远程 LayerFS · HTTPS 独立挂载、验收、源码与发布', async ({ page }) => delivery(page, true))
})
async function delivery(page: Page, remote: boolean) {
  test.skip(process.env.PINE_LAYERFS_LIVE !== '1', '需要真实 LayerFS 宿主挂载')
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-browser-layer-')))
  // Never recursively remove a tree that may still contain a mount.
  console.log('LayerFS test data retained for safe offline cleanup ' + dir)
  const data = join(dir, 'office')
  const root = join(dir, 'daily')
  await mkdir(root)
  await writeFile(join(root, 'title.txt'), 'old')
  await writeFile(join(root, '.env'), 'excluded')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const config: Parameters<typeof createApp>[0] = {
    data,
    web: resolve(process.env.PINE_LAYERFS_TEST_WEB || 'dist/web'),
    grants: [{ path: root, write: true }],
    codex: true,
    // Only the model is simulated. Use the default storage and the real HTTP, browser and CLI.
    start(options) {
      options.onIdentity(randomUUID(), randomUUID())
      return {
        result: (async () => {
          expect(options.write).toBe(true)
          expect((await stat(options.cwd)).dev).not.toBe((await stat(dirname(options.cwd))).dev)
          const path = join(options.cwd, 'title.txt')
          expect(await readFile(path, 'utf8')).toBe('old')
          await writeFile(path, 'new')
          return { status: 'completed' as const, text: '已修改标题。' }
        })(),
        async interrupt() {},
        async steer() {},
        dispose() {},
      }
    },
  }
  const server = remote ? await httpsStudio(config) : undefined
  const { offices, api, ticket } = server ?? (await createApp(config))
  try {
    const lobby = offices.lobby()
    expect(lobby.storage).toBe('layerfs')
    const w = lobby.workspaces[0]
    const rootId = lobby.available[0].id
    offices.store.transaction(() => offices.mount(w.id, rootId, w.version))
    const head = async () => (await offices.inspect(w.id, rootId, true)).info.base
    const initial = await head()
    const origin = server?.origin ?? (await api.listen({ host: '127.0.0.1', port: 0 }))
    await page.goto(origin + '/#entry=' + ticket)
    await expect(page.locator('header')).toContainText(remote ? '服务器已连接' : '本地已连接')
    const dialog = page.getByRole('dialog')
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    await page.getByRole('button', { name: '新建工单', exact: true }).click()
    await dialog.getByLabel('任务标题').fill('更新日报标题')
    await button('保存工单').click()
    await dialog.getByLabel('项目仓库').selectOption({ label: 'daily · 可写副本' })
    await button('Codex 修改').click()
    await dialog.getByRole('checkbox', { name: /允许一次 Codex 任务/ }).check()
    await button('确认修改副本').click()
    await expect(button('验收')).toBeEnabled({ timeout: 35000 })
    await expect(button('版本中心')).toHaveCount(0)
    await button('验收').click()
    await button('确认验收').click()
    await button('版本中心').click()
    const [archive] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('link', { name: '下载源码包' }).click(),
    ])
    const file = await archive.path()
    expect(execFileSync('/usr/bin/tar', ['-tzf', file], { encoding: 'utf8' })).not.toContain('.env')
    expect(execFileSync('/usr/bin/tar', ['-xOzf', file, './title.txt'], { encoding: 'utf8' })).toBe('new')
    await button('发布到主分支').click()
    await expect(dialog).toContainText('业务功能未经测试')
    await button('取消').click()
    expect(await head()).toBe(initial)
    await button('发布到主分支').click()
    await button('确认发布').click()
    await expect(dialog).toContainText('更新日报标题 · 已发布')
    const published = await head()
    expect(published).not.toBe(initial)
    await expect(dialog.getByTitle(published, { exact: true })).toContainText('正式版本')
    await expect(button('发布到主分支')).toHaveCount(0)
    expect(await readFile(join(root, 'title.txt'), 'utf8')).toBe('old')
    expect(errors).toEqual([])
  } finally {
    if (server) await server.close()
    else await api.close()
    expect(await layerCLI(join(data, 'layerfs'))('workspace', 'list')).toEqual({ items: [] })
  }
}

test('LayerFS · 冲突预览与人工选择，验收并核对集成记录', async ({ page }) => {
  test.skip(process.env.PINE_LAYERFS_LIVE !== '1', '需要真实 LayerFS 宿主挂载')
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
    true,
    resolve(process.env.PINE_LAYERFS_TEST_WEB || 'dist/web'),
  )
  try {
    const a = await f.run(),
      b = await f.run()
    const origin = await f.app.api.listen({ host: '127.0.0.1', port: 0 })
    await page.addInitScript((id) => sessionStorage.setItem('pine.office', id), f.w)
    await page.goto(origin + '/#entry=' + f.app.ticket)
    await expect(page.locator('header')).toContainText('本地已连接')
    const dialog = page.getByRole('dialog')
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    await page.getByRole('button', { name: '新建工单', exact: true }).click()
    await dialog.getByLabel('任务标题').fill('复核集成')
    await button('保存工单').click()
    await button('Codex 修改').click()
    await dialog.getByRole('listbox').selectOption([a.body.revisionId, b.body.revisionId])
    await button('核对集成输入').click()
    await expect(dialog).toContainText('1 处冲突')
    const confirm = dialog.getByRole('checkbox', { name: /确认以上集成方案/ })
    await expect(confirm).toBeDisabled()
    await dialog.getByLabel(/hello\.txt/).selectOption('2')
    await dialog.getByLabel('解决原因').fill('核对后选择输入二')
    await confirm.check()
    await dialog.getByRole('checkbox', { name: /允许一次 Codex 任务/ }).check()
    await button('确认修改副本').click()
    await expect(button('验收')).toBeEnabled({ timeout: 35000 })
    await button('验收').click()
    await button('确认验收').click()
    await button('版本中心').click()
    await dialog.getByText(/集成记录 · 1/).click()
    await expect(dialog).toContainText('核对后选择输入二')
    await expect(dialog).toContainText('复核集成 · 已封存')
    expect(f.app.queue.integration.history(f.w)[0].approval?.picks).toEqual([2])
    expect(f.behavior.launches).toBe(3)
    expect(f.behavior.publications).toBe(0)
  } finally {
    await cleanup()
  }
})

test('LayerFS · 版本中心核对丢失卸载回执的工作区', async ({ page }) => {
  test.skip(process.env.PINE_LAYERFS_LIVE !== '1', '需要真实 LayerFS 宿主挂载')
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
    true,
    resolve(process.env.PINE_LAYERFS_TEST_WEB || 'dist/web'),
  )
  try {
    f.behavior.dropUnmount = true
    const { body } = await f.run()
    const [retained] = f.releases.list(f.w).retained
    const origin = await f.app.api.listen({ host: '127.0.0.1', port: 0 })
    await page.addInitScript((id) => sessionStorage.setItem('pine.office', id), f.w)
    await page.goto(origin + '/#entry=' + f.app.ticket)
    await expect(page.locator('header')).toContainText('本地已连接')
    const dialog = page.getByRole('dialog')
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    await page.getByRole('button', { name: '项目中心', exact: true }).click()
    await button('版本中心').click()
    await expect(dialog).toContainText(retained.branch)
    await button('核对保留工作区').click()
    await expect(dialog).toContainText(body.candidate)
    await expect(button('确认关闭租约')).toBeDisabled()
    await dialog.getByLabel('工作区核对依据').fill('已确认执行结束、挂载清空与文件一致')
    await expect(button('确认关闭租约')).toBeDisabled()
    await dialog.getByRole('checkbox', { name: /我已确认执行器和写入进程/ }).check()
    await button('确认关闭租约').click()
    await expect(dialog).toContainText('工作区核对记录 · 1')
    await expect(button('核对保留工作区')).toHaveCount(0)
    await dialog.getByText('工作区核对记录 · 1').click()
    await expect(dialog).toContainText('已确认执行结束、挂载清空与文件一致')
    expect(f.behavior.publications).toBe(0)
    expect(f.behavior.saves).toBe(1)
  } finally {
    await cleanup()
  }
})
