import fastify, { type FastifyRequest, type FastifyReply } from 'fastify'
import { preflight } from '../store-path.js'
import { registerWeb } from './web.js'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import * as contract from '../../../packages/shared/index.js'
import { Store, Problem, ensure, eventSql } from '../store/index.js'
import { Offices, type Grant } from '../domain/offices.js'
import { Scheduler } from '../domain/scheduler.js'
import { Control } from '../domain/control.js'
import type { startCodex } from '../codex/index.js'

const secret = () => randomBytes(32).toString('base64url')
const space = '/api/workspaces/:workspaceId'
const params = (q: FastifyRequest) =>
  z.object({ workspaceId: contract.identifier, id: contract.identifier.optional() }).parse(q.params)
const sessionAge = 12 * 60 * 60 * 1000
const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; base-uri 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; img-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; worker-src 'self' blob:",
}
interface Config {
  data: string
  web?: string
  grants?: Grant[]
  codex?: boolean
  start?: typeof startCodex
}
export async function createApp(config: Config) {
  preflight(config.data, config.grants ?? [])
  const db = new Store(config.data)
  const offices = new Offices(db, !!config.codex && !db.readOnly)
  const queue = new Scheduler(offices, new Control(db, config.start))
  const api = fastify({
    bodyLimit: 48 * 1024,
    requestTimeout: 20_000,
    connectionTimeout: 30_000,
    logger: false,
    exposeHeadRoutes: false,
    forceCloseConnections: 'idle',
  })
  let ticket = secret()
  const expires = Date.now() + 10 * 60 * 1000
  const sessions = new Map<string, { csrf: string; expires: number }>()
  const streams = new Set<() => void>()
  const cookieName = 'pine_' + secret().slice(0, 12)
  const session = (q: FastifyRequest) => {
    const raw = q.headers.cookie
      ?.split(/;\s*/)
      .find((i) => i.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1)
    const value = raw ? sessions.get(raw) : undefined
    ensure(value && value.expires > Date.now(), '请使用启动终端给出的本机入口重新连接。', 401)
    return value
  }
  api.setErrorHandler((error: unknown, _q, reply) => {
    if (error instanceof Problem) return reply.code(error.status).send({ message: error.message })
    if (error instanceof z.ZodError)
      return reply.code(400).send({ message: '请求参数无效，请检查必填内容、长度和编号。' })
    const status = (error as { statusCode?: number })?.statusCode
    if (status && status >= 400 && status < 500)
      return reply.code(status).send({ message: status === 413 ? '请求内容过长。' : '请求格式不正确。' })
    return reply.code(500).send({ message: '操作未完成。请核对文件完整性、磁盘空间及服务运行状态。' })
  })
  api.setNotFoundHandler((_q, res) => res.code(404).send({ message: '未找到该资源。' }))
  api.addHook('onRequest', async (q, res) => {
    res.headers(headers).header('Cache-Control', 'no-store')
    const host = '127.0.0.1:' + q.raw.socket.localPort
    ensure(q.headers.host === host, '仅限本机访问。', 403)
    const mutating = q.method !== 'GET' && q.method !== 'HEAD'
    ensure((!mutating && !q.headers.origin) || q.headers.origin === 'http://' + host, '访问来源无效。', 403)
    ensure(
      !q.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(q.headers['sec-fetch-site']),
      '拒绝跨站访问。',
      403,
    )
    const path = q.routeOptions.url ?? ''
    if (!path.startsWith('/api/')) return
    if (mutating)
      ensure(q.headers['content-type']?.split(';')[0] === 'application/json', '请使用 JSON。', 415)
    if (path === '/api/session' && q.method === 'POST') return
    const auth = session(q)
    ensure(!mutating || !db.readOnly, '数据库升级未完成。当前仅可查看记录。', 503)
    ensure(!mutating || q.headers['x-pine-csrf'] === auth.csrf, '请求凭据已失效。', 403)
  })
  api.post('/api/session', async (q, res) => {
    const value = z.strictObject({ ticket: z.string().min(24) }).parse(q.body)
    ensure(
      ticket && value.ticket === ticket && Date.now() < expires,
      '本机入口已使用或已过期，请重新启动服务。',
      401,
    )
    ticket = ''
    const key = secret(),
      csrf = secret()
    sessions.set(key, { csrf, expires: Date.now() + sessionAge })
    res.header(
      'Set-Cookie',
      cookieName + '=' + key + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + sessionAge / 1000,
    )
    return { csrf }
  })
  api.get('/api/session', async (q) => ({ csrf: session(q).csrf }))
  api.get('/api/workspaces', async () => offices.lobby())
  api.get(space + '/state', async (q) => offices.snapshot(params(q).workspaceId))
  api.get(space + '/roots/:id', async (q) => {
    const { workspaceId: w, id } = params(q)
    const { info } = await offices.inspect(w, id!, false)
    return { base: info.base, dirty: info.dirty }
  })
  api.post('/api/workspaces', async (q) => {
    const body = contract.createOffice.parse(q.body)
    return db.command(undefined, 'create', body, () => offices.create(body.name, body.roots)).data
  })
  function command<T extends { commandId: string }>(
    method: 'PATCH' | 'POST',
    path: string,
    schema: z.ZodType<T>,
    fn: (w: string, id: string, body: T) => { id: string },
    code = 200,
  ) {
    api.route({
      method,
      url: space + path,
      handler: async (q, res) => {
        const { workspaceId: w, id = '' } = params(q)
        const input = schema.parse(q.body)
        const result = db.command(w, path + '/' + id, input, () => fn(w, id, input))
        queue.kick()
        res.code(code)
        return result.data
      },
    })
  }
  command('PATCH', '', contract.updateOffice, (w, _, b) => offices.manage(w, b.expectedVersion, b.status))
  command('POST', '/roots', contract.mountRoot, (w, _, b) => offices.mount(w, b.rootId, b.expectedVersion))
  command('POST', '/employees', contract.hire, (w, _, b) =>
    offices.hire(w, b.name, b.role, b.expectedVersion),
  )
  command('POST', '/notes', contract.createNote, (w, _, b) => offices.memory.create(w, b))
  command('POST', '/notes/:id/update', contract.updateNote, (w, id, b) => offices.memory.update(w, id, b))
  command('POST', '/notes/:id/delete', contract.deleteNote, (w, id, b) => offices.memory.remove(w, id, b))
  command('POST', '/tasks', contract.newTask, (w, _, b) => offices.newTask(w, b), 201)
  command('POST', '/tasks/:id/runs', contract.dispatch, (w, id, b) => queue.dispatch(w, id, b), 202)
  command('POST', '/tasks/:id/decision', contract.feedback, (w, id, b) => queue.vault.decision(w, id, b))
  api.post(space + '/runs/:id/interrupt', async (q, res) => {
    const { workspaceId: w, id } = params(q)
    res.code(202)
    return queue.interrupt(w, id!, contract.interrupt.parse(q.body))
  })
  api.post(space + '/runs/:id/steer', async (q) => {
    const { workspaceId: w, id } = params(q)
    return queue.control.steer(w, id!, contract.steer.parse(q.body))
  })
  api.post(space + '/runs/:id/resolve', async (q) => {
    const { workspaceId: w, id } = params(q)
    return queue.resolve(w, id!, contract.resolveUnknown.parse(q.body))
  })
  api.post(space + '/approvals/:id/decision', async (q) => {
    const { workspaceId: w, id } = params(q)
    return queue.control.decide(w, id!, contract.decide.parse(q.body))
  })
  api.get(space + '/artifacts/:id', async (q, res) => {
    const { workspaceId: w, id } = params(q)
    const { bytes, kind, version } = queue.vault.get(w, id!)
    const image = kind.startsWith('screenshot.')
    const filename = kind === 'patch' ? 'changes-' + version + '.patch' : 'report-' + version + '.txt'
    res.header('Content-Disposition', image ? 'inline' : 'attachment; filename="' + filename + '"')
    res.header('Content-Security-Policy', "default-src 'none'; sandbox")
    return res.type(image ? 'image/png' : 'text/plain; charset=utf-8').send(bytes)
  })
  const events = (q: FastifyRequest, res: FastifyReply) => {
    const w = params(q).workspaceId
    db.office(w)
    const auth = session(q)
    ensure(streams.size < 32, '本机窗口过多，请关闭部分页面。', 429)
    const after = z.coerce
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .parse(q.headers['last-event-id'] ?? (q.query as { after?: string }).after ?? 0)
    const recent = db.all<contract.OfficeEvent>(
      eventSql + ' WHERE workspace_id=? AND seq>? ORDER BY seq LIMIT 2001',
      w,
      after,
    )
    const latest = db.one<{ last: number }>(
      'SELECT coalesce(max(seq),0) last FROM events WHERE workspace_id=?',
      w,
    )!.last
    res.hijack()
    const out = res.raw
    out.writeHead(200, {
      ...headers,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    })
    out.socket?.setTimeout(0)
    const done = () => {
      streams.delete(done)
      db.listeners.delete(send)
      clearInterval(timer)
      if (!out.destroyed) out.end()
    }
    const push = (chunk: string) => {
      if (out.destroyed || out.writableLength > 2 * 1024 * 1024 || Date.now() > auth.expires) {
        done()
        return false
      }
      out.write(chunk)
      return true
    }
    const send = (e: contract.OfficeEvent) => {
      if (e.workspaceId === w) push('id: ' + e.seq + '\nevent: change\ndata: ' + JSON.stringify(e) + '\n\n')
    }
    const timer = setInterval(() => push(': ping\n\n'), 12_000)
    out.once('close', done)
    streams.add(done)
    db.listeners.add(send)
    push('retry: 1500\n\n')
    if (recent.length > 2000 || after > latest) push('event: reset\ndata: {}\n\n')
    else for (const e of recent) send(e)
  }
  api.get(space + '/events', events)
  api.addHook('preClose', async () => {
    for (const close of streams) close()
  })
  api.addHook('onClose', async () => {
    await queue.close()
    db.close()
  })
  try {
    if (config.web) {
      ensure(existsSync(join(config.web, 'index.html')), '请先执行 pnpm run build 构建网页。')
      registerWeb(api, config.web)
    }
    if (!db.readOnly) await offices.init(config.grants ?? [])
    await api.ready()
    if (!db.readOnly) queue.recover()
    return { api, ticket, offices, queue }
  } catch (err) {
    await api.close()
    throw err
  }
}
