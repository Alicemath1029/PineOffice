// Executed by smoke.mjs in an isolated container without the studio or TLS volumes.
// Keep the temporary URLs off the command line and out of diagnostics.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'

const { entry, pin } = JSON.parse(readFileSync(0, 'utf8'))
const browser = await chromium.launch({
  chromiumSandbox: true,
  args: [
    '--disable-webgl',
    '--host-resolver-rules=MAP localhost proxy',
    '--ignore-certificate-errors-spki-list=' + pin,
  ],
})
const options = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  reducedMotion: 'reduce',
  locale: 'zh-CN',
}
const errors = []
const changes = []
async function login(url) {
  const page = await browser.newPage(options)
  const network = await page.context().newCDPSession(page)
  await network.send('Network.enable')
  network.on('Network.eventSourceMessageReceived', ({ eventName, data }) => {
    if (eventName === 'change') changes.push(JSON.parse(data).type)
  })
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (e) => errors.push(e.name))
  const [session, stream] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/session') && r.request().method() === 'POST'),
    page.waitForResponse((r) => r.request().resourceType() === 'eventsource'),
    page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {
      throw Error('手机浏览器无法打开临时入口。')
    }),
  ])
  assert.equal(session.status(), 200)
  assert.equal(stream.status(), 200)
  assert.match(stream.headers()['content-type'], /^text\/event-stream/)
  assert.ok(page.url() === 'https://localhost/')
  await page.locator('[data-workspace]').waitFor()
  await page.getByRole('button', { name: '进度', exact: true, pressed: true }).waitFor()
  assert.ok(
    await page.evaluate(
      () => isSecureContext && innerWidth === 390 && document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  return page
}

try {
  const owner = await login(entry)
  const workspace = owner.locator('[data-workspace]')
  const before = Number(await workspace.getAttribute('data-cursor'))
  // This write happens outside the React client. SSE must update the UI before polling.
  const guest = await owner.evaluate(async () => {
    const id = document.querySelector('[data-workspace]').dataset.workspace
    const { csrf } = await (await fetch('/api/session')).json()
    const reply = await fetch('/api/workspaces/' + id + '/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-pine-csrf': csrf },
      body: JSON.stringify({ commandId: crypto.randomUUID(), name: '手机访客', role: 'viewer', days: 1 }),
    })
    if (!reply.ok) throw Error('创建临时访客失败。')
    return (await reply.json()).key
  })
  await owner.waitForFunction(
    (cursor) => Number(document.querySelector('[data-workspace]')?.dataset.cursor) > cursor,
    before,
    { timeout: 6000 },
  )
  assert.ok(changes.includes('account.added'))
  const viewer = await login('https://localhost/#entry=' + guest)
  await viewer
    .getByText(/手机访客/)
    .first()
    .waitFor()
  assert.equal(await viewer.getByTitle('切换办公室').count(), 0)
  assert.equal(
    await viewer.evaluate(async () => {
      const id = document.querySelector('[data-workspace]').dataset.workspace
      return (await fetch('/api/workspaces/' + id + '/accounts')).status
    }),
    403,
  )
  const button = (name) => viewer.getByRole('button', { name, exact: true })
  await button('项目中心').tap()
  await button('访问权限').tap()
  await button('退出登录').tap()
  await viewer.locator('[data-workspace]').waitFor({ state: 'detached' })
  assert.equal(await viewer.evaluate(async () => (await fetch('/api/workspaces')).status), 401)
  assert.equal(await owner.evaluate(async () => (await fetch('/api/workspaces')).status), 200)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
