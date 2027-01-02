import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSecureContext, TLSSocket } from 'node:tls'
import { promisify } from 'node:util'
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions } from 'playwright'
import { z } from 'zod'
import type { IsolationPolicy } from '../../../packages/shared/isolation.js'
import type { EngineeringConfig } from '../../../packages/shared/project.js'
import { withContainer, type Docker } from './engineering-docker.js'
import { encodeFiles, type Files } from './engineering-snapshot.js'

// Only the pinned image and its package manager enter this networkless scratch container.
// Nothing supplied by the candidate is ever executed by the host controller.
const build = String.raw`
const fs = require('node:fs'), path = require('node:path'), {spawnSync} = require('node:child_process')
fs.cpSync('/home/node/deps', '/work', {recursive: true, verbatimSymlinks: true})
for (const [name, body] of JSON.parse(fs.readFileSync(0, 'utf8'))) {
  fs.mkdirSync(path.dirname(name), {recursive:true})
  fs.writeFileSync(name, Buffer.from(body, 'base64'), {flag:'wx'})
}
const r = spawnSync(process.argv[1], ['run', 'build'], {stdio:'ignore'})
if (r.status !== 0) process.exit(1)
`

// Only the version adapter is replaced. Each run has a new SQLite store and one-time test tickets.
// This process is untrusted and stays inside the candidate container, including the fixture module.
const startPine = String.raw`
import {writeFileSync} from 'node:fs'
import {createApp} from './dist/apps/server/http/app.js'
import {fixture} from './tests/workspace/fixture.ts'
const app = await createApp({data:'/tmp/studio', web:'/work/dist/web', publicOrigin:process.env.PUBLIC_ORIGIN,
  layerCall:fixture('/tmp').call})
const o = app.offices, workspaceId = o.lobby().workspaces[0].id
const employeeId = o.team(workspaceId)[0].id
o.store.transaction(() => {
  for(let i = 1; i <= 21; i++) o.newTask(workspaceId, {
    title:'全局搜索条目 ' + (i === 21 ? '目标 Mobile' : String(i).padStart(2,'0')),
    details:i === 21 ? '说明包含 MangoDetail 关键词' : '历史分页内容', employeeId
  })
})
writeFileSync('/tmp/fixture.json',JSON.stringify({workspaceId,employeeId,
  tickets:[app.ticket,app.issueEntry(),app.issueEntry(),app.issueEntry()]}),{flag:'wx'})
await app.api.listen({host:process.env.HOST, port:Number(process.env.PORT)})
`

const health = String.raw`
const pine = process.argv[1] === 'pine'
const deadline = Date.now()+12000
setTimeout(()=>process.exit(1),12500)
function check(){
  const req=require('node:http').get({host:'127.0.0.1',port:8765,
    headers:{host:new URL(process.env.PUBLIC_ORIGIN).host},path:pine?'/health/ready':'/'}, res=>{
    if(res.statusCode<200||res.statusCode>=300)process.exit(1)
    if(!pine)process.exit(0)
    let body=''
    res.setEncoding('utf8')
    res.on('data',part=>{body+=part;if(body.length>256)process.exit(1)})
    res.on('end',()=>{
      if(JSON.parse(body).ready!==true)process.exit(1)
      const fs=require('node:fs'), stat=fs.lstatSync('/tmp/fixture.json')
      if(!stat.isFile()||stat.size>2048)process.exit(1)
      fs.writeSync(1,fs.readFileSync('/tmp/fixture.json'))
      process.exit(0)
    })
  })
  req.on('error',()=>{
    if(Date.now()>=deadline) process.exit(1)
    setTimeout(check,150)
  })
}
check()
`

const ticketData = z.strictObject({
  tickets: z
    .array(z.string().regex(/^[\w-]{43}$/))
    .length(4)
    .refine((xs) => new Set(xs).size === 4),
  employeeId: z.string().regex(/^[\w-]{1,100}$/),
  workspaceId: z.string().regex(/^[\w-]{1,100}$/),
})
export type WebFixture = z.infer<typeof ticketData> & {
  context: (options?: BrowserContextOptions) => Promise<BrowserContext>
}

// CONNECT has exactly one target. The hostname is a fresh, non-resolvable capability for
// this run. TLS terminates here and Docker stdin/stdout carries HTTP including event streams.
// Never map a candidate-controlled URL, request header or process output to a host socket.
const tunnel = String.raw`
const s=require('node:net').connect(8765,'127.0.0.1')
s.on('error',()=>process.exit(1))
s.on('close',()=>process.exit())
process.stdin.on('end',()=>s.destroy())
process.stdin.pipe(s).pipe(process.stdout)
`

async function withBrowser<T>(
  docker: Docker,
  id: string,
  origin: string,
  signal: AbortSignal,
  run: (browser: Browser, context: WebFixture['context']) => Promise<T>,
) {
  const home = await mkdtemp(join(tmpdir(), 'pine-web-'))
  const env = { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }
  const proxy = createServer((_req, res) => res.writeHead(403).end())
  const sockets = new Set<Socket>()
  const children = new Set<ReturnType<Docker['stream']>>()
  const limits = new AbortController()
  const stopped = AbortSignal.any([signal, limits.signal])
  const exceeded = () => limits.abort(new Error('候选浏览器超过验收资源限制。'))
  let browser: Browser | undefined
  try {
    const host = new URL(origin).hostname
    const cert = join(home, 'cert.pem'),
      key = join(home, 'key.pem')
    await promisify(execFile)(
      'openssl',
      [
        'req',
        '-new',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=' + host,
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { env, cwd: home, signal, timeout: 5000 },
    )
    const secureContext = createSecureContext({ cert: await readFile(cert), key: await readFile(key) })
    proxy.maxConnections = 24
    proxy.on('connection', (socket) => {
      sockets.add(socket)
      socket.on('error', () => socket.destroy())
      socket.on('close', () => sockets.delete(socket))
    })
    let bytes = 0
    proxy.on('connect', (req, socket, head) => {
      if (stopped.aborted || req.url !== host + ':443' || children.size >= 20) {
        socket.destroy()
        return
      }
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) socket.unshift(head)
      const client = new TLSSocket(socket, { isServer: true, secureContext })
      const proc = docker.stream(['exec', '-i', id, '/usr/local/bin/node', '-e', tunnel])
      children.add(proc)
      const stop = () => client.destroy()
      proc.on('error', stop)
      proc.stdin.on('error', stop)
      proc.stdout.on('error', stop)
      proc.on('close', () => {
        children.delete(proc)
        client.destroy()
      })
      client.on('error', stop)
      client.on('close', () => proc.kill())
      proc.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > 64 * 1024 * 1024) {
          exceeded()
          stop()
        }
      })
      client.pipe(proc.stdin)
      proc.stdout.pipe(client)
    })
    proxy.listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    const address = proxy.address()
    if (!address || typeof address === 'string') throw new Error('验收代理不可用。')
    signal.throwIfAborted()
    browser = await chromium.launch({
      chromiumSandbox: true,
      headless: true,
      env,
      timeout: 12000,
      proxy: { server: 'http://127.0.0.1:' + address.port, bypass: '<-loopback>' },
      args: [
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--disable-background-networking',
        '--disable-quic',
        '--disable-preconnect',
        '--disable-sync',
        '--disable-component-update',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
    })
    signal.throwIfAborted()
    const context: WebFixture['context'] = async (options = {}) => {
      stopped.throwIfAborted()
      const c = await browser!.newContext({
        ...options,
        serviceWorkers: 'block',
        acceptDownloads: false,
        ignoreHTTPSErrors: true,
        proxy: undefined,
      })
      c.setDefaultTimeout(6000)
      c.on('page', (page) => {
        if (c.pages().length > 1) {
          exceeded()
          void page.close().catch(() => {})
        }
      })
      await c.routeWebSocket('**/*', (socket) => socket.close())
      await c.addInitScript(() => {
        for (const key of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport'])
          Object.defineProperty(window, key, { value: undefined, configurable: false })
      })
      let count = 0
      await c.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (++count > 600) exceeded()
        if (stopped.aborted || url.origin !== origin || url.username || url.password)
          await route.abort('blockedbyclient').catch(() => {})
        else await route.continue().catch(() => {})
      })
      return c
    }
    const cancelled = new Promise<never>((_, reject) =>
      stopped.addEventListener('abort', () => reject(stopped.reason), { once: true }),
    )
    return await Promise.race([run(browser, context), cancelled])
  } finally {
    const closed = proxy.listening ? once(proxy, 'close') : undefined
    proxy.close()
    for (const sock of sockets) sock.destroy()
    for (const child of children) child.kill()
    await closed
    try {
      await browser?.close()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
}

export async function withWebRuntime<T>(
  docker: Docker,
  config: EngineeringConfig,
  files: Files,
  policy: IsolationPolicy,
  run: (browser: Browser, origin: string, fixture: WebFixture) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(policy.timeoutSec * 1000)
  const stop = signal ? AbortSignal.any([timeout, signal]) : timeout
  const origin = 'https://pine-' + randomUUID() + '.invalid'
  if (!config.web) throw new Error('缺少浏览器验收配置。')
  const pine = config.web.app === 'pineoffice'
  const manager = files.has('pnpm-lock.yaml')
    ? '/home/node/pm/node_modules/.bin/pnpm'
    : '/usr/local/bin/npm'
  const node = '/usr/local/bin/node'
  const flags = [
    '--network=none',
    '--read-only',
    '--memory=' + policy.memoryMB + 'm',
    '--memory-swap=' + policy.memoryMB + 'm',
    '--cpus=' + policy.cpus,
    '--tmpfs=/work:rw,nodev,nosuid,exec,size=' + policy.workMB + 'm,uid=1000,gid=1000,mode=0700',
    '--workdir=/work',
    '--env=HOST=127.0.0.1',
    '--env=PORT=8765',
    '--env=PUBLIC_ORIGIN=' + origin,
    '--env=CI=true',
    '--env=PATH=/home/node/pm/node_modules/.bin:/usr/local/bin:/usr/bin:/bin',
    '--env=pnpm_config_verify_deps_before_run=false',
    '--env=pnpm_config_pm_on_fail=ignore',
    '--env=pnpm_config_offline=true',
    '--env=npm_config_offline=true',
    '--env=npm_config_audit=false',
    config.image,
    '-k',
    '1',
    String(policy.timeoutSec),
    node,
    '-e',
    'setInterval(()=>{},10000)',
  ]
  return withContainer(
    docker,
    flags,
    async (id) => {
      const execute = async (args: string[], input?: string) => {
        const result = await docker(args, { input, signal: stop, ms: policy.timeoutSec * 1000 })
        stop.throwIfAborted()
        if (result.code !== 0) throw new Error('候选服务未能构建、启动或通过健康检查。')
        return result.out
      }
      await execute(['start', id])
      await execute(
        ['exec', '-i', id, node, '--input-type=commonjs', '-e', build, manager],
        JSON.stringify(encodeFiles(files, false)),
      )
      const command = pine
        ? [node, '--import', 'tsx', '--input-type=module', '-e', startPine]
        : [manager, 'run', 'start']
      await execute(['exec', '-d', id, ...command])
      const probe = () =>
        execute(['exec', id, node, '--input-type=commonjs', '-e', health, pine ? 'pine' : 'app'])
      const ready = await probe()
      const data = pine
        ? ticketData.parse(JSON.parse(ready))
        : { tickets: [], workspaceId: '', employeeId: '' }
      const value = await withBrowser(docker, id, origin, stop, (browser, context) =>
        run(browser, origin, { ...data, context }),
      )
      if ((await probe()) !== ready) throw new Error('候选运行实例在验收期间改变。')
      return value
    },
    stop,
  )
}
