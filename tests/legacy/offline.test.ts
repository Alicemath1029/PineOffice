import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Page } from 'playwright'

const root = fileURLToPath(new URL('../../', import.meta.url))
const digest = (file: Buffer) => createHash('sha256').update(file).digest('hex')

// The legacy script writes index.html in its own CWD. Keep all generated
// files outside the project. Resolve its packages from the actual pnpm install.
async function rebuild(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'pine-single-file-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const shipped = await readFile(join(root, 'index.html'))
  for (const file of ['src', 'build.mjs', 'package.json', 'bridge.mjs']) {
    await cp(join(root, file), join(cwd, file), { recursive: true })
  }
  await symlink(join(root, 'node_modules'), join(cwd, 'node_modules'), 'dir')
  await promisify(execFile)(process.execPath, ['build.mjs'], { cwd, timeout: 30_000 })
  const file = join(cwd, 'index.html')
  const generated = await readFile(file)
  assert.equal(digest(generated), digest(shipped), 'pnpm 环境重新打包后应与随附的离线文件相同')
  assert.equal(digest(await readFile(join(root, 'index.html'))), digest(shipped))
  const html = generated.toString()
  assert.match(html, /SPDX-License-Identifier: MIT/)
  assert.doesNotMatch(html, /\/\*(?:CSS|JS)\*\/|<script\s+src=|<link\s+rel=["']stylesheet/i)
  // Prove that the build has no source-tree dependency at runtime.
  await rm(join(cwd, 'src'), { recursive: true })
  await rm(join(cwd, 'node_modules'))
  return { cwd, file }
}

async function launchBridge(t: TestContext, cwd: string) {
  // Launch the actual stdin CLI, never a provider, model or user project.
  const child = spawn(process.execPath, ['bridge.mjs'], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin' },
  })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await exited
  })
  const lines = createInterface({ input: child.stdout })
  const timeout = setTimeout(() => lines.close(), 10000)
  try {
    for await (const line of lines) {
      if (/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/.test(line)) {
        return {
          url: line,
          send: (event: unknown) => child.stdin.write(JSON.stringify(event) + '\n'),
          end: () => child.stdin.end(),
        }
      }
    }
    throw new Error('只读桥接未能在回环端口启动')
  } finally {
    clearTimeout(timeout)
    lines.close()
  }
}

async function desk(page: Page, name: string) {
  await page.locator('#list').click()
  assert.equal(await page.locator('#menu .info').count(), 3)
  await page.locator('#menu .info').filter({ hasText: name }).click()
  assert.match(await page.locator('#person h1').innerText(), new RegExp(name))
}

async function untilText(page: Page, selector: string, text: string) {
  await page.waitForFunction(
    ([sel, label]) => document.querySelector(sel)?.textContent === label,
    [selector, text],
  )
}

test('原型单文件与只读桥接回归', { timeout: 90_000 }, async (t) => {
  const { cwd, file } = await rebuild(t)
  const browser = await chromium.launch({
    headless: true,
    args:
      process.platform === 'darwin'
        ? ['--enable-gpu', '--use-angle=metal']
        : ['--enable-unsafe-swiftshader'],
  })
  try {
    await t.test(
      '原始 index.html 在 file:// 离线打开，三维工位能派发、中止、重新派发和验收示例',
      async () => {
        const context = await browser.newContext({
          offline: true,
          viewport: { width: 1280, height: 800 },
          reducedMotion: 'reduce',
        })
        try {
          const page = await context.newPage()
          page.setDefaultTimeout(12_000)
          const errors: string[] = [],
            network: string[] = []
          page.on('pageerror', (error) => errors.push(error.message))
          page.on('request', (req) => {
            if (/^https?:/.test(req.url())) network.push(req.url())
          })
          await page.clock.install()
          await page.goto(pathToFileURL(join(root, 'index.html')).href)
          assert.equal(await page.title(), '松屿工作室 · Pine Office')
          assert.equal(await page.locator('#mode').textContent(), '模拟任务')
          assert.equal(await page.locator('#fallback').isVisible(), false, 'WebGL 2 应可渲染原型场景')
          await page.waitForFunction(
            () =>
              [...document.querySelectorAll<HTMLElement>('#labels .tag')].filter(
                (el) => !el.hidden && el.style.top,
              ).length === 3,
          )
          assert.ok(
            await page
              .locator('#world')
              .evaluate(
                (canvas: HTMLCanvasElement) => canvas.getContext('webgl2')?.drawingBufferWidth === 1280,
              ),
          )
          await desk(page, '小麦')
          assert.equal(await page.locator('#state').innerText(), '空闲')
          await page.locator('#do').click()
          assert.equal(await page.locator('#state').innerText(), '执行中')
          await page.locator('#do').click()
          assert.equal(await page.locator('#state').innerText(), '已中止')
          await page.locator('#do').click()
          for (let i = 0; i < 3; i++) await page.clock.fastForward(2250)
          await untilText(page, '#state', '待验收')
          assert.equal(await page.locator('#history li').count(), 4)
          assert.match(await page.locator('#description').innerText(), /安装、开发和测试命令/)
          await page.locator('#do').click()
          assert.equal(await page.locator('#state').innerText(), '已验收')
          await page.locator('#next').click()
          assert.match(await page.locator('#person h1').innerText(), /小屿/)
          await page.keyboard.press('ArrowRight')
          assert.match(await page.locator('#person h1').innerText(), /阿青/)
          await page.keyboard.press('Escape')
          assert.ok(await page.locator('#detail').isHidden())
          await page.reload()
          await desk(page, '小麦')
          assert.equal(await page.locator('#state').innerText(), '空闲')
          assert.deepEqual(network, [])
          assert.deepEqual(errors, [])
        } finally {
          await context.close()
        }
      },
    )
    await t.test('真实 bridge.mjs 只读显示本轮事件，终端内容不外泄，刷新可重放', async (st) => {
      const bridge = await launchBridge(st, cwd)
      const context = await browser.newContext({
        viewport: { width: 1152, height: 768 },
        reducedMotion: 'reduce',
      })
      try {
        const page = await context.newPage()
        page.setDefaultTimeout(12_000)
        const errors: string[] = [],
          requests: string[] = []
        page.on('pageerror', (error) => errors.push(error.message))
        page.on('request', (req) => requests.push(req.method() + ' ' + req.url().replace(bridge.url, '/')))
        await page.goto(bridge.url)
        await untilText(page, '#mode', '01 · 本地监看')
        await desk(page, '小屿')
        assert.match(await page.locator('#station').innerText(), /本地事件流/)
        assert.ok(await page.locator('#do').isHidden())
        bridge.send({ type: 'thread.started' })
        bridge.send({ type: 'turn.started' })
        bridge.send({
          type: 'item.started',
          item: {
            type: 'command_execution',
            command: 'private-command',
            aggregated_output: 'raw-terminal-content',
          },
        })
        await untilText(page, '#state', '执行中')
        await page.locator('#history li').filter({ hasText: '运行命令' }).waitFor()
        bridge.send({
          type: 'item.completed',
          item: { type: 'agent_message', phase: 'final_answer', text: '验证完成\nAPI_KEY=hide-this-value' },
        })
        bridge.send({ type: 'turn.completed' })
        bridge.end()
        await untilText(page, '#state', '待验收')
        assert.equal(await page.locator('#description').textContent(), '验证完成\n[配置已隐藏]')
        assert.doesNotMatch(
          (await page.locator('body').textContent()) ?? '',
          /hide-this-value|raw-terminal-content|private-command/,
        )
        assert.ok(await page.locator('#do').isHidden())
        await page.locator('#next').click()
        assert.match(await page.locator('#station').innerText(), /模拟任务/)
        await page.locator('#do').click()
        assert.equal(await page.locator('#state').innerText(), '已验收')
        await page.reload()
        await untilText(page, '#mode', '01 · 本轮结束')
        await desk(page, '小屿')
        assert.equal(await page.locator('#description').textContent(), '验证完成\n[配置已隐藏]')
        assert.equal(requests.filter((r) => r === 'GET /events').length, 2)
        assert.ok(requests.every((r) => r === 'GET /' || r === 'GET /events'))
        assert.deepEqual(errors, [])
        assert.equal(
          (
            await context.request.post(bridge.url + 'events', { data: { message: '禁止用户写入' } })
          ).status(),
          405,
        )
        assert.equal((await context.request.get(new URL('/', bridge.url).href)).status(), 404)
      } finally {
        await context.close()
      }
    })
  } finally {
    await browser.close()
  }
  await t.test('重新构建的 HTML 在 360 像素宽且禁用 WebGL 的浏览器里仍可使用', async () => {
    const fallback = await chromium.launch({ headless: true, args: ['--disable-webgl'] })
    try {
      const page = await fallback.newPage({
        offline: true,
        viewport: { width: 360, height: 800 },
        isMobile: true,
        hasTouch: true,
      })
      page.setDefaultTimeout(12_000)
      await page.goto(pathToFileURL(file).href)
      assert.ok(await page.locator('#fallback').isVisible())
      await desk(page, '阿青')
      assert.equal(await page.locator('#state').innerText(), '待验收')
      await page.locator('#do').click()
      assert.equal(await page.locator('#state').innerText(), '已验收')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    } finally {
      await fallback.close()
    }
  })
})
