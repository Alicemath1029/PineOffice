import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:https'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../apps/server/http/app.js'

// Test-only TLS termination on a random loopback port. The same origin/Host,
// cookies and streaming responses go through the real application's hooks.
export async function httpsStudio(config: Parameters<typeof createApp>[0]) {
  const root = mkdtempSync(join(tmpdir(), 'pine-browser-tls-'))
  const key = join(root, 'key.pem'),
    cert = join(root, 'cert.pem')
  let upstream = ''
  try {
    execFileSync(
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
        '/CN=127.0.0.1',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    )
    const proxy = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      if (!upstream) return res.writeHead(503).end()
      const call = request(
        upstream,
        { method: req.method, path: req.url, headers: req.headers },
        (reply) => {
          res.writeHead(reply.statusCode!, reply.headers)
          reply.pipe(res)
          reply.on('error', () => res.destroy())
        },
      )
      call.on('error', () => res.destroy())
      res.on('close', () => call.destroy())
      req.pipe(call)
    })
    proxy.listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    const address = proxy.address()
    if (!address || typeof address === 'string') throw Error('测试端口未就绪')
    const origin = 'https://127.0.0.1:' + address.port
    let app: Awaited<ReturnType<typeof createApp>> | undefined
    async function close() {
      const done = once(proxy, 'close')
      proxy.close()
      proxy.closeAllConnections()
      await app?.api.close()
      await done
    }
    try {
      app = await createApp({ ...config, publicOrigin: origin })
      upstream = await app.api.listen({ host: '127.0.0.1', port: 0 })
      return { ...app, origin, close }
    } catch (e) {
      await close()
      throw e
    }
  } finally {
    rmSync(root, { recursive: true })
  }
}
