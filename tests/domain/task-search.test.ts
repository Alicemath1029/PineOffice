import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { searchTasks } from '../../apps/server/domain/task-search.js'
import type { Store } from '../../apps/server/store/index.js'

const workspace = 'workspacemain'
const employee = 'employeemain'

type Seed = {
  id: string
  workspaceId: string
  title: string
  details: string
  employeeId: string
  status: string
  updatedAt: number
  deletedAt?: number | null
}

function task(overrides: Partial<Seed> = {}): Seed {
  return {
    id: 'defaulttask',
    workspaceId: workspace,
    title: 'needle',
    details: 'needle',
    employeeId: employee,
    status: 'draft',
    updatedAt: 1500,
    ...overrides,
  }
}

function createFixture(rows: Seed[]) {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE tasks (
      id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      title TEXT NOT NULL,
      details TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )
  `)
  const insert = db.prepare(
    'INSERT INTO tasks (id, workspace_id, title, details, employee_id, status, updated_at, deleted_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
  for (const row of rows) {
    insert.run(
      row.id,
      row.workspaceId,
      row.title,
      row.details,
      row.employeeId,
      row.status,
      row.updatedAt,
      row.deletedAt ?? null,
    )
  }

  const store = {
    office: (_workspace: string) => ({ id: workspace }),
    visibleTasks: ' AND tasks.deleted_at IS NULL',
    all<T>(sql: string, ...args: Array<string | number>) {
      const rows = db.prepare(sql).all(...args) as Array<Record<string, unknown>>
      return rows.map(({ employee_id, updated_at, ...row }) => ({
        ...row,
        employeeId: employee_id,
        updatedAt: updated_at,
      })) as unknown as T[]
    },
  }

  return {
    store: store as unknown as Store,
    close: () => db.close(),
  }
}

test('标题和说明匹配忽略英文大小写与首尾空格，并按字面搜索', () => {
  const fixture = createFixture([
    task({ id: 'titlehit', title: '  100% Exact  ', details: 'ordinary' }),
    task({ id: 'wildcardnear', title: '100X exact', details: 'ordinary' }),
    task({ id: 'detailshit', title: 'ordinary', details: '  Citrus *Detail  ' }),
    task({ id: 'deleted', title: '  100% Exact  ', deletedAt: 1 }),
    task({ id: 'otheroffice', workspaceId: 'workspaceother', title: '  100% Exact  ' }),
  ])

  try {
    const titleResult = searchTasks(fixture.store, workspace, {
      view: 'search',
      q: '  100% exact  ',
    })
    assert.deepEqual(titleResult.items, [
      {
        id: 'titlehit',
        title: '  100% Exact  ',
        details: 'ordinary',
        employeeId: employee,
        status: 'draft',
        updatedAt: 1500,
      },
    ])
    assert.equal(titleResult.before, null)

    const detailsResult = searchTasks(fixture.store, workspace, {
      view: 'search',
      q: '  citrus *detail  ',
    })
    assert.deepEqual(
      detailsResult.items.map((item) => item.id),
      ['detailshit'],
    )
  } finally {
    fixture.close()
  }
})

test('负责人、状态和更新时间范围取交集，并遵守起始包含结束排除边界', () => {
  const fixture = createFixture([
    task({ id: 'match', updatedAt: 1500 }),
    task({ id: 'frominclusive', updatedAt: 1000 }),
    task({ id: 'toexclusive', updatedAt: 2000 }),
    task({ id: 'wrongemployee', employeeId: 'employeeother' }),
    task({ id: 'wrongstatus', status: 'active' }),
    task({ id: 'wrongtext', title: 'other text', details: 'other details' }),
    task({ id: 'deleted', deletedAt: 1 }),
    task({ id: 'otherworkspace', workspaceId: 'workspaceother' }),
  ])

  try {
    const result = searchTasks(fixture.store, workspace, {
      view: 'search',
      q: 'needle',
      employeeId: employee,
      status: 'draft',
      from: '1000',
      to: '2000',
    })

    assert.deepEqual(
      result.items.map((item) => item.id),
      ['frominclusive', 'match'],
    )
    assert.deepEqual(
      result.items.map((item) => item.updatedAt),
      [1000, 1500],
    )
    assert.equal(result.before, null)
  } finally {
    fixture.close()
  }
})

test('按 rowid 倒序返回 20 条，并用 before 游标继续读取', () => {
  const rows = Array.from({ length: 21 }, (_, index) => {
    const suffix = String(index + 1).padStart(2, '0')
    return task({
      id: 'page' + suffix,
      title: 'Page entry ' + suffix,
      details: 'page',
      updatedAt: index + 1,
    })
  })
  const fixture = createFixture(rows)

  try {
    const first = searchTasks(fixture.store, workspace, {
      view: 'search',
      q: ' PAGE ',
    })
    const expectedFirst = Array.from(
      { length: 20 },
      (_, index) => 'page' + String(21 - index).padStart(2, '0'),
    )

    assert.equal(first.items.length, 20)
    assert.deepEqual(
      first.items.map((item) => item.id),
      expectedFirst,
    )
    assert.equal(first.items[19]?.id, 'page02')
    assert.notEqual(first.before, null)

    const cursor = first.before
    if (cursor === null) throw new Error('搜索结果缺少分页游标')
    const second = searchTasks(fixture.store, workspace, {
      view: 'search',
      q: 'page',
      before: String(cursor),
    })

    assert.deepEqual(
      second.items.map((item) => item.id),
      ['page01'],
    )
    assert.equal(second.before, null)
  } finally {
    fixture.close()
  }
})

test('严格校验搜索参数', () => {
  const fixture = createFixture([])
  const invalidQueries: unknown[] = [
    {},
    { view: 'board' },
    { view: 'search', extra: 'x' },
    { view: 'search', q: 'x'.repeat(201) },
    { view: 'search', employeeId: 'employee main' },
    { view: 'search', status: 'finished' },
    { view: 'search', from: 10 },
    { view: 'search', from: '10', to: '9' },
    { view: 'search', from: '10.5' },
    { view: 'search', before: '0' },
  ]

  try {
    for (const query of invalidQueries) {
      assert.throws(() => searchTasks(fixture.store, workspace, query))
    }
  } finally {
    fixture.close()
  }
})
