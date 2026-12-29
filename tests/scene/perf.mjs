// Run from the workspace root with node tests/scene/perf.mjs
import { cpus, platform, release } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { fixture } from './audit.mjs'

import { createApp } from '../../dist/apps/server/http/app.js'
import { chromium } from 'playwright'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
async function studio() {
  const data = await mkdtemp(join(tmpdir(), 'pine-fps-'))
  const { api, ticket } = await createApp({ storage: 'git', data, web: resolve('dist/web'), codex: false })
  const url = await api.listen({ host: '127.0.0.1', port: 0 })
  const browser = await chromium.launch({
    args: platform() === 'darwin' ? ['--enable-gpu', '--use-angle=metal'] : [],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const failures = []
  const close = async () => {
    await browser.close()
    await api.close()
    await rm(data, { recursive: true, force: true })
  }
  try {
    page.on('pageerror', (e) => failures.push(e.message))
    await page.addInitScript(() => {
      // The depth and color passes may both clear. Count just one displayed
      // submission per browser animation frame, excluding idle callbacks.
      let current = 0,
        submitted = 0
      const request = window.requestAnimationFrame.bind(window)
      window.requestAnimationFrame = (cb) =>
        request((now) => {
          current = now
          cb(now)
        })
      const clear = WebGL2RenderingContext.prototype.clear
      window.frames3D = []
      WebGL2RenderingContext.prototype.clear = function (mask) {
        if (submitted !== current) {
          submitted = current
          window.frames3D.push(current)
        }
        clear.call(this, mask)
      }
    })
    await page.goto(url + '/#entry=' + ticket)
    await page.waitForSelector('.nameplate')
    await page.getByRole('button', { name: '巡视', exact: true }).click()
    return { browser, page, failures, close }
  } catch (error) {
    await close()
    throw error
  }
}
const full = process.argv.includes('--studio')
const run = full ? await studio() : await fixture({ metrics: true })
const { browser, page, failures } = run
try {
  if (!full) await page.evaluate(() => window.render({ view: 'walk' }))
  await page.keyboard.down('ArrowLeft')
  await page.keyboard.down('w')
  // Exclude resource upload, shader compilation and mode switching.
  await wait(1500)
  const hardware = await page.evaluate(() => {
    const surface = document.querySelector('canvas')
    const gl = surface.getContext('webgl2')
    const diagnostic = gl.getExtension('WEBGL_debug_renderer_info')
    window.frames3D.length = 0
    return {
      gpu: diagnostic ? gl.getParameter(diagnostic.UNMASKED_RENDERER_WEBGL) : 'unknown',
      viewport: [innerWidth, innerHeight],
      buffer: [surface.width, surface.height],
      dpr: devicePixelRatio,
    }
  })
  await wait(60_000)
  const { frames, buffer, fallback } = await page.evaluate(() => {
    const surface = document.querySelector('canvas')
    return { frames: window.frames3D, buffer: [surface.width, surface.height], fallback: !!window.fallback }
  })
  const deltas = frames
    .slice(1)
    .map((time, i) => time - frames[i])
    .sort((a, b) => a - b)
  const quantile = (q) => Math.round(deltas[Math.ceil(deltas.length * q) - 1] * 100) / 100
  const elapsed = frames.at(-1) - frames[0]
  console.log(
    JSON.stringify(
      {
        scope: full ? 'studio' : 'isolated',
        cpu: cpus()[0].model,
        platform: platform(),
        release: release(),
        chromium: browser.version(),
        ...hardware,
        finalBuffer: buffer,
        employees: 3,
        view: 'walk',
        elapsedSeconds: +(elapsed / 1000).toFixed(2),
        renderedFrames: frames.length,
        fps: +((1000 * deltas.length) / elapsed).toFixed(1),
        medianMs: quantile(0.5),
        p95Ms: quantile(0.95),
        p99Ms: quantile(0.99),
      },
      null,
      2,
    ),
  )
  assert.equal(fallback, false)
  assert.deepEqual(failures, [])
  assert.ok(elapsed > 59_000, 'The complete walkthrough was not measured')
  assert.ok(quantile(0.95) <= 40, '95th percentile frame interval exceeds the 40 ms release target')
} finally {
  if (full) await run.close()
  else await browser.close()
}
