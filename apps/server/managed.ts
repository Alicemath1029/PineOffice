import { realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { layerCLI } from './workspace/layer-cli.js'
import { createApp } from './http/app.js'
import { ensure } from './store/index.js'

const command = z.strictObject({
  id: z.uuid(),
  op: z.enum(['status', 'drain', 'resume', 'stop', 'renew']),
})

async function main() {
  process.umask(0o077)
  const data = process.argv[2]
  ensure(
    process.send &&
      process.connected &&
      process.argv.length === 3 &&
      isAbsolute(data) &&
      realpathSync(data) === data,
    '受管模式需要独立控制器和专用数据目录。',
  )
  const web = fileURLToPath(new URL('../../web/', import.meta.url))
  const { api, ticket, managed, renewManagedSession } = await createApp({ data, web, managed: true })
  ensure(managed && renewManagedSession, '受管模式未启用。')
  let closing = false
  const close = async () => {
    if (closing) return
    closing = true
    managed.drain()
    try {
      await api.close()
    } catch {
      process.exitCode = 1
    } finally {
      if (process.connected) process.disconnect?.()
    }
  }
  const send = (message: object) => {
    process.send!(message, (error: Error | null) => {
      if (error) void close()
    })
  }
  process.once('disconnect', close)
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  try {
    if (!process.connected) return await close()
    // A database lease alone cannot account for a mount whose CLI response
    // was lost. Fail closed on pagination, omitted entries or any live mount.
    const empty = z.array(z.unknown()).length(0)
    const layer = layerCLI(join(data, 'layerfs'))
    z.object({ items: empty, next_cursor: z.null(), not_listed: empty }).parse(
      await layer('workspace', 'list', '--detail'),
    )
    if (closing || !process.connected) return await close()
    await api.listen({ host: '127.0.0.1', port: 0 })
    if (closing || !process.connected) return await close()
    const address = api.server.address()
    ensure(address && typeof address !== 'string', '受管监听失败。')
    process.on('message', (raw) => {
      if (closing || !process.connected) return
      const input = command.safeParse(raw)
      if (!input.success) return
      const { id, op } = input.data
      let status
      try {
        if (op === 'renew') {
          send({ id, ok: true, session: renewManagedSession() })
          return
        }
        if (op === 'drain') managed.drain()
        if (op === 'resume') managed.resume()
        status = managed.status()
        if (op === 'stop') ensure(status.draining && status.active === 0, '实例未排空。')
      } catch {
        send({ id, ok: false })
        return
      }
      send({ id, ok: true, status })
      if (op === 'stop') void close()
    })
    send({ type: 'ready', port: address.port, ticket })
  } catch (error) {
    await close()
    throw error
  }
}

main().catch(() => {
  console.error('受管演练启动失败，请核对专用目录、数据版本、控制通道和 LayerFS。')
  process.exitCode = 1
  if (process.connected) process.disconnect?.()
})
