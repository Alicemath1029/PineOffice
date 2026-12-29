import { uid } from '../../apps/server/store/index.js'
import { test, expect } from './fixtures.js'

test('分页打开历史工单，按需加载完整答复，新增工单不清空历史', async ({ page, studio }) => {
  const o = studio.office
  const w = o.lobby().workspaces[0].id
  const s = o.store
  const root = o.snapshot(w).roots[0].id
  const employeeId = o.team(w)[0].id
  const base = (await o.inspect(w, root, false)).info.base
  const result = '山林'.repeat(500) + '最终结论'
  s.transaction(() => {
    for (let i = 0; i < 45; i++) {
      const { id } = o.newTask(w, { title: '已读记录-' + (100 + i), employeeId })
      s.run(
        "INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,mode,attempt,read_root_id,base,status,result,ended_at) VALUES(?,?,?,?,'review','read',1,?,?,'completed',?,?)",
        uid(),
        w,
        id,
        employeeId,
        root,
        base,
        result,
        Date.now(),
      )
      s.run("UPDATE tasks SET status='answered' WHERE id=?", id)
    }
  })
  const first = page.waitForResponse((r) => r.url().includes('/state?view=recent'))
  await studio.open(page)
  expect(await (await first).text()).not.toContain('最终结论')
  const desk = page.getByRole('complementary', { name: '工作台' })
  await desk.getByRole('button', { name: /^工单/ }).click()
  await desk.getByRole('button', { name: '全部', exact: true }).click()
  const old = desk.getByText('已读记录-100', { exact: true })
  await expect(old).toHaveCount(0)
  await desk.getByRole('button', { name: '加载更早的工单' }).click()
  await expect(old).toBeVisible()
  const change = page.waitForResponse(
    (r) => r.url().includes('/state?view=recent') && r.url().includes('after='),
  )
  s.transaction(() => o.newTask(w, { title: '追加历史测试', employeeId }))
  await expect(desk.getByText('追加历史测试')).toBeVisible()
  expect((await (await change).json()).tasks.length).toBeLessThan(3)
  await old.click()
  await expect(page.getByRole('dialog').getByText('最终结论').first()).toHaveText(result)
})

test('跨越事件窗口重建看板时保留未保存的编辑', async ({ page, studio }) => {
  const o = studio.office,
    s = o.store
  const w = o.lobby().workspaces[0].id
  const employeeId = o.team(w)[0].id
  s.transaction(() => {
    for (let i = 0; i < 43; i++) {
      const { id } = o.newTask(w, { title: '已取消工作-' + i, employeeId })
      s.run("UPDATE tasks SET status='cancelled' WHERE id=?", id)
    }
  })
  await studio.open(page)
  await page.getByRole('button', { name: '项目中心', exact: true }).click()
  await page.getByRole('button', { name: '工单看板', exact: true }).click()
  await page.getByRole('button', { name: /^管理工单 · 修复商品页/ }).click()
  const title = page.getByLabel('任务标题')
  await title.fill('待保存的工作说明')
  const gap = page.waitForResponse(
    (r) => r.url().includes('/state?view=recent') && r.url().includes('before='),
  )
  s.transaction(() => {
    for (let i = 0; i < 125; i++) s.event(w, 'note.added', '新事件')
  })
  await gap
  await expect(page.getByRole('button', { name: '保存修改' })).toBeEnabled()
  await expect(title).toHaveValue('待保存的工作说明')
})
