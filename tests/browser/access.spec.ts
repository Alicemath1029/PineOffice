import type { Locator, Page } from '@playwright/test'
import type { Access } from '../../packages/shared/access.js'
import type { Lobby } from '../../packages/shared/index.js'
import { expect, test } from './fixtures.js'

const project = '邀请制项目'
const names = { viewer: '只读小宁', editor: '协作小悠' }
const draft = '整理交付清单'
const renamed = '整理周五交付清单'
const note = '发布前需要核对文档版本。'
const comment = '请在清单中附上验收记录。'
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const card = (page: Page, title: string) =>
  page.getByRole('complementary', { name: '工作台' }).getByRole('button').filter({ hasText: title })

async function close(page: Page) {
  await button(dialog(page), '关闭').click()
  await expect(dialog(page)).toHaveCount(0)
}

async function panel(page: Page, name: string) {
  await button(page, '项目中心').click()
  await button(dialog(page), name).click()
  await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible()
}

// Login fragments stay in memory. Never include them in assertions, logs or attachments.
async function issue(owner: Page, role: Access['role']) {
  const d = dialog(owner)
  await d.getByLabel('账号名称').fill(names[role])
  await d.getByRole('combobox', { name: '权限' }).selectOption(role)
  await button(d, '创建访问链接').click()
  const field = d.getByLabel('访问链接', { exact: true })
  await expect(field).toHaveAttribute('type', 'password')
  const link = await field.inputValue()
  await button(d, '隐藏').click()
  await expect(field).toHaveCount(0)
  await expect(d.getByText(names[role], { exact: true })).toBeVisible()
  return link
}

async function visit(page: Page, link: string, origin: string, status = 200) {
  const url = new URL(link)
  expect(url.origin === origin && url.hash.startsWith('#entry=')).toBe(true)
  const [login] = await Promise.all([
    page.waitForResponse((r) => r.url() === origin + '/api/session' && r.request().method() === 'POST'),
    page.goto(link).catch(() => {
      throw new Error('无法打开临时项目入口')
    }),
  ])
  expect(login.status()).toBe(status)
  await expect.poll(() => page.url() === origin + '/').toBe(true)
}

async function restricted(scope: Page | Locator, name: RegExp) {
  await expect(scope.getByRole('button', { name }).and(scope.locator(':enabled'))).toHaveCount(0)
}

async function checkAccess(
  page: Page,
  role: Access['role'],
  origin: string,
  workspaceId: string,
  otherId: string,
) {
  await expect(page.locator('header')).toContainText('本地已连接')
  await expect(page.locator('[data-workspace]')).toHaveAttribute('data-workspace', workspaceId)
  await expect(page.locator('header')).toContainText(project)
  const base = origin + '/api/workspaces'
  const lobby: Lobby = await (await page.request.get(base)).json()
  expect(lobby.account).toMatchObject({ role, workspaceId, name: names[role] })
  expect(lobby.workspaces.map((w) => w.id)).toEqual([workspaceId])
  expect(lobby.available).toEqual([])
  expect(lobby.providers).toEqual([])
  expect(lobby.codex).toBe(false)
  expect((await page.request.get(base + '/' + otherId + '/state')).status()).toBe(403)
  expect((await page.request.get(base + '/' + workspaceId + '/accounts')).status()).toBe(403)
  await expect(page.getByTitle('切换办公室')).toHaveCount(0)
  await button(page, '更多选项').click()
  await restricted(page, /办公室设置|管理仓库|新建办公室|添加员工/)
  await button(page, '项目中心').click()
  const d = dialog(page)
  await expect(button(d, '访问权限')).toBeVisible()
  await restricted(d, /定时任务|员工档案|用量与预算|数据管理|项目预览|Git 管理|仓库管理|项目隔离/)
  await button(d, '访问权限').click()
  await expect(d.getByRole('heading', { name: new RegExp(names[role]) })).toBeVisible()
  await expect(button(d, '退出登录')).toBeEnabled()
  await restricted(d, /创建访问链接|撤销访问/)
  await close(page)
  await panel(page, '会议室')
  await expect(d.getByText('当前没有会议记录。')).toBeVisible()
  await expect(d.getByLabel('议题')).toHaveCount(0)
  await close(page)
}

async function editDraft(editor: Page) {
  const d = dialog(editor)
  await button(editor, '新建工单').click()
  await d.getByLabel('任务标题').fill(draft)
  await button(d, '保存草稿').click()
  await expect(d.getByRole('heading', { name: draft })).toBeVisible()
  await restricted(d, /派发工单|确认演练|审批派发|确认只读派单|确认修改副本/)
  await close(editor)
  await panel(editor, '工单看板')
  await button(d, '管理工单 · ' + draft).click()
  await d.getByLabel('任务标题').fill(renamed)
  await d.getByRole('combobox', { name: '优先级', exact: true }).selectOption('2')
  await restricted(d, /取消工单|删除草稿/)
  await button(d, '保存修改').click()
  await expect(d.locator('.board-name')).toHaveText(renamed)
  await expect(d.locator('.board-card .board-flag')).toHaveText('高')
  await close(editor)
  await button(editor, '更多选项').click()
  await button(editor, '项目记忆').click()
  await button(d, '添加记忆').click()
  await d.getByLabel('已确认的项目决定').fill(note)
  await button(d, '确认保存').click()
  await expect(d.getByText(note)).toBeVisible()
  await restricted(d, /^编辑$|^删除$/)
  await close(editor)
  await panel(editor, '团队协作')
  await button(d, '讨论与委派').click()
  await d.getByLabel('讨论内容').fill(comment)
  await expect(d.getByRole('option', { name: /请成员分析问题|请负责人拆单|追加模型审查/ })).toHaveCount(0)
  await button(d, '发布讨论').click()
  await expect(d.locator('.coop-thread')).toContainText(comment)
  await close(editor)
}

async function readOnly(viewer: Page) {
  const d = dialog(viewer)
  await restricted(viewer, /新建工单|安排任务/)
  await viewer.keyboard.press('n')
  await expect(d).toHaveCount(0)
  await card(viewer, renamed).click()
  await expect(d.getByRole('heading', { name: renamed })).toBeVisible()
  await restricted(d, /派发工单|确认演练|审批派发|确认只读派单|确认修改副本/)
  await close(viewer)
  await panel(viewer, '工单看板')
  await expect(d.locator('.board-name')).toHaveText(renamed)
  await expect(d.locator('.board-card')).toHaveAttribute('draggable', 'false')
  await restricted(d, /新建工单|添加子任务|管理工单/)
  await close(viewer)
  await button(viewer, '更多选项').click()
  await button(viewer, '项目记忆').click()
  await expect(d.getByText(note)).toBeVisible()
  await restricted(d, /添加记忆|编辑|删除/)
  await close(viewer)
  await panel(viewer, '团队协作')
  await button(d, '讨论与委派').click()
  await expect(d.locator('.coop-thread')).toContainText(comment)
  await restricted(d, /发布讨论|确认委派|审批派发/)
  await close(viewer)
}

async function locked(page: Page, origin: string) {
  await expect(page.getByRole('heading', { name: '需要登录入口' })).toBeVisible()
  await expect(page.locator('[data-workspace]')).toHaveCount(0)
  expect((await page.request.get(origin + '/api/workspaces')).status()).toBe(401)
}

test('访问权限 · 协作者管理草稿、访客同步只读，退出和在线撤销隔离各自会话', async ({
  browser,
  page,
  studio,
}) => {
  await studio.open(page)
  const other = studio.office.lobby().workspaces[0]
  const before = studio.office.snapshot(other.id)
  const owner = dialog(page)
  await page.getByTitle('切换办公室').click()
  await button(owner, '新建办公室').click()
  await owner.getByLabel('项目名称').fill(project)
  await button(owner, '已有团队').click()
  await button(owner, '创建并进入').click()
  await expect(page.locator('header')).toContainText(project)
  const workspaceId = studio.office.lobby().workspaces.find((w) => w.name === project)!.id
  await panel(page, '访问权限')
  const viewLink = await issue(page, 'viewer')
  const editLink = await issue(page, 'editor')
  expect(viewLink !== editLink).toBe(true)
  await close(page)
  await panel(page, '访问权限')
  await expect(button(owner, '撤销访问')).toHaveCount(2)
  await expect(owner.getByLabel('访问链接', { exact: true })).toHaveCount(0)

  const guest = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' })
  const collaborator = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' })
  try {
    const viewer = await guest.newPage()
    const editor = await collaborator.newPage()
    const errors: string[] = []
    for (const member of [viewer, editor]) member.on('pageerror', (e) => errors.push(e.name))
    await visit(viewer, viewLink, studio.origin)
    await checkAccess(viewer, 'viewer', studio.origin, workspaceId, other.id)
    await visit(editor, editLink, studio.origin)
    await checkAccess(editor, 'editor', studio.origin, workspaceId, other.id)
    await editDraft(editor)
    await readOnly(viewer)
    await expect(owner.getByText(/协作小悠 · tasks · 完成/)).toBeVisible()

    // Pasting a second identity into the current tab must never overwrite the browser's session.
    await visit(viewer, editLink, studio.origin, 409)
    await expect(viewer.getByRole('alert')).toContainText('此浏览器已登录其他账号')
    await expect(viewer.locator('[data-workspace]')).toHaveCount(0)
    await button(viewer, '重新连接').click()
    await expect(card(viewer, renamed)).toBeVisible()
    await restricted(viewer, /新建工单/)
    await panel(viewer, '访问权限')
    await expect(dialog(viewer).getByRole('heading', { name: /只读小宁/ })).toBeVisible()
    await button(dialog(viewer), '退出登录').click()
    await locked(viewer, studio.origin)
    await expect(card(editor, renamed)).toBeVisible()

    // A valid project link still works after logout, even as a fragment-only navigation.
    await visit(viewer, viewLink, studio.origin)
    await expect(card(viewer, renamed)).toBeVisible()
    await viewer.reload()
    await expect(card(viewer, renamed)).toBeVisible()
    await restricted(viewer, /新建工单/)
    const account = owner.locator('.row').filter({ hasText: names.editor })
    await button(account, '撤销访问').click()
    await expect(account).toHaveCount(0)
    await locked(editor, studio.origin)
    const retry = await collaborator.newPage()
    await visit(retry, editLink, studio.origin, 401)
    await locked(retry, studio.origin)
    await expect(retry.getByRole('alert')).toContainText('项目访问链接已无效、过期或撤销')
    await expect(card(viewer, renamed)).toBeVisible()
    await expect(button(owner, '撤销访问')).toHaveCount(1)
    await close(page)
    await expect(card(page, renamed)).toBeVisible()
    expect(studio.office.snapshot(other.id)).toEqual(before)
    expect(errors).toEqual([])
  } finally {
    await Promise.all([guest.close(), collaborator.close()])
  }
})
