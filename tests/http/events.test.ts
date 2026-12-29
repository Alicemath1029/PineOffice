import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { eventSchema } from '../../packages/shared/index.js'
import { type Client, id, scope, setup } from './client.js'

class Events {
  private text = ''
  private decoder = new TextDecoder()
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private constructor(response: Response) {
    this.reader = response.body!.getReader()
  }
  static async connect(c: Client, w: string, after: number, last?: number) {
    const headers: Record<string, string> = { accept: 'text/event-stream' }
    if (last !== undefined) headers['last-event-id'] = String(last)
    const response = await c.get(scope(w) + '/events?after=' + after, headers)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type')!, /^text\/event-stream/)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-accel-buffering'), 'no')
    return new Events(response)
  }
  async next() {
    for (;;) {
      while (!this.text.includes('\n\n')) {
        const { done, value } = await this.reader.read()
        assert.ok(!done, 'SSE 连接意外结束')
        this.text += this.decoder.decode(value, { stream: true })
      }
      const split = this.text.indexOf('\n\n')
      const packet = this.text.slice(0, split)
      this.text = this.text.slice(split + 2)
      if (packet.startsWith('retry:') || packet.startsWith(':')) continue
      if (packet.startsWith('event: reset')) return null
      const match = packet.match(/^id: (\d+)\nevent: change\ndata: (.+)$/)
      assert.ok(match, '未知 SSE 载荷')
      const event = eventSchema.parse(JSON.parse(match[2]))
      assert.equal(event.seq, Number(match[1]))
      return event
    }
  }
  async close() {
    await this.reader.cancel()
  }
}

test('SSE 隔离两个空间，重连优先 Last-Event-ID，游标越界或落后太久要求刷新', async (t) => {
  const { client: c } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const b = await c.create('记账')
  const start = await c.snapshot(w),
    other = await c.snapshot(b)
  const store = c.app.offices.store
  // The workspace reviewer remains subscribed for the full server lifetime.
  const background = new Set(store.listeners)
  const feed = await Events.connect(c, w, start.cursor)
  assert.equal(store.listeners.size, background.size + 1)
  const comment = (space: string, employeeId: string, title: string) =>
    c.json<{ id: string }>(c.write(scope(space) + '/tasks', { commandId: id(), title, employeeId }), 201)
  await comment(b, other.employees[0].id, '不应送到商城')
  assert.throws(
    () =>
      store.transaction(() => {
        store.event(w, 'test.rollback', '应回滚')
        throw new Error('测试回滚')
      }),
    /回滚/,
  )
  const first = await comment(w, start.employees[0].id, '手机标题')
  const received = await feed.next()
  assert.ok(received)
  assert.equal(received.workspaceId, w)
  assert.equal(received.taskId, first.id)
  assert.equal(received.seq, (await c.snapshot(w)).cursor)
  await feed.close()
  const missed = await comment(w, start.employees[0].id, '离线期间的提交')
  const recovery = await Events.connect(c, w, start.cursor, received.seq)
  const replayed = await recovery.next()
  assert.equal(replayed?.taskId, missed.id)
  assert.equal(replayed?.seq, (await c.snapshot(w)).cursor)
  await recovery.close()
  const future = await Events.connect(c, w, (await c.snapshot(w)).cursor + 100)
  assert.equal(await future.next(), null)
  await future.close()
  store.transaction(() => {
    for (let i = 0; i < 2001; i++) store.event(w, 'test.expired', String(i))
  })
  const expired = await Events.connect(c, w, replayed!.seq)
  assert.equal(await expired.next(), null)
  await expired.close()
  for (let i = 0; i < 20 && store.listeners.size > background.size; i++) await yieldLoop()
  assert.deepEqual(store.listeners, background)
})

test('真实回环连接接收并重放 1,000 条已提交事件，核对顺序、重复、延迟与截断', async (t) => {
  const { client: c } = await setup(t, [], true)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const initial = await c.snapshot(w)
  const store = c.app.offices.store
  const committed = new Map<number, number>()
  const listener = (event: { seq: number }) => {
    committed.set(event.seq, performance.now())
  }
  store.listeners.add(listener)
  const live = await Events.connect(c, w, initial.cursor)
  const n = 1000
  const observed: number[] = [],
    latencies: number[] = []
  const consume = async () => {
    for (let i = 0; i < n; i++) {
      const event = await live.next()
      assert.ok(event)
      assert.equal(event.workspaceId, w)
      assert.equal(event.message, '工位更新 ' + i + ' token=•••')
      observed.push(event.seq)
      latencies.push(performance.now() - committed.get(event.seq)!)
    }
  }
  const reading = consume()
  for (let offset = 0; offset < n; offset += 100) {
    store.transaction(() => {
      for (let i = offset; i < offset + 100; i++)
        store.event(w, 'test.sync', '工位更新 ' + i + ' token=example')
    })
    await yieldLoop()
  }
  await reading
  await live.close()
  store.listeners.delete(listener)
  assert.equal(committed.size, n)
  assert.deepEqual(observed, [...committed.keys()])
  const p95 = latencies.sort((a, b) => a - b)[Math.ceil(n * 0.95) - 1]
  t.diagnostic('SQLite 提交后广播至 HTTP 客户端完成事件校验 P95 为 ' + p95.toFixed(1) + ' ms')
  assert.ok(p95 < 300)
  const latest = await c.snapshot(w)
  assert.equal(latest.cursor, observed.at(-1))
  assert.equal(latest.events.length, 120)
  assert.deepEqual(
    latest.events.map((e) => e.seq),
    observed.slice(-120).reverse(),
  )
  const catchup = await Events.connect(c, w, initial.cursor)
  for (const seq of observed) assert.equal((await catchup.next())?.seq, seq)
  await catchup.close()
})
