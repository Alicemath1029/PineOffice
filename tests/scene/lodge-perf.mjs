// After pnpm run build, run node tests/scene/lodge-perf.mjs from the repo root.
// Reports submission timings, not physical display refreshes. Compare on the same device.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { platform, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '../../dist/apps/server/http/app.js'

function instrument() {
  // Start inside the page, after Playwright actionability checks and before React's click handler.
  window.addEventListener(
    'click',
    (event) => {
      const button = event.target.closest('.building-link, .lodge-enter')
      if (!button) return
      window.flightSample = {
        start: performance.now(),
        room: button.closest('[data-room]')?.dataset.room,
        frames: [],
      }
    },
    true,
  )
  // Count only rAF callbacks that actually submitted a moving 3D frame. Scissor windows,
  // shadow passes and colour clears in the same browser frame must not inflate the count.
  let submitted
  const clear = WebGL2RenderingContext.prototype.clear
  WebGL2RenderingContext.prototype.clear = function (mask) {
    const sample = window.flightSample
    if (sample && !sample.ready) {
      submitted ??= this.canvas
      if (sample.room && sample.frames.length && this.canvas.matches('.pine-world')) {
        sample.indoor = true
        // The returning indoor renderer can submit within React's layout pass.
        queueMicrotask(check)
      }
    }
    return clear.call(this, mask)
  }
  const request = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (callback) =>
    request((time) => {
      submitted = undefined
      const began = performance.now()
      callback(time)
      const sample = window.flightSample
      if (!sample || sample.ready || !submitted) return
      if (submitted.matches('.lodge-live') && submitted.closest('.lodge[data-moving][data-painted]')) {
        if (sample.vsync !== time) sample.frames.push(performance.now())
        sample.vsync = time
        sample.lastStart = began
        if (sample.room) sample.first ??= performance.now()
      }
    })

  // Include teardown, the project snapshot and first indoor paint in the arrival wait.
  function check() {
    const sample = window.flightSample
    if (!sample || sample.ready) return
    const lodge = document.querySelector('.lodge')
    if (sample.room) {
      if (lodge || !sample.indoor || document.querySelector('.lodge-arrival')) return
      if (document.querySelector('.app')?.dataset.workspace !== sample.room) return
    } else {
      if (!lodge?.hasAttribute('data-painted')) return
      sample.first ??= performance.now()
      if (
        lodge.hasAttribute('data-moving') ||
        lodge.querySelectorAll('.lodge-floor[data-world]').length !== 4
      )
        return
    }
    sample.ready = performance.now()
  }
  new MutationObserver(check).observe(document, {
    childList: true,
    subtree: true,
    attributeFilter: ['data-moving', 'data-painted', 'data-world', 'data-workspace'],
  })
}

function report(step, { frames, start, first, lastStart, ready }) {
  assert.ok(frames.length > 1, step + ' did not render a camera transition')
  assert.ok(first >= start && ready >= first, step + ' has no valid first paint')
  const gaps = frames
    .slice(1)
    .map((t, i) => t - frames[i])
    .sort((a, b) => a - b)
  const ms = (value) => Math.round(value * 10) / 10
  return {
    step,
    clickToFirstMs: ms(first - start),
    frames: frames.length,
    medianMs: ms(gaps[Math.ceil(gaps.length / 2) - 1]),
    p95Ms: ms(gaps[Math.ceil(gaps.length * 0.95) - 1]),
    maxMs: ms(gaps.at(-1)),
    lastFrameToReadyMs: ms(ready - lastStart),
    totalMs: ms(ready - start),
  }
}

async function measure(browser, url, home, other, mobile) {
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: mobile ? 3 : 2,
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'no-preference',
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' || /INVALID_OPERATION|INVALID_VALUE/.test(message.text()))
      errors.push(message.text())
  })
  try {
    await page.addInitScript(instrument)
    await page.goto(url)
    await page.locator('.nameplate:visible').first().waitFor()
    const device = await page.evaluate(() => {
      const gl = document.querySelector('.pine-world').getContext('webgl2')
      const debug = gl.getExtension('WEBGL_debug_renderer_info')
      return {
        dpr: devicePixelRatio,
        gpu: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : 'unknown',
      }
    })
    const results = []
    for (const [step, id] of [['first-out'], ['return', home], ['repeat-out'], ['cross-project', other]]) {
      const button = page.locator(id ? `.lodge-floor[data-room="${id}"] .lodge-enter` : '.building-link')
      await page.evaluate(() => {
        window.flightSample = undefined
      })
      if (mobile) await button.tap()
      else await button.click()
      await page.waitForFunction(() => !!window.flightSample?.ready)
      const sample = await page.evaluate(() => window.flightSample)
      assert.equal(sample.room, id)
      results.push(report(step, sample))
    }
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ chromium: browser.version(), viewport, ...device, results }, null, 2))
  } finally {
    await page.close()
  }
}

const data = await mkdtemp(join(tmpdir(), 'pine-lodge-perf-'))
try {
  const { api, offices, ticket, issueEntry } = await createApp({
    storage: 'git',
    data,
    web: resolve('dist/web'),
    codex: false,
    providers: [],
  })
  try {
    const home = offices.lobby().workspaces[0].id
    const other = offices.store.transaction(() => {
      offices.create('湖畔手记', [], 'lake')
      offices.create('设计室', [], 'study')
      return offices.create('城市画室', [], 'city').id
    })
    const origin = await api.listen({ host: '127.0.0.1', port: 0 })
    const browser = await chromium.launch({
      args:
        platform() === 'darwin' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-unsafe-swiftshader'],
    })
    try {
      await measure(browser, origin + '/#entry=' + ticket, home, other, false)
      await measure(browser, origin + '/#entry=' + issueEntry(), home, other, true)
    } finally {
      await browser.close()
    }
  } finally {
    await api.close()
  }
} finally {
  await rm(data, { recursive: true, force: true })
}
