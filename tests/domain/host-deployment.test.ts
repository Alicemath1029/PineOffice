import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import type { RequestOptions } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'

const host = new URL('../../deploy/host/', import.meta.url)
const { settings, privateDirectory, ready } = await import(new URL('host.mjs', host).href)
const example = readFileSync(new URL('pine-office.env.example', host), 'utf8')
const origin = 'https://pine.example.com'

test('宿主部署 · 固定 HTTPS 入口、单写者与默认离线', () => {
  const { env, args, roots } = settings(example)
  assert.equal(env.PINE_PUBLIC_ORIGIN, origin)
  assert.equal(env.PINE_ENTRY_SOCKET, '/run/pine-office/entry.sock')
  assert.equal(env.PINE_CONTAINER, '0')
  assert.equal(env.PINE_REMOTE_MODELS, '0')
  assert.deepEqual(roots, [])
  assert.deepEqual(args, [
    '--storage',
    'layerfs',
    '--port',
    '4173',
    '--data',
    '/var/lib/pine-office/studio',
    '--offline',
  ])
  const unit = readFileSync(new URL('pine-office.service', host), 'utf8')
  for (const line of [
    'User=pine-office',
    'Group=pine-office',
    'UMask=0077',
    'RuntimeDirectory=pine-office',
    'RuntimeDirectoryMode=0700',
    'IPAddressDeny=any',
    'IPAddressAllow=localhost',
    'KillMode=mixed',
    'SendSIGKILL=no',
    'Restart=no',
  ])
    assert.ok(unit.split('\n').includes(line))
  assert.deepEqual(unit.match(/^ExecStart=.*$/gm), [
    'ExecStart=/usr/bin/node /opt/pine-office/deploy/host/host.mjs serve',
  ])
  const caddy = readFileSync(new URL('Caddyfile', host), 'utf8')
  assert.deepEqual(caddy.match(/^\S.*\{$/gm), [origin + ' {'])
  assert.deepEqual(caddy.match(/^\s*reverse_proxy.*$/gm), ['\treverse_proxy 127.0.0.1:4173'])
  assert.match(caddy, /admin off/)
  assert.doesNotMatch(caddy, /header_up|lb_retries|lb_try_duration|0\.0\.0\.0/)
  for (const value of [
    'http://pine.example.com',
    'https://*.example.com',
    'https://127.0.0.1',
    'https://name@pine.example.com',
    origin + ':8443',
    origin + '/',
    origin + '#entry=x',
  ])
    assert.throws(() => settings(example.replace(origin, value)))
})

test('宿主部署 · 只接受指定目录的逐项授权和显式模型开关', () => {
  const read = '/srv/pine-office/imports/review'
  const write = '/srv/pine-office/imports/shop demo'
  const config = example.replace('PINE_REMOTE_MODELS=0', '')
  assert.ok(settings(config).args.includes('--offline'))
  const approved = settings(config + '\nPINE_REMOTE_MODELS=1\nPINE_REPO=' + read + '\nPINE_WRITE=' + write)
  assert.equal(approved.env.PINE_REMOTE_MODELS, '1')
  assert.ok(!approved.args.includes('--offline'))
  assert.deepEqual(approved.args.slice(-4), ['--repo', read, '--write', write])
  for (const extra of [
    'PINE_REMOTE_MODELS=1',
    'PINE_CONTAINER=1',
    'PINE_STORAGE=git',
    'NODE_OPTIONS=--inspect',
    'PINE_HOST=*',
    'PINE_REPO=.',
    'PINE_REPO=/',
    'PINE_WRITE=/var/lib/pine-office/studio',
    'PINE_WRITE=/run/pine-office',
    'PINE_REPO=' + read + '/..',
    'PINE_REPO=' + read + '/child',
    'PINE_REPO=' + read + '\nPINE_WRITE=' + read,
  ])
    assert.throws(() => settings(example + '\n' + extra))
  assert.throws(() => settings(config + '\nPINE_REMOTE_MODELS=yes'))
  assert.throws(() => settings(example.replace('/run/pine-office/entry.sock', 'entry.sock')))
  assert.throws(() => settings(example.replace('/opt/layerfs-v2.0.1/bin/layerfs', '../bin/layerfs')))
})

test('宿主部署 · 拒绝宽松权限和链接目录', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pine-host-')))
  t.after(() => rmSync(base, { recursive: true }))
  const runtime = join(base, 'run')
  mkdirSync(runtime, { mode: 0o700 })
  privateDirectory(runtime)
  const alias = join(base, 'alias')
  symlinkSync(base, alias)
  assert.throws(() => privateDirectory(alias))
  assert.throws(() => privateDirectory(join(alias, 'run')))
  chmodSync(runtime, 0o750)
  assert.throws(() => privateDirectory(runtime))
})

test('宿主部署 · 仅向回环发送无凭据就绪探测，拒绝异常响应', async () => {
  const probe = (statusCode: number, body: string) =>
    ready(origin, (options: RequestOptions, respond: (response: Readable) => void) => {
      assert.equal(options.hostname, '127.0.0.1')
      assert.equal(options.port, 4173)
      assert.equal(options.path, '/health/ready')
      assert.deepEqual(options.headers, { Host: 'pine.example.com' })
      assert.ok(options.signal)
      respond(Object.assign(Readable.from([body]), { statusCode }))
      return new EventEmitter()
    })
  await probe(200, '{"ready":true}')
  for (const [code, body] of [
    [503, '{"ready":true}'],
    [302, '{"ready":true}'],
    [200, '{"ready":false}'],
    [200, '<html>'],
    [200, ' '.repeat(512) + '{"ready":true}'],
  ] as const)
    await assert.rejects(probe(code, body), /未就绪/)
})
