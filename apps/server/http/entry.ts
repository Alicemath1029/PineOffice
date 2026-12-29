// The operator channel is a local Unix socket. Its containing directory must
// be private to the service user. No HTTP handler can issue owner entries.
import { once } from 'node:events'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { createConnection, createServer, type Socket } from 'node:net'
import { dirname, resolve, sep } from 'node:path'
import { projectPath } from '../store-path.js'
import { ensure } from '../store/index.js'

const request = 'pine-entry-v1\n'
function privateDirectory(path: string, create: boolean) {
  const dir = dirname(path)
  ensure(
    path === resolve(path) && dir !== sep && !path.includes('\0') && Buffer.byteLength(path) < 100,
    '请指定较短的绝对入口套接字路径。',
  )
  if (create && !lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 })
  const stat = lstatSync(dir)
  ensure(
    realpathSync(dir) === dir &&
      stat.isDirectory() &&
      stat.uid === process.getuid?.() &&
      (stat.mode & 0o777) === 0o700,
    '入口目录须由服务账号独占，权限为 700，不能使用链接。',
  )
}

export function prepareEntry(path: string, data: string, roots: string[]) {
  const dir = dirname(path)
  ensure(projectPath(dir) === dir, '入口路径不允许链接。')
  for (const source of [data, ...roots]) {
    const root = projectPath(source)
    ensure(
      root !== dir && !dir.startsWith(root + sep) && !root.startsWith(dir + sep),
      '请将入口目录与数据和项目分开。',
    )
  }
  privateDirectory(path, true)
  ensure(!lstatSync(path, { throwIfNoEntry: false }), '入口路径已占用。请核实旧服务已停止并检查运行目录。')
}

export async function listenEntry(path: string, issue: () => string) {
  const clients = new Set<Socket>()
  const server = createServer((socket) => {
    clients.add(socket)
    socket.once('close', () => clients.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(3000, () => socket.destroy())
    let data = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      data += chunk
      if (!request.startsWith(data)) socket.destroy()
      else if (data === request) {
        socket.pause()
        try {
          socket.end(issue() + '\n')
        } catch {
          socket.destroy()
        }
      }
    })
  })
  server.maxConnections = 8
  server.listen(path)
  await once(server, 'listening')
  return async () => {
    for (const client of clients) client.destroy()
    await new Promise<void>((done) => server.close(() => done()))
  }
}

export async function requestEntry(path: string, origin?: string) {
  privateDirectory(path, false)
  const stat = lstatSync(path)
  ensure(
    stat.isSocket() && stat.uid === process.getuid?.() && !(stat.mode & 0o077),
    '入口套接字与服务账号不符。',
  )
  const socket = createConnection(path)
  socket.setTimeout(4000, () => socket.destroy(new Error('等待入口超时。')))
  try {
    socket.write(request)
    let text = ''
    for await (const chunk of socket) {
      text += chunk
      ensure(text.length <= 2048, '入口响应过长。')
    }
    const line = text.trim()
    const url = URL.parse(line)
    ensure(
      url &&
        url.protocol === 'https:' &&
        (!origin || origin === url.origin) &&
        line === url.origin + '/' + url.hash &&
        /^#entry=[A-Za-z0-9_-]{43}$/.test(url.hash),
      '未能取得入口，请检查服务状态和站点地址。',
    )
    return line
  } finally {
    socket.destroy()
  }
}
