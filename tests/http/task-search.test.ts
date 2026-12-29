import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Task, Snapshot } from '../../packages/shared/index.js'
import { Client, denied, id, scope, sessionPath, setup } from './client.js'

// Owner-side acceptance uses only HTTP. No candidate search implementation,
// shared query parser or database seeding participates in the expected result.
type Item = Pick<Task, 'id' | 'title' | 'details' | 'employeeId' | 'status' | 'updatedAt'>
type Page = { items: Item[]; before: number | null }
const projectTask = ({ id, title, details, employeeId, status, updatedAt }: Task): Item => ({
  id,
  title,
  details,
  employeeId,
  status,
  updatedAt,
})
const url = (w: string, filters: Record<string, string>) =>
  scope(w) + '/board?' + new URLSearchParams({ view: 'search', ...filters })

async function studio(t: TestContext) {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const [first, second] = (await c.snapshot(w)).employees.map((e) => e.id)
  const create = async (title: string, details: string, employeeId = first, workspace = w) => {
    const result = await c.json<{ id: string }>(
      c.write(scope(workspace) + '/tasks', { commandId: id(), employeeId, title, details }),
      201,
    )
    return result.id
  }
  const current = async (taskId: string) => (await c.snapshot(w)).tasks.find((task) => task.id === taskId)!
  const confirm = (task: Task, action: 'cancel' | 'delete') =>
    c.json(
      c.write(scope(w) + '/board/' + task.id + '/' + action, {
        confirmed: true,
        commandId: id(),
        expectedVersion: task.version,
      }),
    )
  const search = (filters: Record<string, string>, client = c, workspace = w) =>
    client.json<Page>(client.get(url(workspace, filters)))
  return { c, w, first, second, create, current, confirm, search }
}

test('工单检索验收 · 标题和说明按字面匹配，关键词去空格、英文忽略大小写，软删后不可见', async (t) => {
  const { c, w, first, second, create, current, confirm, search } = await studio(t)
  const a = await create('PineMemo 样件', '完成率 25%_A', first)
  const b = await create('周报', '校对 pinememo 的文案', second)
  await create('普通材料', '完成率 25xxA')
  const removed = await create('PineMemo 已移除', '完成率 25%_A')
  await confirm(await current(removed), 'delete')
  const before = await c.snapshot(w)
  const firstItem = projectTask(await current(a))
  const secondItem = projectTask(await current(b))
  assert.deepEqual(await search({ q: '  PInEmEMo  ' }), { items: [secondItem, firstItem], before: null })
  assert.deepEqual(await search({ q: '25%_A' }), { items: [firstItem], before: null })
  assert.deepEqual(await search({ q: '文案' }), { items: [secondItem], before: null })
  assert.deepEqual(await search({ q: '已移除' }), { items: [], before: null })
  assert.equal((await c.snapshot(w)).cursor, before.cursor)
  assert.deepEqual(await c.json(c.get(scope(w) + '/board')), { entries: [], cursor: before.cursor })
})

test('工单检索验收 · 负责人和状态与关键词取交集，更新时间包含起点且排除终点', async (t) => {
  const { create, current, confirm, search, first, second } = await studio(t)
  const a = await create('验收批次一', '准备材料', first)
  const b = await create('验收批次二', '另一位同事', second)
  await create('验收批次三', '尚未结束', first)
  const other = await create('不相关事项', '已经结束', first)
  for (const item of [b, other, a]) await confirm(await current(item), 'cancel')
  const item = projectTask(await current(a))
  const filter = { q: '验收批次', employeeId: first, status: 'cancelled' }
  assert.deepEqual(await search(filter), { items: [item], before: null })
  const start = String(item.updatedAt),
    end = String(item.updatedAt + 1)
  assert.deepEqual(await search({ ...filter, from: start, to: end }), { items: [item], before: null })
  assert.deepEqual(await search({ ...filter, to: start }), { items: [], before: null })
  assert.deepEqual(await search({ ...filter, from: end }), { items: [], before: null })
})

test('工单检索验收 · 历史超过五十条按创建顺序倒序翻页，中途新建不重复不遗漏', async (t) => {
  const { c, w, create, confirm, search } = await studio(t)
  const ids: string[] = []
  for (let n = 0; n < 53; n++) ids.push(await create('季度归档 ' + n, '历史工单'))
  const rows = (await c.snapshot(w)).tasks
  // Reverse the edit order so ordering by updatedAt would be observably wrong.
  for (const taskId of [...ids].reverse())
    await confirm(
      rows.find((task) => task.id === taskId)!,
      'cancel',
    )
  const recent = await c.json<Snapshot>(c.get(scope(w) + '/state?view=recent'))
  assert.ok(!recent.tasks.some((task) => task.id === ids[0]))
  const expected = [...ids].reverse()
  const result: string[] = []
  let before: number | null = null
  for (const count of [20, 20, 13]) {
    const page: Page = await search({ q: '季度归档', ...(before ? { before: String(before) } : {}) })
    assert.equal(page.items.length, count)
    assert.deepEqual(
      page.items.map((task) => task.id),
      expected.slice(result.length, result.length + count),
    )
    result.push(...page.items.map((task) => task.id))
    if (count === 20)
      assert.ok(
        page.before &&
          Number.isSafeInteger(page.before) &&
          page.before > 0 &&
          (!before || page.before < before),
      )
    else assert.equal(page.before, null)
    before = page.before
    if (result.length === 20) await create('季度归档 新增', '翻页期间的工单')
  }
  assert.deepEqual(result, expected)
})

test('工单检索验收 · 访客限本办公室，匿名和已撤销账号不可读取结果', async (t) => {
  const { c, w, create, current, search } = await studio(t)
  const taskId = await create('共同标签', '本项目记录')
  const other = await c.create('外部办公室')
  const outside = (await c.snapshot(other)).employees[0].id
  const hidden = await create('共同标签', '其他项目记录', outside, other)
  const query = { q: '共同标签' }
  const route = url(w, query)
  const guest = new Client(c.app, c.origin)
  await denied(guest.get(route), 401)
  const account = await c.json<{ id: string; key: string }>(
    c.write(scope(w) + '/accounts', { commandId: id(), name: '只读同事', role: 'viewer', days: 1 }),
  )
  const session = await guest.write(sessionPath, { ticket: account.key })
  assert.equal(session.status, 200)
  guest.cookie = session.headers.get('set-cookie')!.split(';')[0]
  await session.text()
  const expected = { items: [projectTask(await current(taskId))], before: null }
  assert.deepEqual(await search(query), expected)
  assert.deepEqual(await search(query, guest), expected)
  assert.deepEqual(
    (await search(query, c, other)).items.map((task) => task.id),
    [hidden],
  )
  await denied(guest.get(url(other, query)), 403)
  await c.json(c.write(scope(w) + '/accounts/' + account.id + '/disable', { commandId: id() }))
  await denied(guest.get(route), 401)
})

test('工单检索验收 · 非法状态、成员标识、时间和分页参数均返回请求错误', async (t) => {
  const { c, w } = await studio(t)
  for (const filters of [
    { status: 'unrecognized' },
    { employeeId: 'not an id' },
    { before: '0' },
    { before: '-2' },
    { before: '2.5' },
    { before: '99999999999999999999999' },
    { from: 'tomorrow' },
    { to: '1.5' },
    { from: '200', to: '100' },
  ] as Record<string, string>[])
    await denied(c.get(url(w, { q: '单据', ...filters })), 400)
})
