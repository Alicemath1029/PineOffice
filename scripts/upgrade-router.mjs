// Test-host data plane only. Control operations are never addressable over HTTP.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'

const path = '/api/workspaces'
const pageURL = /^\/api\/workspaces\?offset=(0|[1-9]\d{0,14})$/
const pageSize = 100
export const legacyLobbyLimit = 4 * 1024 * 1024
const deadline = 5_000
const maxBody = 2048
const jsonType = /^application\/json(?:;\s*charset=utf-8)?$/i
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

function upstreamSession({ cookie, csrf }) {
  if (
    typeof cookie !== 'string' ||
    !/^[\w-]{1,128}=[\w-]{1,256}$/.test(cookie) ||
    typeof csrf !== 'string' ||
    !/^[\w-]{1,256}$/.test(csrf)
  )
    throw new Error('无效的受管实例。')
  return { cookie, csrf }
}

function destination(target, self) {
  const { origin, withSession } = target
  const port = typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(origin)
  if (!port || +port[1] < 1024 || +port[1] > 65535 || origin === self) throw new Error('无效的受管实例。')
  if (typeof withSession === 'function') return { origin, withSession, paged: target.paged === true }
  const fixed = upstreamSession(target)
  return { origin, withSession: (send) => send(fixed) }
}

function authorized(req, expected) {
  const h = req.headersDistinct
  const actual = Buffer.from(req.headers.authorization ?? '')
  return (
    h.host?.length === 1 &&
    h.host[0] === '127.0.0.1:' + req.socket.localPort &&
    !h.origin &&
    !h.referer &&
    !h.cookie &&
    !h['sec-fetch-site'] &&
    h.authorization?.length === 1 &&
    actual.length === expected.length &&
    timingSafeEqual(actual, expected)
  )
}

async function readJSON(stream, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > limit) throw new Error('JSON 过长。')
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

// An admitted write can only create an empty test office. Never pass through
// arbitrary request bytes, client headers, directory grants or control commands.
async function creation(req) {
  const timer = setTimeout(() => req.destroy(), deadline)
  try {
    const value = await readJSON(req, maxBody)
    if (!value || Object.keys(value).some((k) => !['commandId', 'name', 'roots'].includes(k))) return
    const { commandId, name, roots = [] } = value
    if (
      typeof commandId !== 'string' ||
      !uuid.test(commandId) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.trim().length > 32 ||
      /[\x00-\x1f\x7f]/.test(name) ||
      !Array.isArray(roots) ||
      roots.length
    )
      return
    return JSON.stringify({ commandId, name: name.trim(), roots: [] })
  } catch {
    return
  } finally {
    clearTimeout(timer)
  }
}

function publicResult(data, write, session, offset) {
  let result
  if (write) {
    if (typeof data.id !== 'string' || !uuid.test(data.id)) throw new Error('创建回执无效。')
    result = { id: data.id }
  } else {
    if (
      data.storage !== 'layerfs' ||
      data.readOnly !== false ||
      data.codex !== false ||
      data.picker !== false ||
      !Array.isArray(data.providers) ||
      data.providers.length ||
      !Array.isArray(data.workspaces)
    )
      throw new Error('受管实例状态异常。')
    const legacy = !('total' in data)
    if (session.paged && legacy) throw new Error('受管分页回执缺失。')
    const total = legacy ? data.workspaces.length : data.total
    const rows = legacy ? data.workspaces.slice(offset, offset + pageSize) : data.workspaces
    const next = offset + rows.length
    const nextOffset = next < total ? next : null
    if (
      !Number.isSafeInteger(total) ||
      total < 1 ||
      rows.length !== Math.min(pageSize, Math.max(0, total - offset)) ||
      (!legacy && data.nextOffset !== nextOffset)
    )
      throw new Error('实例分页异常。')
    const workspaces = rows.map(({ id, name, status, version, createdAt, open, pending }) => {
      if (
        typeof id !== 'string' ||
        !uuid.test(id) ||
        typeof name !== 'string' ||
        name.length > 32 ||
        !['active', 'paused', 'archived'].includes(status) ||
        ![version, createdAt, open, pending].every((n) => Number.isSafeInteger(n) && n >= 0)
      )
        throw new Error('实例数据异常。')
      return { id, name, status, version, createdAt, open, pending }
    })
    result = {
      storage: data.storage,
      workspaces,
      ...(legacy && !offset && !nextOffset ? {} : { total, nextOffset }),
      available: [],
      providers: [],
      picker: false,
      codex: false,
      readOnly: false,
    }
  }
  const body = JSON.stringify(result)
  if (
    [session.cookie.split('=')[1], session.csrf].some(
      (secret) => secret.length >= 12 && body.includes(secret),
    )
  )
    throw new Error('实例返回凭据。')
  return body
}

async function upstream(target, body, offset) {
  const headers = { origin: target.origin, cookie: target.cookie }
  if (body) {
    headers['content-type'] = 'application/json'
    headers['content-length'] = Buffer.byteLength(body)
    headers['x-pine-csrf'] = target.csrf
  }
  // A fresh direct socket per request. Never follow redirects, consult proxy
  // settings, retry a lost write or substitute the other instance on error.
  const req = request(target.origin + path + (offset ? '?offset=' + offset : ''), {
    method: body ? 'POST' : 'GET',
    headers,
    agent: false,
    maxHeaderSize: 8192,
    signal: AbortSignal.timeout(deadline),
  })
  const res = await new Promise((resolve, reject) => {
    req.once('response', resolve)
    req.once('error', reject)
    // On 101 the HTTP parser detaches. Reject explicitly so pause() still finishes.
    req.once('upgrade', (_, socket) => {
      socket.destroy()
      reject(new Error('禁止协议切换。'))
    })
    req.end(body)
  })
  try {
    const status = res.statusCode
    if (status >= 400 && status < 500) return { status }
    if (status !== 200 || !jsonType.test(res.headers['content-type'] ?? ''))
      throw new Error('上游响应异常。')
    const limit = body || target.paged ? 512 * 1024 : legacyLobbyLimit
    return { status, body: publicResult(await readJSON(res, limit), !!body, target, offset) }
  } finally {
    res.destroy()
  }
}

function reply(res, status, body = '{}') {
  if (res.destroyed) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    connection: 'close',
  })
  res.end(body)
}

export async function openRouter(writes) {
  const token = randomBytes(32).toString('base64url')
  const auth = Buffer.from('Bearer ' + token)
  let active = 0,
    requests = 0,
    uncertain = 0,
    failed = 0
  let current, closing, drain
  // A slow partial request admitted by the old listener cannot be completed
  // against a new generation, even when both generations use the same port.
  const accepted = new WeakMap()
  async function serve(req, res) {
    if (!authorized(req, auth)) return reply(res, 403)
    const page = req.method === 'GET' && pageURL.exec(req.url)
    if ((!page && req.url !== path) || !['GET', 'POST'].includes(req.method)) return reply(res, 404)
    const offset = page ? Number(page[1]) : 0
    const target = current
    if (!target || accepted.get(req.socket) !== target) return reply(res, 503)
    if (active >= 16) return reply(res, 429)
    const headers = req.headers
    const write = req.method === 'POST'
    if (headers['transfer-encoding'] || headers['content-encoding']) return reply(res, 400)
    const size = Number(headers['content-length'] ?? 0)
    if (size > maxBody) return reply(res, 413)
    if (
      write &&
      (req.headersDistinct['content-type']?.length !== 1 || !jsonType.test(headers['content-type']))
    )
      return reply(res, 415)
    if (write !== !!size) return reply(res, 400)
    active++
    try {
      const body = write ? await creation(req) : undefined
      if (write && !body) return reply(res, 400)
      const result = await target.withSession(async (session) => {
        // Admission can precede a slow request body or a shared IPC renewal.
        // Check the generation again immediately before the durable intent.
        if (current !== target) return { status: 503 }
        const auth = upstreamSession(session)
        const intent = write && writes?.beginWrite(JSON.parse(body), target.generation)
        if (write && writes && !intent) return { status: 409 }
        requests++
        try {
          const result = await upstream(
            { origin: target.origin, paged: target.paged, ...auth },
            body,
            offset,
          )
          if (intent) writes.finishWrite(intent, result)
          return result
        } catch (error) {
          if (write) {
            // Close admission before releasing this promise to a waiting renewal.
            uncertain++
            current = undefined
          }
          throw error
        }
      })
      reply(res, result.status, result.body)
    } catch {
      failed++
      reply(res, 502)
    } finally {
      if (--active === 0 && drain) {
        drain.resolve()
        drain = undefined
      }
    }
  }
  const server = createServer(
    {
      maxHeaderSize: 8192,
      headersTimeout: deadline,
      requestTimeout: deadline,
      connectionsCheckingInterval: 500,
    },
    serve,
  )
  server.maxConnections = 64
  server.on('connection', (socket) => accepted.set(socket, current))
  server.on('checkContinue', (_, res) => reply(res, 417))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  function pause() {
    current = undefined
    if (!active) return Promise.resolve()
    drain ??= Promise.withResolvers()
    return drain.promise
  }
  function close() {
    return (closing ??= (async () => {
      await pause()
      const done = new Promise((resolve) => server.close(resolve))
      server.closeAllConnections()
      await done
    })())
  }
  const router = {
    origin,
    pause,
    close,
    route(target, generation) {
      if (closing || current || active) throw new Error('入口已关闭或尚未排空。')
      current = { ...destination(target, origin), generation }
      uncertain = 0
    },
    uncertainWrites: () => uncertain,
    metrics: () => ({ active, requests, failed }),
  }
  // Prevent the client capability from appearing in ordinary status snapshots.
  return Object.defineProperty(router, 'token', { value: token })
}
