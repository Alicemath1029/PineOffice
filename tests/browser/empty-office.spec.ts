import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures.js'

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })

async function createRoom(page: Page, name: string) {
  await button(page, '办公楼总览').click()
  await button(page, '新建项目').click()
  const dialog = page.getByRole('dialog')
  await expect(button(dialog, '按需组队')).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByLabel('项目名称').fill(name)
  await button(dialog, '创建并进入').click()
  await expect(page.getByTitle('切换办公室')).toContainText(name)
  await expect(page.locator('[data-seat-id]:visible')).toHaveCount(0)
  await button(page.getByRole('region', { name: '办公室场景' }), '第一件事，想做什么？').click()
  return dialog
}

async function fits(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('dialog[open], .sheet-content')].every(
          (e) => e.scrollWidth <= e.clientWidth + 1,
        ),
      ),
    )
    .toBe(true)
}

test('空办公室 · 持久化首个需求、预览取消、确认草稿与增员', async ({ page, studio }) => {
  await studio.open(page)
  const d = await createRoom(page, '电商管理系统')
  const w = studio.office.lobby().workspaces[1].id
  const state = () => studio.office.snapshot(w)
  expect(state()).toMatchObject({ employees: [], tasks: [], runs: [], space: { dynamic: true, slots: [] } })
  const request = '在订单页展示退款进度，手机上也要看得清'
  await d.getByLabel('项目需求').fill(request)
  await button(d, '保存需求').click()
  await expect(d).toContainText('需求已保存')
  await page.reload()
  await button(page.getByRole('region', { name: '办公室场景' }), '继续编辑需求').click()
  await expect(d.getByLabel('项目需求')).toHaveValue(request)
  await button(d, '预览分工').click()
  await expect(d).toContainText('待第 2 步完成再安排')
  await expect(d).toContainText('执行器不可用')
  await expect(d.getByLabel('确认组队后')).toHaveValue('mixed')
  await button(d, '返回编辑需求').click()
  expect(state()).toMatchObject({ initialRequest: request, employees: [], tasks: [], runs: [] })
  await button(d, '预览分工').click()
  await d.getByLabel('确认组队后').selectOption('draft')
  await button(d, '确认组队').click()
  await expect(d).toHaveAccessibleName('派发工单')
  await expect(button(d, '确认只读派单')).toBeDisabled()
  const first = state()
  expect(first.employees).toHaveLength(1)
  expect(first.tasks).toMatchObject([
    { status: 'draft', employeeId: first.employees[0].id, details: request },
  ])
  expect(first.initialRequest).toBeUndefined()
  expect(first.runs).toHaveLength(0)
  await button(d, '关闭').click()
  await button(page, '新建工单').click()
  await button(d, '按需组队').click()
  await d.getByLabel('项目需求').fill('给退款进度增加按钮')
  await button(d, '预览分工').click()
  await expect(d.getByLabel('姓名')).toHaveCount(0)
  await expect(d.getByLabel('可复用成员')).toHaveValue(first.employees[0].id)
  for (const [name, role] of [
    ['阿辰', '后端工程师'],
    ['小屿', '前端工程师'],
  ]) {
    await button(d, '添加成员').click()
    await d.getByLabel('姓名').last().fill(name)
    await d.getByLabel('岗位').last().fill(role)
  }
  await button(d, '确认组队').click()
  await expect(d).toHaveAccessibleName('智能规划')
  expect(state().employees.map((p) => p.name)).toEqual(['陶陶', '阿辰', '小屿'])
  expect(state().tasks).toHaveLength(1)
  expect(state().runs).toHaveLength(0)
})

test('空办公室 · 手机无 WebGL 时可管理项目、预览文字需求与组队 @no-webgl', async ({ page, studio }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await studio.open(page)
  const d = await createRoom(page, '旅行手记')
  await fits(page)
  await button(d, '关闭').click()
  for (const [panel, text] of [
    ['员工档案', '项目还没有成员'],
    ['员工经验', '还没有可用经验'],
    ['用量与预算', '还没有模型请求'],
    ['定时任务', '先邀请一位成员'],
    ['会议室', '先邀请项目成员'],
  ]) {
    await button(page, '项目中心').click()
    await button(d, panel).click()
    await expect(d).toContainText(text)
    await button(d, '关闭').click()
  }
  await button(page.getByRole('region', { name: '办公室场景' }), '第一件事，想做什么？').click()
  const request = '写一篇周末游记，在松林湖畔散步'
  await d.getByLabel('项目需求').fill(request)
  await button(d, '预览分工').click()
  await expect(d.getByLabel('岗位')).toHaveValue('内容编辑')
  await expect(d.getByLabel('确认组队后')).toHaveValue('text')
  await fits(page)
  await button(d, '确认组队').click()
  await expect(d.getByLabel('你想完成什么')).toHaveValue(request)
  await button(d, '本地预览').click()
  await expect(d).toContainText('执行器')
  await fits(page)
  const w = studio.office.lobby().workspaces[1].id
  expect(studio.office.snapshot(w)).toMatchObject({ initialRequest: request, tasks: [], runs: [] })
})

test('按需组队 · 另一窗口更新需求后，旧预览不能确认', async ({ page, studio }) => {
  await studio.open(page)
  const d = await createRoom(page, '分工核对')
  const w = studio.office.lobby().workspaces[1].id
  const request = '订单页增加筛选'
  const next = '整理周末游记'
  await d.getByLabel('项目需求').fill(request)
  await button(d, '预览分工').click()
  await expect(button(d, '确认组队')).toBeEnabled()
  const peer = await page.context().newPage()
  try {
    await peer.goto(studio.origin)
    await peer.getByTitle('切换办公室').click()
    const other = peer.getByRole('dialog')
    await other.getByRole('button', { name: /分工核对/ }).click()
    await button(peer.getByRole('region', { name: '办公室场景' }), '继续编辑需求').click()
    await other.getByLabel('项目需求').fill(next)
    await button(other, '保存需求').click()
    await expect(other).toContainText('需求已保存')
    await expect(button(d, '确认组队')).toBeDisabled()
    await button(d, '返回编辑需求').click()
    await expect(d.getByLabel('项目需求')).toHaveValue(request)
    await expect(button(d, '保存需求')).toBeDisabled()
    await button(d, '载入最新需求').click()
    await expect(d.getByLabel('项目需求')).toHaveValue(next)
    expect(studio.office.snapshot(w)).toMatchObject({
      initialRequest: next,
      employees: [],
      tasks: [],
      runs: [],
    })
  } finally {
    await peer.close()
  }
})

test('已有团队 · 七位成员可选任意六人参会', async ({ page, studio }) => {
  const { office } = studio
  const w = office.lobby().workspaces[0].id
  office.store.transaction(() => {
    for (const name of ['小程', '小谷', '小欣', '小鹿'])
      office.hire(w, name, '通用成员', office.store.office(w).version)
  })
  await studio.open(page)
  const d = page.getByRole('dialog')
  await button(page, '项目中心').click()
  await button(d, '会议室').click()
  const members = d.getByRole('checkbox')
  await expect(members).toHaveCount(7)
  await expect(members.last()).toBeDisabled()
  await members.first().uncheck()
  await members.last().check()
  await d.getByLabel('议题').fill('核对测试结果')
  await button(d, '开始会议').click()
  await expect(button(d, '记录发言')).toBeVisible()
  expect(office.snapshot(w).meeting?.sort()).toEqual(
    office
      .team(w)
      .slice(1)
      .map((p) => p.id)
      .sort(),
  )
})
