// Run independently with node tests/scene/browser.mjs after Playwright's Chromium is installed.
import assert from 'node:assert/strict'
import { fixture } from './audit.mjs'

const { browser, page, failures, requests } = await fixture({ width: 1026, height: 820, metrics: true })
const settle = () =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
const center = () => page.locator('[data-seat-id="seat1"]').evaluate((el) => [el.style.left, el.style.top])
try {
  // Fixed pixels in the level, shifted work view are independent of the picker.
  // Cover both defects, a display and the people on both angled desks.
  const aimed = page.locator('[data-pointing]')
  for (const [x, y, kind] of [
    [582, 320, 'bug'],
    [479, 368, 'screen'],
    [529, 385, 'person'],
  ]) {
    await page.mouse.move(x, y)
    await settle()
    assert.equal(await aimed.getAttribute('data-seat-id'), 'seat1')
    assert.equal(await aimed.getAttribute('data-pointing'), kind)
  }
  await page.mouse.move(4, 690)
  await settle()
  assert.equal(await aimed.count(), 0)
  for (const [x, y] of [
    [582, 320],
    [461, 320],
    [479, 368],
    [529, 385],
    [147, 429],
    [742, 399],
    [849, 410],
  ])
    await page.mouse.click(x, y)
  assert.deepEqual(await page.evaluate(() => window.picks), [
    ['seat1', 'bug', 'mobile'],
    ['seat1', 'bug', 'desktop'],
    ['seat1', 'screen', undefined],
    ['seat1', 'person', undefined],
    ['seat0', 'person', undefined],
    ['seat2', 'screen', undefined],
    ['seat2', 'person', undefined],
  ])
  await page.evaluate(() => window.render({ view: 'walk' }))
  await settle()
  await page.keyboard.press('e')
  assert.equal(await page.evaluate(() => window.picks.length), 8)
  const before = await center()
  await page.locator('input').focus()
  await page.keyboard.type('wasde')
  await page.keyboard.down('w')
  await page.waitForTimeout(160)
  await page.keyboard.up('w')
  assert.deepEqual(await center(), before)
  assert.equal(await page.evaluate(() => window.picks.length), 8)
  await page.locator('canvas').focus()
  await page.keyboard.down('w')
  await page.waitForTimeout(256)
  await page.keyboard.up('w')
  await settle()
  const moved = await center()
  assert.notDeepEqual(moved, before)
  await page.evaluate(() => window.render({ view: 'desk', selectedId: 'seat1' }))
  await settle()
  assert.equal(await page.locator('button:visible').count(), 0)
  await page.evaluate(() => window.render({ view: 'walk' }))
  await settle()
  assert.deepEqual(await center(), moved)
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => window.sceneState.view), 'overview')
  await page.mouse.move(147, 429)
  await settle()
  assert.equal(await page.locator('canvas').evaluate((c) => c.style.cursor), 'pointer')
  const first = await center()
  await page.mouse.wheel(0, -420)
  await page.waitForFunction(
    (previous) => document.querySelector('[data-seat-id="seat1"]').style.top !== previous,
    first[1],
  )
  await page.mouse.wheel(0, 590)
  await page.waitForFunction(
    (previous) => document.querySelector('[data-seat-id="seat1"]').style.top === previous,
    first[1],
  )
  await page.mouse.move(0, 0)
  // Reproduce a trackpad burst synchronously, before the first animated
  // zoom frame. The outgoing scroll must not carry into the overview.
  const wheelViews = await page.evaluate(() => {
    const canvas = document.querySelector('canvas')
    const wheel = (deltaY, extra = {}) => {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, cancelable: true, ...extra }))
      return window.sceneState.view
    }
    window.render({ view: 'desk', selectedId: 'seat1', paused: true })
    const paused = wheel(80)
    window.render({ paused: false })
    return [
      paused,
      wheel(30, { ctrlKey: true }),
      wheel(1, { deltaX: 50 }),
      wheel(-90),
      wheel(200),
      wheel(80),
      wheel(40),
    ]
  })
  assert.deepEqual(wheelViews, ['desk', 'desk', 'desk', 'desk', 'desk', 'overview', 'overview'])
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-seat-id') === 'seat1')
  assert.deepEqual(await center(), first)
  await page.evaluate(() => {
    window.render({ reducedMotion: true })
    window.frames3D.length = 0
  })
  await settle()
  const prior = await page.evaluate(() => window.frames3D.length)
  await page.waitForTimeout(420)
  assert.equal(
    await page.evaluate(() => window.frames3D.length),
    prior,
    'Reduced-motion mode should be idle between changes',
  )
  await page.evaluate(() => {
    for (let i = 0; i < 100; i++) {
      window.render({ reaction: { id: 'seat1', kind: ['coffee', 'hammer', 'net'][i % 3], nonce: i } })
    }
  })
  await settle()
  assert.deepEqual(requests, [], 'Local effects must not use the network')
  assert.equal(await page.evaluate(() => window.picks.length), 8, 'Effects cannot pick or submit work')
  for (const n of [4, 5, 6, 3]) {
    await page.evaluate((seats) => window.render({ seats }), n)
    await settle()
    assert.equal(await page.locator('button:visible').count(), n)
  }
  await page.evaluate(() => window.unmount())
  await page.keyboard.press('e')
  assert.deepEqual(failures, [])
} finally {
  await browser.close()
}

for (const webgl of [true, false]) {
  const sample = await fixture({ width: 360, height: 360, webgl, touch: true, basic: true })
  try {
    const p = sample.page
    if (webgl) {
      assert.equal(await p.locator('button:visible').count(), 3)
      await p.evaluate(() => window.render({ view: 'walk' }))
      const control = p.locator('.pine-joystick')
      await control.waitFor({ state: 'visible' })
      await p.locator('[data-seat-id="seat1"]').waitFor({ state: 'visible' })
      const box = await control.boundingBox()
      assert.ok(box)
      const top = await p.locator('[data-seat-id="seat1"]').evaluate((el) => el.style.top)
      await p.mouse.move(box.x + box.width / 2, box.y + 7)
      await p.mouse.down()
      await p.waitForFunction(
        (value) => document.querySelector('[data-seat-id="seat1"]').style.top !== value,
        top,
      )
      await p.mouse.up()
      await p.evaluate(() =>
        document
          .querySelector('canvas')
          .getContext('webgl2')
          .getExtension('WEBGL_lose_context')
          .loseContext(),
      )
      await p.waitForFunction(() => window.fallback)
    }
    assert.equal(await p.evaluate(() => window.fallback), true)
    assert.deepEqual(sample.failures, [])
  } finally {
    await sample.browser.close()
  }
}
console.log('3D interaction, keyboard, touch, effects, roster, reduced motion and fallback checks passed.')
