import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { withDocker, type Docker } from '../../apps/server/checkout/engineering-docker.js'
import { engineeringFiles } from '../../apps/server/checkout/engineering-snapshot.js'
import { verifyProject } from '../../apps/server/checkout/project.js'
import { defaultProject } from '../../packages/shared/project.js'
import { withWebRuntime } from '../../apps/server/checkout/web-runtime.js'
import { verifyWeb } from '../../apps/server/checkout/web-checks.js'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { engineeringConfig, type EngineeringConfig } from '../../packages/shared/project.js'

const web = {
  version: 1,
  app: 'start',
  steps: [{ action: 'visible', role: 'heading', name: '可用' }],
} as const
const config = engineeringConfig.parse({
  image: 'sha256:' + 'c'.repeat(64),
  digest: 'f'.repeat(64),
  checks: ['build', 'test'],
  web,
})

function simulated(fail: string) {
  const id = 'c'.repeat(64)
  const calls: string[][] = []
  const docker: Docker = Object.assign(
    async (args: string[]) => {
      calls.push(args)
      if (args[0] === 'create') return { code: 0, out: id, err: '' }
      if (args[0] === 'rm' || args[0] === 'start') return { code: 0, out: id, err: '' }
      if (args[1] === fail) return { code: 1, out: '', err: '检查未完成' }
      return { code: 0, out: '{}', err: '' }
    },
    { stream: (): never => assert.fail('未启动的服务不能连接浏览器') },
  )
  return { docker, calls, id }
}

test('Web 运行器 · 未授权与提前取消都不会启动服务', async () => {
  const { docker, calls } = simulated('-d')
  const run = (profile: EngineeringConfig, signal?: AbortSignal) =>
    withWebRuntime(docker, profile, new Map(), defaultIsolation(), async () => assert.fail(), signal)
  await assert.rejects(run({ ...config, web: undefined }), /缺少/)
  await assert.rejects(run(config, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(calls, [])
})

test('Web 运行器 · 构建、启动、健康检查失败或凭据不完整都回收本次断网容器', async () => {
  for (const phase of ['-i', '-d', 'c'.repeat(64), 'incomplete']) {
    const { docker, calls, id } = simulated(phase)
    const profile = engineeringConfig.parse({ ...config, web: { ...web, app: 'pineoffice' } })
    await assert.rejects(
      withWebRuntime(docker, profile, new Map(), defaultIsolation(), async () => assert.fail()),
    )
    const flags = calls[0]
    for (const flag of [
      '--network=none',
      '--read-only',
      '--pull=never',
      '--user=1000:1000',
      '--cap-drop=ALL',
    ])
      assert.ok(flags.includes(flag))
    assert.ok(!flags.some((x) => x.includes('mount') || x.includes('docker.sock') || x.includes('publish')))
    assert.deepEqual(calls.at(-1), ['rm', '-f', id])
    assert.equal(calls.filter((x) => x.includes('-d')).length, phase === '-i' ? 0 : 1)
  }
})

test(
  'Web 运行器 · 真实 HTTPS、并发服务隔离、跨源拦截与中途停止',
  { skip: process.env.PINE_WEB_RUNTIME_LIVE !== '1', timeout: 95000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'pine-web-live-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const name = 'pine-' + randomUUID(),
      version = '1.0.0'
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name,
        version,
        scripts: {
          build: 'node --check site.cjs',
          test: 'node --test',
          start: 'node site.cjs',
        },
      }),
    )
    await writeFile(
      join(dir, 'package-lock.json'),
      JSON.stringify({ name, version, lockfileVersion: 3, packages: { '': { name, version } } }),
    )
    await writeFile(
      join(dir, 'site.cjs'),
      `
    const {HOST,PORT,PUBLIC_ORIGIN}=process.env
    const os=require('node:os')
    if(Object.keys(os.networkInterfaces()).some(name=>name!=='lo'))process.exit(2)
    require('node:http').createServer((req,res)=>{
      res.setHeader('content-type','text/html;charset=utf-8')
      res.end('<h1>可用</h1><p>'+PUBLIC_ORIGIN+'</p>')
    }).listen(+PORT,HOST)
  `,
    )
    const args = ['--import', 'tsx', 'scripts/prepare-engineering.mjs', dir]
    const prepared = engineeringConfig.parse({
      ...JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 })),
      web,
    })
    const files = await engineeringFiles(dir)
    t.after(() => {
      execFileSync('docker', ['image', 'rm', prepared.image], { stdio: 'ignore', timeout: 10000 })
    })
    // Exercise the public evaluator including per-device startup and evidence.
    const output = await realpath(await mkdtemp(join(tmpdir(), 'pine-web-results-')))
    t.after(() => rm(output, { recursive: true, force: true }))
    const suite = await verifyProject(
      dir,
      output,
      { ...defaultProject(), enabled: true, pages: [], engineering: prepared },
      { ...defaultIsolation(), timeoutSec: 90 },
    )
    assert.deepEqual(
      suite.map((s) => [s.name, s.status]),
      ['build', 'test', 'web.desktop', 'web.mobile'].map((k) => ['engineering.' + k, 'passed']),
      JSON.stringify(suite),
    )
    for (const check of suite.slice(-2)) assert.equal(check.screenshot, join(output, check.name + '.png'))
    await withDocker(async (docker) => {
      // A missing mobile probe blocks delivery but preserves desktop evidence.
      const partial = join(output, 'partial')
      await mkdir(partial)
      const probe = {
        path: 'tests/browser/absent.spec.ts',
        template: 'f'.repeat(64),
        fields: [{ variable: 'item', name: '方向' }],
      }
      const checked = await verifyWeb(
        docker,
        engineeringConfig.parse({
          ...prepared,
          web: { ...web, probe },
        }),
        files,
        defaultIsolation(),
        partial,
      )
      assert.equal(checked[0].status, 'passed')
      assert.equal(checked[0].screenshot, join(partial, 'engineering.web.desktop.png'))
      assert.equal(checked[1].status, 'error')
      const run = (abort?: AbortController) =>
        withWebRuntime(
          docker,
          prepared,
          files,
          defaultIsolation(),
          async (_browser, origin, fixture) => {
            const context = await fixture.context()
            const page = await context.newPage()
            await page.goto(origin)
            assert.equal(await page.locator('h1').textContent(), '可用')
            assert.equal(await page.locator('p').textContent(), origin)
            assert.equal(
              await page.evaluate(async () => {
                try {
                  await fetch('https://other.pine.invalid/', { mode: 'no-cors' })
                  return true
                } catch {
                  return false
                }
              }),
              false,
            )
            if (abort) {
              abort.abort()
              await new Promise((resolve) => page.once('close', resolve))
            }
            return origin
          },
          abort?.signal,
        )
      const [first, second] = await Promise.all([run(), run()])
      assert.notEqual(first, second)
      await assert.rejects(run(new AbortController()), { name: 'AbortError' })
      const remaining = await docker(['ps', '-aq', '--filter', 'ancestor=' + prepared.image])
      assert.equal(remaining.code, 0)
      assert.equal(remaining.out.trim(), '')
    })
  },
)
