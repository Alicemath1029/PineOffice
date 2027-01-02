import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, expect, type Page, type Locator } from '@playwright/test'
import type { CodexOptions, CodexResult, CodexRun } from '../../apps/server/codex/index.js'
import { sampleTitle } from '../../packages/shared/index.js'
import { httpsStudio } from './https.js'

const size = { width: 390, height: 844 }
const mobile = { isMobile: true, hasTouch: true, viewport: size, ignoreHTTPSErrors: true }
test.use(mobile)

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const progress = (page: Page) => page.getByRole('region', { name: '工单进度' })
const task = (page: Page, title: string) => progress(page).getByRole('button').filter({ hasText: title })
const filter = (page: Page, name: string) =>
  progress(page).getByRole('group').getByRole('button').filter({ hasText: name })

async function login(page: Page, origin: string, key: string) {
  await page.goto(origin + '/#entry=' + key).catch(() => {
    throw Error('无法打开测试入口')
  })
  await expect(progress(page)).toBeVisible()
  expect(page.url() === origin + '/').toBe(true)
  await expect(page.locator('.stage canvas')).toHaveCount(0)
}

async function fits(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const content = [
          ...document.querySelectorAll(
            'header, .tabs, .sheet-content, dialog[open], .sheet-title, .task-body, .progress',
          ),
        ]
        return [document.documentElement, ...content]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className || el.tagName)
      }),
    )
    .toEqual([])
}

async function invite(page: Page, role: 'viewer' | 'editor') {
  await button(page, '项目中心').tap()
  await button(dialog(page), '访问权限').tap()
  const d = dialog(page)
  await d.getByLabel('账号名称').fill(role === 'editor' ? '手机协作' : '手机访客')
  await d.getByRole('combobox', { name: '权限' }).selectOption(role)
  await button(d, '创建访问链接').tap()
  const entry = await d.getByLabel('访问链接', { exact: true }).inputValue()
  await button(d, '关闭').tap()
  return new URLSearchParams(new URL(entry).hash.slice(1)).get('entry')!
}

// The executor is a stand-in. The HTTPS proxy, sessions, queue, approvals,
// independent sample checks, screenshots and acceptance all run locally.
test('手机进度 · 远程审批、成员只读与未决任务跟踪', async ({ page, browser }) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-mobile-progress-'))
  const title = '核对商品页标题'
  let session!: CodexOptions
  let finish!: (outcome: CodexResult) => void
  const result = new Promise<CodexResult>((resolve) => {
    finish = resolve
  })
  function start(options: CodexOptions): CodexRun {
    session = options
    options.onIdentity(randomUUID(), randomUUID())
    return {
      result,
      async steer() {},
      async interrupt() {
        finish({ status: 'interrupted', text: '已停止' })
      },
      dispose() {},
    }
  }
  try {
    const app = await httpsStudio({ storage: 'git', data, web: resolve('dist/web'), codex: true, start })
    const members: Page[] = []
    try {
      const decisions: string[] = []
      const scenes: string[] = []
      page.on('request', (r) => {
        const path = new URL(r.url()).pathname
        if (path.startsWith('/assets/OfficeScene-')) scenes.push(path)
        if (r.method() === 'POST' && path.endsWith('/decision')) decisions.push(path)
      })
      await login(page, app.origin, app.ticket)
      await fits(page)
      expect(scenes).toHaveLength(0)
      await button(page, '团队').tap()
      await expect.poll(() => scenes.filter((path) => path.endsWith('.js')).length).toBe(1)
      await expect(button(page, '走近小屿')).toBeVisible()
      await button(page, '进度').tap()
      await expect(page.locator('.stage canvas')).toHaveCount(0)
      const d = dialog(page)
      await button(page, '新建工单').tap()
      await d.getByLabel('任务标题').fill(title)
      await button(d, '保存草稿').tap()
      await d.getByRole('checkbox', { name: /允许一次 Codex 任务/ }).check()
      await button(d, '确认只读派单').tap()
      await expect(d.getByLabel('追加要求')).toBeVisible()
      await button(d, '返回工作台').tap()
      await filter(page, '进行中').tap()
      const query = progress(page).getByRole('searchbox', { name: '搜索工单' })
      await query.fill(title)
      await button(page, '团队').tap()
      await expect(button(page, '走近小屿')).toBeVisible()
      await page.goBack()
      await expect(query).toHaveValue(title)
      await expect(filter(page, '进行中')).toHaveAttribute('aria-pressed', 'true')
      await button(page, '清除关键词').tap()
      await expect(task(page, title)).toContainText('执行中')
      await task(page, title).tap()
      await button(d, '工位屏幕').tap()
      await expect(d).toHaveAccessibleName('工位屏幕')
      await page.goBack()
      await expect(d.getByRole('heading', { name: title })).toBeVisible()
      await page.goBack()
      await expect(d).toHaveCount(0)
      await expect(filter(page, '进行中')).toHaveAttribute('aria-pressed', 'true')
      const approvalId = randomUUID()
      const summary = '核对本次副本中的页面结构'
      const approval = session.onApproval({
        id: approvalId,
        requestId: '1',
        kind: 'command',
        connectionEpoch: randomUUID(),
        summary,
        expiresAt: Date.now() + 60_000,
      })
      await expect(filter(page, '待审批')).toContainText('1')
      await expect(task(page, title)).toHaveAttribute('aria-current', 'true')
      await expect(task(page, title)).toContainText('等待审批')
      for (const role of ['viewer', 'editor'] as const) {
        const member = await browser.newPage(mobile)
        members.push(member)
        await login(member, app.origin, await invite(page, role))
        await expect(button(member, '新建工单')).toHaveCount(role === 'editor' ? 1 : 0)
        await filter(member, '待审批').tap()
        await task(member, title).tap()
        const card = dialog(member)
        await expect(card).toContainText('等待审批')
        await expect(card.getByRole('button', { name: /同意一次|拒绝|停止|确认只读派单/ })).toHaveCount(0)
        await expect(card.getByText(summary)).toHaveCount(0)
        const path = app.origin + '/api/workspaces/' + app.offices.lobby().workspaces[0].id + '/state'
        for (const suffix of ['', '?view=recent']) {
          const response = await member.request.get(path + suffix)
          expect((await response.json()).approvals).toEqual([])
        }
        await fits(member)
      }
      await filter(page, '待审批').tap()
      await task(page, title).tap()
      await expect(d).toContainText(summary)
      await page.context().setOffline(true)
      try {
        await expect(button(d, '同意一次')).toBeDisabled()
        await expect(button(d, '拒绝')).toBeDisabled()
        await expect(d).toContainText(summary)
      } finally {
        await page.context().setOffline(false)
      }
      await expect(button(d, '同意一次')).toBeEnabled()
      expect(decisions).toEqual([])
      await page.setViewportSize({ width: 844, height: 390 })
      await fits(page)
      await button(d, '同意一次').tap()
      expect(await approval).toBe(true)
      finish({ status: 'completed', text: '已核对商品页结构。' })
      await expect(d).toContainText('已答复')
      await expect(d).toContainText('已核对商品页结构。')
      await button(d, '返回工作台').tap()
      await expect(filter(page, '待审批')).toContainText('0')
      await expect(task(page, title)).toContainText('已答复')
      await fits(page)
      expect(decisions).toEqual([
        '/api/workspaces/' +
          app.offices.lobby().workspaces[0].id +
          '/approvals/' +
          approvalId +
          '/decision',
      ])
      for (const member of members) await expect(dialog(member)).toContainText('已答复')
    } finally {
      finish({ status: 'interrupted', text: '测试结束' })
      await Promise.all(members.map((member) => member.close()))
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})

test('手机进度 · 查看证据、退回、重验和返回 @no-webgl', async ({ page, browser }) => {
  const data = await mkdtemp(join(tmpdir(), 'pine-mobile-review-'))
  try {
    const app = await httpsStudio({ storage: 'git', data, web: resolve('dist/web') })
    try {
      await page.setViewportSize({ width: 320, height: 640 })
      await login(page, app.origin, app.ticket)
      await button(page, '团队').tap()
      await expect(page.getByText(/已切换到工位列表/)).toBeVisible()
      await button(page, '进度').tap()
      await fits(page)
      const d = dialog(page)
      await task(page, sampleTitle).tap()
      await d.getByRole('checkbox', { name: /不完整/ }).check()
      await button(d, '确认演练').tap()
      await expect(button(d, '退回修改')).toBeVisible({ timeout: 35_000 })
      await button(d, '返回工作台').tap()
      await filter(page, '待验收').tap()
      await task(page, sampleTitle).tap()
      await expect(button(d, '验收')).toBeDisabled()
      const version = d.getByRole('combobox', { name: '交付版本' })
      const failed = await version.inputValue()
      await button(d, '放大本次结果').tap()
      await button(d, '缩小截图').tap()
      await fits(page)
      await button(d, '退回修改').tap()
      const field = d.getByLabel('退回意见')
      const comment = '请保留完整的手机端标题。'
      await field.fill(comment)
      await page.context().setOffline(true)
      try {
        await expect(button(d, '确认退回')).toBeDisabled()
      } finally {
        await page.context().setOffline(false)
      }
      await expect(button(d, '确认退回')).toBeEnabled()
      await page.setViewportSize({ width: 320, height: 340 })
      await expect(field).toHaveValue(comment)
      await fits(page)
      await button(d, '确认退回').tap()
      await page.setViewportSize(size)
      await expect(d).toContainText(comment)
      await button(d, '确认演练').tap()
      await expect(button(d, '验收')).toBeEnabled({ timeout: 35_000 })
      expect(await version.inputValue()).not.toBe(failed)
      await button(d, '返回工作台').tap()
      await expect(filter(page, '待验收')).toHaveAttribute('aria-pressed', 'true')
      await button(page, '待处理').tap()
      await d.getByRole('button').filter({ hasText: sampleTitle }).tap()
      await button(d, '返回待处理').tap()
      await expect(d).toHaveAccessibleName('待处理')
      await button(d, '关闭').tap()
      for (const role of ['viewer', 'editor'] as const) {
        const member = await browser.newPage(mobile)
        try {
          await login(member, app.origin, await invite(page, role))
          await filter(member, '待验收').tap()
          await task(member, sampleTitle).tap()
          const card = dialog(member)
          await expect(card.getByRole('heading', { name: '交付证据' })).toBeVisible()
          await expect(card.getByRole('button', { name: /验收|退回修改|重新派发/ })).toHaveCount(0)
        } finally {
          await member.close()
        }
      }
      await task(page, sampleTitle).tap()
      await button(d, '验收').tap()
      await button(d, '确认验收').tap()
      await expect(d).toContainText('已验收')
      await expect(button(d, 'Git 交付')).toHaveCount(0)
      await button(d, '返回工作台').tap()
      await expect(filter(page, '待验收')).toContainText('0')
      await expect(task(page, sampleTitle)).toContainText('已验收')
      await fits(page)
    } finally {
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})
