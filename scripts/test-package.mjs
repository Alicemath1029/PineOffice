// Exercise only files extracted from the release archive. This test never
// installs dependencies, launches the user's browser or connects to Codex.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  constants,
  accessSync,
  lstatSync,
  realpathSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const archive = fileURLToPath(new URL('../output/PineOffice-Mac.zip', import.meta.url))
const temporary = mkdtempSync(join(realpathSync(tmpdir()), '松屿 发布测试-'))
const root = join(temporary, 'PineOffice-Mac')
const env = {
  PATH: process.env.PATH,
  ...(process.env.PINE_LAYERFS_BIN ? { PINE_LAYERFS_BIN: process.env.PINE_LAYERFS_BIN } : {}),
  HOME: temporary,
  TMPDIR: temporary,
  LC_ALL: 'en_US.UTF-8',
  PLAYWRIGHT_BROWSERS_PATH:
    process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), 'Library/Caches/ms-playwright'),
}

function unpack() {
  execFileSync('/usr/bin/ditto', ['-x', '-k', archive, temporary])
  assert.deepEqual(readdirSync(temporary), ['PineOffice-Mac'])
  const launcher = join(root, '启动松屿工作室.command')
  accessSync(launcher, constants.X_OK)
  execFileSync('/bin/zsh', ['-n', launcher], { cwd: root, env })
  for (const f of readdirSync(root, { recursive: true })) {
    const item = lstatSync(join(root, f))
    assert.ok(item.isDirectory() || item.isFile(), 'Unexpected link or device ' + f)
    assert.doesNotMatch(
      f,
      /(?:^|\/)(?:\.pnpm|\.git|\.npmrc|\.env[^/]*|\.pine-office|\.codex|node_modules\/(?:@playwright|typescript|tsx|@types|esbuild|prettier|vite))(?:\/|$)|\.(?:db|sqlite|pem|key|node|map)$/i,
    )
  }
  const pkgPath = join(root, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.scripts.start, 'node dist/apps/server/main.js')
  assert.equal(pkg.devDependencies, undefined)
  const require = createRequire(pkgPath)
  for (const name of ['fastify', 'zod', 'playwright', 'playwright-core']) {
    assert.ok(relative(root, require.resolve(name)).startsWith('node_modules/'))
    accessSync(join(root, 'node_modules', name, 'LICENSE'))
  }
  const cli = execFileSync(process.execPath, ['node_modules/playwright/cli.js', '--version'], {
    cwd: root,
    env,
    encoding: 'utf8',
  })
  assert.ok(cli.includes(pkg.dependencies.playwright))
  return require('playwright').chromium
}

async function serve(storage) {
  const child = spawn(
    process.execPath,
    [
      'dist/apps/server/main.js',
      '--offline',
      ...(storage === 'git' ? ['--storage', 'git'] : []),
      '--port',
      '0',
      '--data',
      join(temporary, '工作数据-' + storage),
    ],
    {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const exit = new Promise((resolve) => child.once('exit', resolve))
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 6500)
    try {
      assert.equal(await exit, 0, 'The server did not stop cleanly')
    } finally {
      clearTimeout(timer)
    }
  }
  let output = '',
    errors = ''
  child.stderr.on('data', (chunk) => {
    errors += chunk
  })
  let timer
  try {
    const url = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Startup timed out')), 20000)
      child.on('error', reject)
      child.on('exit', () =>
        reject(Error('The packaged server exited during startup. ' + errors.slice(-1200))),
      )
      child.stdout.on('data', (chunk) => {
        output += chunk
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/#entry=[A-Za-z0-9_-]{43}/)
        if (match) resolve(match[0])
      })
    })
    assert.match(output, /模型调用已关闭/)
    return { url, origin: new URL(url).origin, stop }
  } catch (error) {
    await stop()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function audit(browser, restart, storage) {
  const service = await serve(storage)
  const failures = []
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', (e) => failures.push(e.message))
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin === service.origin) return route.continue()
      failures.push('External request to ' + url.origin)
      return route.abort()
    })
    const origin = service.origin
    await page.goto(service.url)
    await page.locator('header').getByText('本地已连接').waitFor()
    await page.locator('[data-seat-id]').first().waitFor()
    assert.equal(page.url(), origin + '/')
    const id = await page.locator('[data-workspace]').getAttribute('data-workspace')
    const state = async () => {
      const result = await page.request.get(origin + '/api/workspaces/' + id + '/state')
      assert.ok(result.ok())
      return result.json()
    }
    const initial = await state()
    assert.equal(initial.tasks.length, 1)
    assert.equal(initial.employees.length, 3)
    const lobby = await (await page.request.get(origin + '/api/workspaces')).json()
    assert.equal(lobby.storage, storage)
    const sample = initial.roots.find((r) => r.sample && r.available)
    assert.ok(sample)
    const head = await page.request.get(origin + '/api/workspaces/' + id + '/roots/' + sample.id)
    assert.ok(head.ok())
    const { base } = await head.json()
    if (storage === 'layerfs') {
      assert.match(base, /^[0-9a-f]{66}$/)
      assert.deepEqual(failures, [])
      return base
    }
    const title = initial.tasks[0].title
    const desk = page.getByRole('complementary', { name: '工作台' })
    const task = desk.getByRole('button').filter({ hasText: title })
    const dialog = page.getByRole('dialog')
    const button = (name) => dialog.getByRole('button', { name, exact: typeof name === 'string' })
    if (restart) {
      await desk.getByRole('button', { name: '工单', exact: true }).click()
      await desk.getByRole('button', { name: '已结束', exact: true }).click()
      await task.click()
    } else {
      await task.click()
      await dialog.getByRole('checkbox', { name: /不完整/ }).check()
      await button('确认演练').click()
      await button('退回修改').waitFor({ timeout: 45000 })
      assert.ok(await button('验收').isDisabled())
      await dialog.getByText('发现问题', { exact: true }).waitFor()
      await button('退回修改').click()
      await dialog.getByLabel('退回意见').fill('手机端完整换行，桌面端保持单行。')
      await button('确认退回').click()
      await button('确认演练').click()
      await button('验收').click({ timeout: 45000 })
      await button('确认验收').click()
    }
    await dialog.getByText('已验收', { exact: true }).waitFor()
    for (const [label, width, height] of [
      [/手机端/, 390, 844],
      [/桌面端/, 1440, 900],
    ]) {
      await button(label).click()
      const img = dialog.getByRole('img', { name: '本次结果' })
      await img.waitFor()
      const dims = await img.evaluate(async (el) => {
        await el.decode()
        return [el.naturalWidth, el.naturalHeight]
      })
      assert.deepEqual(dims, [width, height])
    }
    const url = await dialog.getByRole('link', { name: '下载补丁' }).getAttribute('href')
    assert.ok(url.startsWith('/api/workspaces/' + id + '/artifacts/'))
    const patch = await page.request.get(origin + url)
    assert.ok(patch.ok())
    assert.match(await patch.text(), /^\+.*white-space:\s*normal/m)
    const result = await state()
    assert.equal(result.tasks[0].status, 'accepted')
    assert.deepEqual(result.runs.map((r) => r.mode).reverse(), [
      'verify',
      'sample',
      'verify',
      'report',
      'sample',
      'verify',
      'report',
    ])
    assert.ok(result.runs.every((r) => r.status === 'completed'))
    assert.deepEqual(failures, [])
  } finally {
    await context.close().finally(service.stop)
  }
}

try {
  const chromium = unpack()
  const browser = await chromium.launch({
    chromiumSandbox: true,
    args: ['--use-angle=metal', '--enable-gpu'],
  })
  try {
    const base = await audit(browser, false, 'layerfs')
    assert.equal(await audit(browser, true, 'layerfs'), base)
    console.log('安装包默认 LayerFS · 独立数据目录、登录、读取示例项目与重启基线一致')
    await audit(browser, false, 'git')
    await audit(browser, true, 'git')
    console.log('安装包复核通过 · 解压与权限、登录、工位、失败、返工、两种视口截图、补丁、验收与重启恢复')
  } finally {
    await browser.close()
  }
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
