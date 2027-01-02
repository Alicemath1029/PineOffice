import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { git } from '../../apps/server/checkout/git-cli.js'
import type { CodexOptions, CodexResult, CodexRun } from '../../apps/server/codex/index.js'
import { createApp } from '../../apps/server/http/app.js'

const file = 'title.ts'
const before = "export const title = 'Old title'\n"
const after = "export const title = 'Daily summary'\n"
const summary = '更新副本中的 title.ts'
const title = '更新日报标题'
const project = '日报应用'

async function repository(dir: string, content: string) {
  await mkdir(dir)
  await git(dir, ['init', '--quiet', '--template=', '--initial-branch=main'])
  await writeFile(join(dir, file), content)
  await git(dir, ['add', '--', file])
  await git(dir, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@pine.invalid',
    'commit',
    '--quiet',
    '-m',
    'baseline',
  ])
  return dir
}

// Only the model session is simulated. The server owns the checkout, approval, verification and report.
function model(data: string) {
  const starts: CodexOptions[] = []
  const decisions: boolean[] = []
  const id = randomUUID()
  function start(options: CodexOptions): CodexRun {
    starts.push(options)
    options.onIdentity(randomUUID(), randomUUID())
    const result = options
      .onApproval({
        id,
        kind: 'command',
        summary,
        requestId: '1',
        connectionEpoch: randomUUID(),
        expiresAt: Date.now() + 60_000,
      })
      .then(async (approved): Promise<CodexResult> => {
        decisions.push(approved)
        if (!approved || !options.write || !options.cwd.startsWith(join(data, 'copies') + sep))
          return { status: 'failed', text: '未授权测试副本' }
        const target = join(options.cwd, file)
        if ((await readFile(target, 'utf8')) !== before) return { status: 'failed', text: '副本基线不符' }
        await writeFile(target, after)
        return { status: 'completed', text: '已更新日报标题。' }
      })
    const close = () => options.onApprovalClosed?.(id)
    return {
      result,
      async interrupt() {
        close()
      },
      async steer() {},
      dispose: close,
    }
  }
  return { id, start, starts, decisions }
}

const button = (scope: Locator | Page, name: string) => scope.getByRole('button', { name, exact: true })
async function download(page: Page, label: string) {
  const [item] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('dialog').getByRole('link', { name: label }).click(),
  ])
  return item.path()
}

test('项目交付 · 只读与可写仓库隔离，跨办公室审批后重建并验收补丁', async ({ page }) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-operations-')))
  try {
    const data = join(dir, 'data')
    const read = await repository(join(dir, 'docs'), "export const title = 'Reference'\n")
    const write = await repository(join(dir, 'daily'), before)
    const adapter = model(data)
    const { api, ticket, offices } = await createApp({
      storage: 'git',
      data,
      web: resolve('dist/web'),
      codex: true,
      start: adapter.start,
      grants: [
        { path: read, write: false },
        { path: write, write: true },
      ],
    })
    try {
      const origin = await api.listen({ host: '127.0.0.1', port: 0 })
      const errors: string[] = []
      const decisions: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('request', (r) => {
        const path = new URL(r.url()).pathname
        if (r.method() === 'POST' && path.includes('/approvals/')) decisions.push(path)
      })
      await page.goto(origin + '/#entry=' + ticket)
      await expect(page.locator('header')).toContainText('本地已连接')
      const d = page.getByRole('dialog')
      const switcher = page.getByTitle('切换办公室')
      const sample = offices.lobby().workspaces[0]
      const original = offices.snapshot(sample.id)
      await switcher.click()
      await button(d, '新建办公室').click()
      await d.getByLabel('项目名称').fill(project)
      await button(d, '已有团队').click()
      await d.getByRole('checkbox', { name: /docs.*只读/ }).check()
      await d.getByRole('checkbox', { name: /daily.*可写副本/ }).check()
      await button(d, '创建并进入').click()
      await expect(switcher).toContainText(project)
      const workspace = offices.lobby().workspaces.find((w) => w.name === project)!
      await button(page, '新建工单').click()
      await d.getByLabel('任务标题').fill(title)
      await button(d, '保存草稿').click()

      const root = d.getByRole('combobox', { name: '项目仓库' })
      const consent = d.getByRole('checkbox', { name: /允许一次 Codex 任务/ })
      await root.selectOption({ label: 'docs · 只读' })
      await expect(button(d, 'Codex 只读')).toHaveAttribute('aria-pressed', 'true')
      await expect(button(d, 'Codex 修改')).toHaveCount(0)
      await consent.check()
      await expect(button(d, '确认只读派单')).toBeEnabled()
      await root.selectOption({ label: 'daily · 可写副本' })
      await expect(consent).not.toBeChecked()
      await button(d, 'Codex 修改').click()
      await expect(d.getByText(/仅自动验证补丁重建，功能需人工检查/)).toBeVisible()
      const send = button(d, '确认修改副本')
      await expect(send).toBeDisabled()
      expect(adapter.starts).toHaveLength(0)
      await consent.check()
      await send.click()
      await expect(d.getByText(summary, { exact: true })).toBeVisible()
      const pending = offices.snapshot(workspace.id).approvals
      expect(pending).toMatchObject([{ id: adapter.id, summary }])
      expect(adapter.starts).toHaveLength(1)
      expect(adapter.starts[0]).toMatchObject({
        write: true,
        cwd: join(data, 'copies', workspace.id, pending[0].runId),
      })
      expect(adapter.decisions).toEqual([])
      expect(await readFile(join(adapter.starts[0].cwd, file), 'utf8')).toBe(before)

      // Another office shows only a count. Return through the notification and open the correct task.
      await button(d, '关闭').click()
      await switcher.click()
      await d.getByRole('button').filter({ hasText: sample.name }).click()
      await expect(switcher).toContainText(sample.name)
      await button(page, '待处理').click()
      await expect(d.getByText(summary)).toHaveCount(0)
      await expect(button(d, '同意一次')).toHaveCount(0)
      await button(d, project + ' · 1 项审批').click()
      await expect(switcher).toContainText(project)
      await button(page, '待处理').click()
      await d.getByRole('button').filter({ hasText: title }).click()
      await expect(d.getByText(summary, { exact: true })).toBeVisible()
      await button(d, '同意一次').click()
      await expect(button(d, '验收')).toBeEnabled({ timeout: 25_000 })
      expect(decisions).toEqual([
        '/api/workspaces/' + workspace.id + '/approvals/' + adapter.id + '/decision',
      ])
      expect(adapter.decisions).toEqual([true])
      expect(offices.snapshot(workspace.id).approvals).toEqual([])
      await expect(button(d, '补丁重建')).toHaveAttribute('aria-pressed', 'true')
      await expect(d.getByText(/^通过 · .*功能需人工复核/)).toBeVisible()

      const patch = await download(page, '下载补丁')
      const report = await readFile(await download(page, '下载验证报告'), 'utf8')
      expect(report).toContain('补丁重建 · 通过')
      expect(report).toContain('功能需人工复核')
      expect(report).toContain(file)
      const rebuilt = join(dir, 'reconstructed')
      await mkdir(rebuilt)
      await writeFile(join(rebuilt, file), before)
      await git(rebuilt, ['apply', '--', patch])
      expect(await readFile(join(rebuilt, file), 'utf8')).toBe(after)
      await button(d, '验收').click()
      await button(d, '确认验收').click()
      await expect(d.getByText('已验收', { exact: true })).toBeVisible()
      expect(adapter.starts).toHaveLength(1)
      expect(offices.snapshot(sample.id)).toEqual(original)
      for (const repo of [read, write]) expect((await git(repo, ['status', '--porcelain'])).length).toBe(0)
      expect(await readFile(join(write, file), 'utf8')).toBe(before)
      expect(errors).toEqual([])
    } finally {
      await api.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
