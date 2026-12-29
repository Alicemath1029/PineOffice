import { browserLaunchFailure } from '../../apps/server/checkout/browser.js'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, readFile, writeFile, symlink, link, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import {
  blankPage,
  defaultProject,
  projectNodeImage,
  projectRequirements,
  projectSchema,
  type PreviewRun,
  type ProjectConfig,
} from '../../packages/shared/project.js'
import { projectAssets } from '../../apps/server/checkout/project-container.js'
import { verifyProject } from '../../apps/server/checkout/project.js'
import { setup, id, scope, denied } from '../http/client.js'

async function sandbox(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'pine-project-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const src = join(base, 'source'),
    out = join(base, 'photos')
  await mkdir(src)
  return { base, src, out }
}
const configured = () => ({ ...defaultProject(), enabled: true })
const shell =
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>'
function dimensions(image: Buffer) {
  assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  return [image.readUInt32BE(16), image.readUInt32BE(20)]
}

test('未启用时不读取项目或执行脚本，启用后严格限定目录、站内路径和条件', async () => {
  const disabled = { ...defaultProject(), build: true, test: true }
  assert.deepEqual(projectRequirements(disabled), [])
  assert.deepEqual(await verifyProject('/no-repo', '/no-output', disabled), [])
  for (const directory of [
    '',
    '..',
    '/',
    '../public',
    'a/../b',
    'a//b',
    '.git',
    'dist/.cache',
    'public\\x',
    '~/.npm',
    'node_modules',
  ]) {
    assert.equal(projectSchema.safeParse({ ...configured(), directory }).success, false, directory)
  }
  for (const route of [
    'https://example.com',
    '//host/file',
    '/../outside',
    '/%2f',
    '/a//',
    '/a?x=1',
    '/.git/index.html',
    '/file#fragment',
  ]) {
    assert.equal(
      projectSchema.safeParse({ ...configured(), pages: [{ ...blankPage(), route }] }).success,
      false,
      route,
    )
  }
  assert.equal(projectSchema.safeParse({ ...configured(), pages: [] }).success, false)
  assert.equal(projectSchema.safeParse({ ...configured(), command: 'npm i' }).success, false)
  assert.equal(
    projectSchema.safeParse({ ...configured(), pages: Array(5).fill(blankPage()) }).success,
    false,
  )
  assert.deepEqual(
    projectRequirements({ ...configured(), build: true, test: true, pages: [blankPage(), blankPage()] }),
    ['build', 'test', 'desktop', 'mobile', 'page2.desktop', 'page2.mobile'],
  )
})

test('静态资源白名单隔离隐藏文件、链接和越界路径', async (t) => {
  const { src, base } = await sandbox(t)
  const folder = join(src, 'public')
  await mkdir(folder)
  await writeFile(join(folder, 'index.html'), shell + '<b>ok</b>')
  for (const path of ['.env', 'secret.key', 'app.js', 'a.json', '.hidden.css'])
    await writeFile(join(folder, path), 'not a page')
  assert.deepEqual([...(await projectAssets(src, 'public')).keys()], ['index.html'])
  const outside = join(base, 'outside.html')
  await writeFile(outside, 'private')
  await symlink(base, join(src, 'linked'))
  await assert.rejects(projectAssets(src, 'linked'))
  await assert.rejects(projectAssets(src, 'public/..'))
  await symlink(outside, join(folder, 'symlink.html'))
  await assert.rejects(projectAssets(src, 'public'))
  await rm(join(folder, 'symlink.html'))
  await link(outside, join(folder, 'linked.html'))
  await assert.rejects(projectAssets(src, 'public'))
})

test('离线浏览器屏蔽脚本和宿主请求，生成两端真实截图并检查多页布局与文本', async (t) => {
  const { src, out } = await sandbox(t)
  let received = 0
  const server = createServer((_, res) => {
    received++
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const forbidden = 'http://127.0.0.1:' + address.port + '/blocked'
  await writeFile(
    join(src, 'index.html'),
    shell +
      '<h1>静态 标题</h1><script>document.querySelector("h1").innerText="changed";fetch("' +
      forbidden +
      '")</script>',
  )
  await mkdir(join(src, '商品'))
  await writeFile(
    join(src, '商品/index.html'),
    shell + '<link rel="stylesheet" href="/page.css"><article>商品介绍</article>',
  )
  await writeFile(join(src, 'page.css'), 'article{min-width:680px}')
  await writeFile(join(src, 'outside.html'), shell + '<img src="' + forbidden + '"><h1>不可见外部内容</h1>')
  const config = {
    ...configured(),
    pages: [
      { ...blankPage(), selector: 'h1', text: '静态  标题' },
      { ...blankPage(), route: '/商品/', selector: 'article', text: '商品介绍' },
      { ...blankPage(), route: '/outside.html', text: '缺少的文字' },
      { ...blankPage(), route: '/missing/' },
    ],
  }
  const results = await verifyProject(src, out, config)
  assert.deepEqual(
    results.map((r) => r.status),
    ['passed', 'passed', 'passed', 'failed', 'failed', 'failed', 'failed', 'failed'],
    JSON.stringify(results),
  )
  assert.match(results[3].message, /水平溢出/)
  assert.match(results[4].message, /文案.*图片/)
  assert.match(results[6].message, /HTML 入口/)
  assert.equal(received, 0)
  assert.deepEqual(dimensions(await readFile(join(out, 'desktop.png'))), [1440, 900])
  assert.deepEqual(dimensions(await readFile(join(out, 'mobile.png'))), [390, 844])
  assert.deepEqual(dimensions(await readFile(join(out, 'page2.mobile.png'))), [390, 844])
})

test('验收不覆盖既有文件，选择器语法错误可定位', async (t) => {
  const { src, out } = await sandbox(t)
  await mkdir(out)
  await writeFile(join(out, 'desktop.png'), 'existing')
  await writeFile(join(src, 'index.html'), shell + '<h1>Hello</h1>')
  const results = await verifyProject(src, out, {
    ...configured(),
    pages: [{ ...blankPage(), selector: '#[' }],
  })
  assert.equal(results[0].status, 'error')
  assert.equal(results[1].status, 'failed', results[1].message)
  assert.match(results[1].message, /选择器/)
  assert.equal(await readFile(join(out, 'desktop.png'), 'utf8'), 'existing')
})

test('Node 构建与测试只在固定的无网、受限、非 root Docker 中执行并截取构建结果', async (t) => {
  const ready = spawnSync('docker', ['image', 'inspect', projectNodeImage], {
    timeout: 5000,
    stdio: 'ignore',
  })
  if (ready.status !== 0) {
    t.skip('本机尚未准备固定版本 Node Docker 镜像')
    return
  }
  const { src, out } = await sandbox(t)
  await writeFile(join(src, '.env'), 'TEST=secret')
  await writeFile(join(src, '.npmrc'), 'TOKEN=secret')
  await writeFile(
    join(src, 'package.json'),
    JSON.stringify({
      name: 'preview-fixture',
      version: '1.0.0',
      scripts: { prebuild: 'exit 3', build: 'node build.cjs', test: 'node test.cjs' },
    }),
  )
  await writeFile(
    join(src, 'build.cjs'),
    `
    const assert=require('node:assert/strict'),os=require('node:os'),fs=require('node:fs')
    assert.equal(process.getuid(),1000)
    assert.deepEqual(Object.keys(os.networkInterfaces()).filter(name=>name!=='lo'),[])
    assert.equal(fs.existsSync('/var/run/docker.sock'),false)
    assert.equal(fs.existsSync('.env'),false)
    assert.equal(fs.existsSync('.npmrc'),false)
    assert.equal(fs.existsSync('.git'),false)
    assert.throws(()=>fs.writeFileSync('/.pine-probe','x'))
    fs.mkdirSync('dist')
    fs.writeFileSync('dist/index.html','<h1>Built</h1>')
  `,
  )
  await writeFile(
    join(src, 'test.cjs'),
    `require('node:assert/strict').equal(require('node:fs').existsSync('dist/index.html'),true)`,
  )
  const config = {
    ...configured(),
    directory: 'dist',
    build: true,
    test: true,
    pages: [{ ...blankPage(), selector: 'h1', text: 'Built' }],
  }
  const results = await verifyProject(src, out, config)
  assert.deepEqual(
    results.map((r) => r.status),
    ['passed', 'passed', 'passed', 'passed'],
    JSON.stringify(results),
  )
  await assert.rejects(access(join(src, 'dist')))
  await writeFile(join(src, 'test.cjs'), 'process.exit(1)')
  const failed = await verifyProject(src, out, { ...config, build: false, pages: [] })
  assert.deepEqual(
    failed.map((r) => [r.name, r.status]),
    [['test', 'failed']],
  )
})

test('只读仓库手动预览需授权脚本，按版本保存、幂等重试、保护截图并隔离办公室', async (t) => {
  const { client: c, config } = await setup(t, [false])
  await c.login()
  const lobby = await c.lobby(),
    root = lobby.available[0].id
  const w = await c.create('离线预览', [root]),
    basePath = scope(w) + '/roots/' + root
  const endpoint = basePath + '/preview',
    other = scope(lobby.workspaces[0].id) + '/roots/' + root + '/preview'
  type State = { config: ProjectConfig; run: PreviewRun | null }
  const status = () => c.json<State>(c.get(endpoint))
  assert.deepEqual(await status(), { config: defaultProject(), run: null })
  await denied(c.get(other), 404)
  const sample = (await c.sample(lobby.workspaces[0].id)).body.rootId
  await denied(c.get(scope(lobby.workspaces[0].id) + '/roots/' + sample + '/preview'), 409)
  const { base } = await c.json<{ base: string }>(c.get(basePath))
  const body = {
    commandId: id(),
    confirmContainer: false,
    config: {
      ...configured(),
      pages: [{ ...blankPage(), selector: 'h1', text: '松林周末徒步路线指南', noOverflow: false }],
    },
  }
  await denied(c.write(endpoint, { ...body, config: { ...body.config, test: true } }), 409)
  await denied(c.write(endpoint, { ...body, config: { ...body.config, renderScripts: true } }), 409)
  await denied(
    c.write(endpoint + '/run', {
      ...body,
      expectedBase: base,
      config: { ...body.config, enabled: false, renderScripts: true },
    }),
    409,
  )
  await denied(
    c.write(endpoint + '/run', {
      ...body,
      expectedBase: base,
      config: { ...body.config, enabled: false, build: true },
    }),
    409,
  )
  await c.json(c.write(endpoint, body))
  await c.json(c.write(endpoint, body))
  await denied(c.write(endpoint, { ...body, commandId: id() }), 409)
  const saved = await status()
  assert.equal(saved.config.version, 1)
  await writeFile(join(config.grants[0].path, 'index.html'), '<h1>dirty</h1>')
  const start = {
    ...body,
    config: { ...saved.config, enabled: false },
    commandId: id(),
    expectedBase: base,
  }
  const ref = await c.json<{ id: string }>(c.write(endpoint + '/run', start), 202)
  assert.deepEqual(await c.json(c.write(endpoint + '/run', start)), ref)
  let run = (await status()).run
  const deadline = Date.now() + 30000
  while (run?.status === 'running' && Date.now() < deadline) {
    await wait(90)
    run = (await status()).run
  }
  assert.equal(run?.status, 'completed', JSON.stringify(run))
  assert.equal(run?.id, ref.id)
  assert.deepEqual(
    run.results.map((r) => r.status),
    ['passed', 'passed'],
    JSON.stringify(run.results),
  )
  assert.deepEqual((await status()).config, saved.config)
  assert.equal(await readFile(join(config.grants[0].path, 'index.html'), 'utf8'), '<h1>dirty</h1>')
  const suffix = '/' + ref.id + '/mobile'
  const response = await c.get(endpoint + suffix)
  assert.equal(response.headers.get('content-type'), 'image/png')
  assert.deepEqual(dimensions(Buffer.from(await response.arrayBuffer())), [390, 844])
  await denied(c.get(other + suffix), 404)
  await writeFile(join(config.data, 'previews', w, ref.id, 'mobile.png'), 'edited')
  await denied(c.get(endpoint + suffix), 409)
})

test('区分隔离权限和缺失的浏览器，错误不暴露本机路径', () => {
  const denied = browserLaunchFailure(
    new Error(
      'bootstrap_check_in org.chromium.Chromium.MachPortRendezvousServer.123: Permission denied (1100) /private/home',
    ),
  )
  assert.match(denied, /拒绝启动/)
  assert.match(
    browserLaunchFailure(new Error('[FATAL:content/browser/sandbox_parameters_mac.mm:67] Check failed')),
    /macOS 沙箱/,
  )
  assert.doesNotMatch(denied, /private|install/)
  assert.match(
    browserLaunchFailure(new Error("Executable doesn't exist at /private/home")),
    /install chromium/,
  )
})
