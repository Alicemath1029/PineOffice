import type { Locator, Page } from '@playwright/test'
import { sampleTitle, type OfficeEvent } from '../../packages/shared/index.js'
import { expect, test } from './fixtures.js'

const button = (scope: Locator | Page, name: string) => scope.getByRole('button', { name, exact: true })

async function openSample(page: Page) {
  const bench = page.getByRole('complementary', { name: '工作台' })
  await bench.getByRole('button').filter({ hasText: sampleTitle }).click()
  const dialog = page.getByRole('dialog')
  return {
    dialog,
    version: dialog.getByRole('combobox', { name: '交付版本' }),
    run: button(dialog, '确认演练'),
    accept: button(dialog, '验收'),
    confirm: button(dialog, '确认验收'),
  }
}

test('跨窗口交付 · 退回重做后，上一版的验收确认失效', async ({ page, studio }) => {
  await studio.open(page)
  const a = await openSample(page)
  await a.run.click()
  await expect(a.accept).toBeEnabled({ timeout: 35_000 })
  const first = await a.version.inputValue()
  await a.accept.click()
  await expect(a.confirm).toBeVisible()

  const peer = await page.context().newPage()
  try {
    await peer.goto(studio.origin)
    const b = await openSample(peer)
    await expect(b.version).toHaveValue(first)
    await button(b.dialog, '退回修改').click()
    await b.dialog.getByLabel('退回意见').fill('请重新检查手机端并交付新版。')
    await button(b.dialog, '确认退回').click()
    await expect(b.run).toBeEnabled()
    await expect(button(a.dialog, '重新派发')).toBeEnabled()
    await expect(a.confirm).toHaveCount(0)

    await b.run.click()
    await expect(b.accept).toBeEnabled({ timeout: 35_000 })
    const second = await b.version.inputValue()
    expect(second).not.toBe(first)
    await expect(a.version).toHaveValue(second)
    await expect(a.accept).toBeEnabled()
    await expect(a.confirm).toHaveCount(0)

    await a.accept.click()
    await a.confirm.click()
    for (const { dialog } of [a, b]) {
      await expect(dialog.getByText('已验收', { exact: true })).toBeVisible()
    }
  } finally {
    await peer.close()
  }
})

declare global {
  interface Window {
    renderedBatch?: { cursor: number; time: number; labels: string[]; topVisible: boolean }
  }
}

test('实时动态 · 1,000 条 SSE 事件无遗漏，提交到列表渲染 P95 小于 300 ms', async ({ page, studio }) => {
  const batchSize = 25
  const total = 1_000
  const store = studio.office.store
  const workspace = studio.office.lobby().workspaces[0].id
  const committed: number[] = []
  const streamed: number[] = []
  const measurements: { cursor: number; ms: number }[] = []
  let commitTime = 0
  // Store publishes synchronously, immediately after COMMIT. Register before the SSE connection.
  const onCommit = (event: OfficeEvent) => {
    if (event.workspaceId !== workspace || event.type !== 'perf.marker') return
    if (committed.length % batchSize === 0) commitTime = Date.now()
    committed.push(event.seq)
  }
  store.listeners.add(onCommit)
  // Observe the UI's actual EventSource, without replacing its handlers or opening another stream.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  cdp.on('Network.eventSourceMessageReceived', ({ eventName, eventId, data }) => {
    if (eventName !== 'change') return
    const event: OfficeEvent = JSON.parse(data)
    if (event.type === 'perf.marker') streamed.push(Number(eventId))
  })
  try {
    await studio.open(page)
    await button(page, '团队').click()
    await button(page, '动态').click()
    await expect(page.getByRole('heading', { name: '办公室动态' })).toBeVisible()
    await page.evaluate((size) => {
      const app = document.querySelector<HTMLElement>('[data-cursor]')!
      // The feed scrolls. Verify that all new labels have layout and the newest is on screen.
      const observer = new MutationObserver(() =>
        requestAnimationFrame(() => {
          const nodes = Array.from(
            app.querySelectorAll<HTMLElement>('.timeline .activity div > span'),
          ).slice(0, size)
          const labels = nodes
            .filter((node) => node.checkVisibility({ visibilityProperty: true }) && node.offsetWidth > 0)
            .map((node) => node.innerText)
          const rect = nodes[0].getBoundingClientRect()
          const topVisible =
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === nodes[0]
          window.renderedBatch = {
            cursor: Number(app.dataset.cursor),
            time: Date.now(),
            labels,
            topVisible,
          }
        }),
      )
      observer.observe(app, { attributeFilter: ['data-cursor'] })
    }, batchSize)

    for (let start = 0; start < total; start += batchSize) {
      const labels = Array.from({ length: batchSize }, (_, i) => '动态延迟标记 ' + (start + i + 1))
      store.transaction(() => {
        for (const label of labels) store.event(workspace, 'perf.marker', label)
      })
      expect(committed.length).toBe(start + batchSize)
      const cursor = committed.at(-1)!
      // Pace inserts by each rendered snapshot, preserving all 25 labels inside the feed window.
      await page.waitForFunction((seq) => window.renderedBatch?.cursor === seq, cursor, { timeout: 5000 })
      const rendered = await page.evaluate(() => window.renderedBatch!)
      expect(rendered.labels).toEqual(labels.reverse())
      expect(rendered.topVisible).toBe(true)
      measurements.push({ cursor, ms: rendered.time - commitTime })
    }
    await expect.poll(() => streamed.length).toBe(total)
    expect(streamed).toEqual(committed)
    const sorted = measurements.map((m) => m.ms).sort((a, b) => a - b)
    // Equal-sized transactions share one commit and one visible frame for every event in the batch.
    const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1]
    const metrics = {
      events: streamed.length,
      batchSize,
      batches: measurements.length,
      p50: percentile(0.5),
      p95: percentile(0.95),
      max: percentile(1),
    }
    console.log('SSE commit → rendered (ms)', JSON.stringify(metrics))
    await test.info().attach('sse-latency.json', {
      body: JSON.stringify({ metrics, measurements }),
      contentType: 'application/json',
    })
    expect(sorted[0]).toBeGreaterThanOrEqual(0)
    expect(metrics.p95).toBeLessThan(300)
  } finally {
    store.listeners.delete(onCommit)
    await cdp.detach()
  }
})
