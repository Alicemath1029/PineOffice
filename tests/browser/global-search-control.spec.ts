import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { StatePage } from '../../packages/shared/state.js'
import { httpsStudio } from './https.js'

test.use({ ignoreHTTPSErrors: true, timezoneId: 'Asia/Shanghai' })

const day = '2026-09-18'
const from = Date.parse(day + 'T00:00:00+08:00')
const to = Date.parse('2026-09-19T00:00:00+08:00')
const title = (n: number) => '结算工单 ' + String(n).padStart(3, '0')
const target = title(1)
const note = '核对首笔付款回执，关联 Promo%_ 活动'
const button = (area: Locator | Page, name: string) => area.getByRole('button', { name, exact: true })
const result = (d: Locator, text: string) => d.getByRole('button').filter({ hasText: text })
const board = (url: URL) => url.pathname.endsWith('/board') && url.searchParams.get('view') === 'search'

async function fits(d: Locator) {
  expect(await d.locator('.sheet-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
    true,
  )
}

// Both viewports use a real owner session and database. The oldest matches
// predate the initial 40 closed tasks and must be fetched by ID on open.
async function studio(page: Page, exercise: (d: Locator, employeeId: string) => Promise<void>) {
  const data = await mkdtemp(join(tmpdir(), 'pine-global-control-'))
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    const app = await httpsStudio({
      storage: 'git',
      data,
      web: resolve(process.env.PINE_PREVIEW_TEST_WEB || 'dist/web'),
    })
    try {
      const o = app.offices,
        s = o.store
      const w = o.lobby().workspaces[0].id
      const [owner, colleague] = o.team(w)
      const oldest = s.transaction(() => {
        const insert = (
          name: string,
          details: string,
          at: number,
          employeeId = owner.id,
          status = 'cancelled',
        ) => {
          const { id } = o.newTask(w, { employeeId, title: name, details })
          s.run('UPDATE tasks SET status=?,updated_at=? WHERE id=?', status, at, id)
          return id
        }
        const old = insert(target, note, from)
        for (let i = 2; i <= 21; i++)
          insert(title(i), '结算说明 · Promo%_ 活动', i === 21 ? to - 1 : from + i)
        insert('日期前界外', 'Promo%_', from - 1)
        insert('日期后界外', 'Promo%_', to)
        insert('另一位负责人', 'Promo%_', from, colleague.id)
        insert('未关闭草稿', 'Promo%_', from, owner.id, 'draft')
        insert('相似但并非字面匹配', 'PromoXY', from)
        for (let i = 0; i < 45; i++) insert('近期归档 ' + i, '常规核对', to + i)
        return old
      })
      await page.addInitScript((id) => sessionStorage.setItem('pine.office', id), w)
      const initial = page.waitForResponse((res) => res.url().includes('/state?view=recent'))
      await page.goto(app.origin + '/#entry=' + app.ticket).catch(() => {
        throw Error('无法打开测试入口')
      })
      const snapshot: StatePage = await (await initial).json()
      expect(snapshot.sync.before).toBeGreaterThan(0)
      expect(snapshot.tasks.some((t) => t.id === oldest)).toBe(false)
      await button(page, '全局搜索').click()
      const d = page.getByRole('dialog')
      await expect(d.getByLabel('关键词')).toBeVisible()
      await exercise(d, owner.id)
      // Embed synthetic-session evidence in Playwright's JSON report so a
      // verifier can review it offline without access to a live workspace.
      const image = await page.screenshot({ animations: 'disabled', scale: 'css' })
      await test.info().attach('global-search', { body: image, contentType: 'image/png' })
      const detail = page.waitForResponse((res) => {
        const url = new URL(res.url())
        return url.pathname.endsWith('/state') && url.searchParams.get('detail') === oldest
      })
      await result(d, target).click()
      const loaded: StatePage = await (await detail).json()
      expect(loaded.tasks.some((t) => t.id === oldest && t.details === note)).toBe(true)
      await expect(d.getByRole('heading', { name: target, exact: true })).toBeVisible()
      await expect(d).toContainText(note)
      await fits(d)
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
}

test('全局搜索控制 · 桌面组合筛选、整天边界与历史分页详情', async ({ page }) => {
  await studio(page, async (d, employeeId) => {
    await d.getByLabel('关键词').fill('  promo%_  ')
    await d.getByLabel('负责人').selectOption(employeeId)
    await d.getByLabel('状态').selectOption('cancelled')
    await d.getByLabel('开始日期').fill(day)
    await d.getByLabel('结束日期').fill(day)
    const response = page.waitForResponse((res) => {
      const u = new URL(res.url())
      return board(u) && u.searchParams.get('q')?.trim() === 'promo%_' && u.searchParams.has('to')
    })
    await button(d, '查询').click()
    const first = await response
    expect(first.status()).toBe(200)
    const fields = new URL(first.url()).searchParams
    expect(fields.get('employeeId')).toBe(employeeId)
    expect(fields.get('status')).toBe('cancelled')
    expect(fields.get('from')).toBe(String(from))
    expect(fields.get('to')).toBe(String(to))
    const before = (await first.json()).before
    expect(before).toBeGreaterThan(0)
    const matches = d.getByRole('button').filter({ hasText: /结算工单 \d{3}/ })
    await expect(matches).toHaveCount(20)
    await expect(matches.first()).toContainText(title(21))
    await expect(result(d, target)).toHaveCount(0)
    const more = page.waitForResponse((res) => {
      const u = new URL(res.url())
      return board(u) && u.searchParams.get('before') === String(before)
    })
    await button(d, '加载更多').click()
    expect((await more).status()).toBe(200)
    await expect(matches).toHaveCount(21)
    await expect(matches.last()).toContainText(target)
    await expect(d.getByRole('button', { name: '加载更多', disabled: false })).toHaveCount(0)
    await expect(d).not.toContainText(/日期前界外|日期后界外|另一位负责人|未关闭草稿|相似但并非字面匹配/)
  })
})

test('全局搜索控制 · 手机延迟、失败恢复、重置与历史详情 @no-webgl', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await studio(page, async (d, employeeId) => {
    const keyword = d.getByLabel('关键词')
    const search = button(d, '查询')
    await keyword.fill('没有这笔结算')
    await search.click()
    await expect(d).toContainText('没有匹配的工单')
    await d.getByLabel('负责人').selectOption(employeeId)
    await d.getByLabel('状态').selectOption('cancelled')
    await d.getByLabel('开始日期').fill(day)
    await d.getByLabel('结束日期').fill(day)
    await button(d, '重置').click()
    for (const name of ['关键词', '开始日期', '结束日期']) await expect(d.getByLabel(name)).toHaveValue('')
    for (const name of ['负责人', '状态'])
      await expect(d.getByLabel(name)).toHaveJSProperty('selectedIndex', 0)
    await fits(d)

    const match = (url: URL) => board(url) && url.searchParams.get('q') === '付款回执'
    let release!: () => void
    const delay = new Promise<void>((resolve) => {
      release = resolve
    })
    const failure = '搜索请求暂时失败，请重试'
    // Delay and fail just the first request. Retry must reach the real service.
    await page.route(
      match,
      async (route) => {
        await delay
        await route.fulfill({ status: 503, json: { message: failure } })
      },
      { times: 1 },
    )
    await keyword.fill('付款回执')
    const pending = page.waitForRequest((request) => match(new URL(request.url())))
    await search.click()
    try {
      await pending
      await expect
        .poll(
          async () =>
            /加载中|查询中|搜索中|正在|请稍候/.test(await d.innerText()) ||
            (await d.locator('[aria-busy="true"],button:disabled').count()) > 0,
        )
        .toBe(true)
    } finally {
      release()
    }
    await expect(d).toContainText(/失败|重试|暂时不可用/)
    await search.click()
    await expect(result(d, target)).toBeVisible()
    await expect(d).not.toContainText(failure)
    await fits(d)
    const screenshot = process.env.PINE_SEARCH_SCREENSHOT
    if (screenshot) await page.screenshot({ path: resolve(screenshot) })
  })
})
