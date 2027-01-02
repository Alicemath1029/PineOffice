import { registerPlanning } from './planning.js'
import { registerGeneral } from './general.js'
import { statePage } from '../domain/state.js'
import { Lodge } from '../domain/lodge.js'
import { ManagedControl } from './managed.js'
import { registerLearning } from './learning.js'
import { registerGoals } from './goals.js'
import { registerEmergency } from './emergency.js'
import { registerIntegrations } from './integrations.js'
import fastify, { type FastifyRequest, type FastifyReply } from 'fastify'
import { preflight } from '../store-path.js'
import { usageReport, setBudget, reconcileCall } from '../domain/meter.js'
import { experiences } from '../domain/context.js'
import { budgetChange, forget, reconcileUsage } from '../../../packages/shared/execution.js'
import { registerAccess, authorize, issueLink } from './access.js'
import type { Access } from '../../../packages/shared/access.js'
import { registerMaintenance } from './maintenance.js'
import { registerIsolation } from './isolation.js'
import { registerGrowth } from './growth.js'
import { registerMeetings } from './meeting.js'
import { analyst } from '../domain/reason.js'
import { registerCollab } from './collab.js'
import { Timekeeper } from '../domain/timekeeper.js'
import { addSchedule, cancelSchedule } from '../../../packages/shared/schedule.js'
import { roomSchema } from '../../../packages/shared/room.js'
import { registerStaff } from './staff.js'
import { assembleTeam, clearDesks, saveRequest } from '../../../packages/shared/space.js'
import type { WorkspaceBackend } from '../workspace/backend.js'
import type { Call } from '../workspace/layer-cli.js'
import { LayerBackend } from '../workspace/layer-backend.js'
import { registerVersions } from './versions.js'
import { registerProject } from './project.js'
import { projectConfig } from '../checkout/project.js'
import { registerBoard } from './board.js'
import { registerWeb } from './web.js'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import * as contract from '../../../packages/shared/index.js'
import { Store, Problem, ensure, eventSql } from '../store/index.js'
import { Offices, type Grant } from '../domain/offices.js'
import { Scheduler } from '../domain/scheduler.js'
import { excerpt } from '../domain/monitor.js'
import { Control } from '../domain/control.js'
import type { startCodex } from '../codex/index.js'

const secret = () => randomBytes(32).toString('base64url')
const space = '/api/workspaces/:workspaceId'
const itemId = z.string().regex(/^(preview|code|checks|report|answer)_[a-zA-Z0-9_-]{1,90}$/)
const galleryQuery = z.union([
  z.strictObject({
    offset: z
      .string()
      .regex(/^\d{1,9}$/)
      .transform(Number)
      .optional(),
  }),
  z.strictObject({ itemId }),
])
const displayPin = z.strictObject({
  ...contract.command,
  itemId: itemId.nullable(),
  expectedVersion: z.int().nonnegative(),
})
const params = (q: FastifyRequest) =>
  z.object({ workspaceId: contract.identifier, id: contract.identifier.optional() }).parse(q.params)
const sessionAge = 12 * 60 * 60 * 1000
const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; base-uri 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; img-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; worker-src 'self' blob:",
}
interface Config {
  managed?: boolean
  storage?: WorkspaceBackend['kind']
  layerCall?: Call
  publicOrigin?: string
  data: string
  web?: string
  grants?: Grant[]
  providers?: ('gemini' | 'claude')[]
  codex?: boolean
  picker?: (write: boolean) => Promise<string | null>
  start?: typeof startCodex
}
export function siteOrigin(publicOrigin?: string) {
  if (publicOrigin === undefined) return undefined
  const remote = URL.parse(publicOrigin)
  ensure(
    remote &&
      remote.protocol === 'https:' &&
      remote.origin === publicOrigin &&
      remote.username === '' &&
      remote.password === '',
    '远程入口必须使用完整 HTTPS 源地址。',
  )
  return remote
}

export async function createApp(config: Config) {
  if (config.managed)
    ensure(
      !config.publicOrigin &&
        !config.grants?.length &&
        !config.providers?.length &&
        !config.codex &&
        !config.picker &&
        !config.start &&
        config.storage !== 'git',
      '受管演练不允许外部权限。',
    )
  const remote = siteOrigin(config.publicOrigin)
  preflight(config.data, config.grants ?? [])
  const git = config.storage === 'git' ? await import('../workspace/git-backend.js') : undefined
  const db = new Store(config.data, config.managed)
  const offices = new Offices(
    db,
    git?.gitBackend ?? new LayerBackend(db, config.layerCall),
    !!config.codex && !db.readOnly,
    db.readOnly || remote ? undefined : config.picker,
    db.readOnly ? [] : [...(config.codex ? (['codex'] as const) : []), ...(config.providers ?? [])],
  )
  const queue = new Scheduler(offices, new Control(db, config.start))
  const timers = new Timekeeper(queue)
  const managed = config.managed ? new ManagedControl(queue) : undefined
  const api = fastify({
    bodyLimit: 48 * 1024,
    requestTimeout: 20_000,
    connectionTimeout: 30_000,
    logger: false,
    exposeHeadRoutes: false,
    forceCloseConnections: 'idle',
  })
  const entries = new Map<string, number>()
  const issueEntry = () => {
    for (const [key, expires] of entries) if (expires <= Date.now()) entries.delete(key)
    if (entries.size >= 8) entries.delete(entries.keys().next().value!)
    const key = secret()
    entries.set(key, Date.now() + 10 * 60 * 1000)
    return key
  }
  const ticket = issueEntry()
  const sessions = new Map<string, { csrf: string; expires: number; account?: Access; key: string }>()
  const actions = new WeakMap<FastifyRequest, Access>()
  const streams = new Map<() => void, { key: string; account?: Access }>()
  const cookieName = 'pine_' + secret().slice(0, 12)
  const issueSession = (account?: Access) => {
    const key = secret(),
      csrf = secret()
    const expiresAt = Math.min(account?.expiresAt ?? Infinity, Date.now() + sessionAge)
    sessions.set(key, { key, csrf, account, expires: expiresAt })
    return { cookie: cookieName + '=' + key, csrf, expiresAt }
  }
  // Only the private parent channel can replace the managed login. There is
  // no reusable HTTP ticket, account selection or change to write admission.
  const renewManagedSession = managed
    ? () => {
        ensure(!entries.size && sessions.size === 1, '受管实例尚未完成登录。')
        sessions.clear()
        return issueSession()
      }
    : undefined
  const currentSession = (q: FastifyRequest) => {
    const raw = q.headers.cookie
      ?.split(/;\s*/)
      .find((i) => i.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1)
    return raw ? sessions.get(raw) : undefined
  }
  const session = (q: FastifyRequest) => {
    const value = currentSession(q)
    ensure(
      value && value.expires > Date.now(),
      remote ? '请使用服务器生成的新入口或有效的项目访问链接。' : '请使用启动终端给出的本机入口重新连接。',
      401,
    )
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
    const host = remote?.host ?? '127.0.0.1:' + q.raw.socket.localPort
    const origin = remote?.origin ?? 'http://' + host
    ensure(q.headers.host === host, remote ? '服务地址不匹配。' : '仅限本机访问。', 403)
    const mutating = q.method !== 'GET' && q.method !== 'HEAD'
    ensure((!mutating && !q.headers.origin) || q.headers.origin === origin, '访问来源无效。', 403)
    ensure(
      !q.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(q.headers['sec-fetch-site']),
      '拒绝跨站访问。',
      403,
    )
    const path = q.routeOptions.url ?? ''
    if (!path.startsWith('/api/')) return
    managed?.allow(q.method, path)
    if (mutating)
      ensure(q.headers['content-type']?.split(';')[0] === 'application/json', '请使用 JSON。', 415)
    if (path === '/api/session' && q.method === 'POST') return
    const auth = session(q)
    if (!mutating && q.headers['x-pine-csrf'] !== undefined)
      ensure(q.headers['x-pine-csrf'] === auth.csrf, '登录已切换，请重新连接。', 401)
    if (remote)
      ensure(
        !/\/(maintenance|goals|emergency|learning|git|isolation|roots\/pick|versions\/workspaces)(?:\/|$)/.test(
          path,
        ) && !/\/versions\/(?:decide|:id\/decision-preview|(?:branches\/)?:id\/reconcile)$/.test(path),
        '该操作仅支持本机所有者。',
        403,
      )
    if (auth.account) {
      if (mutating) actions.set(q, auth.account)
      authorize(q, path, auth.account, mutating)
    }
    ensure(
      !mutating || !db.readOnly || path === '/api/session/end',
      '数据库升级未完成。当前仅可查看记录。',
      503,
    )
    ensure(!mutating || q.headers['x-pine-csrf'] === auth.csrf, '请求凭据已失效。', 403)
    if (mutating) managed?.admit(res)
  })
  api.addHook('preHandler', async (q) => {
    const account = actions.get(q)
    if (!account) return
    ensure(session(q).account?.id === account.id, '账号已变更。', 401)
    const route = q.routeOptions.url ?? ''
    if (route.includes('/board/') || route.endsWith('/delegate')) {
      const { id } = params(q)
      const draft = (taskId: string) =>
        ensure(db.task(account.workspaceId, taskId).status === 'draft', '协作者只能调整草稿。', 403)
      draft(id!)
      const parent = z.object({ parent: z.object({ id: contract.identifier }) }).safeParse(q.body)
      if (parent.success) draft(parent.data.parent.id)
      const current = db.one<{ parentId: string | null }>(
        'SELECT parent_id FROM task_board WHERE workspace_id=? AND task_id=?',
        account.workspaceId,
        id!,
      )
      if (current?.parentId) draft(current.parentId)
    }
  })
  api.addHook('onResponse', async (q, res) => {
    managed?.record(res.statusCode)
    const actor = actions.get(q)
    if (actor && !db.readOnly)
      db.run(
        'INSERT INTO account_actions(account_id,route,at,status) VALUES(?,?,?,?)',
        actor.id,
        q.routeOptions.url ?? '',
        Date.now(),
        res.statusCode,
      )
  })
  registerAccess(api, db, (id) => {
    for (const [key, a] of sessions)
      if (a.account?.id === id) {
        a.expires = 0
        sessions.delete(key)
        for (const [close, stream] of streams) if (stream.key === key) close()
      }
  })
  api.post('/api/session/end', async (q, res) => {
    const auth = session(q)
    auth.expires = 0
    sessions.delete(auth.key)
    for (const [close, stream] of streams) if (stream.key === auth.key) close()
    res.header(
      'Set-Cookie',
      cookieName + '=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0' + (remote ? '; Secure' : ''),
    )
    return { id: 'ok' }
  })
  api.post('/api/session', async (q, res) => {
    const value = z.strictObject({ ticket: z.string().min(24) }).parse(q.body)
    const account = managed ? undefined : issueLink(db, value.ticket)
    ensure(
      account || (entries.get(value.ticket) ?? 0) > Date.now(),
      value.ticket.startsWith('pine_')
        ? '项目访问链接已无效、过期或撤销，请联系项目所有者。'
        : remote
          ? '入口已使用或过期，请向服务器管理员申请新入口。'
          : '本机入口已使用或已过期，请重新启动服务。',
      401,
    )
    for (const [key, a] of sessions) if (a.expires <= Date.now()) sessions.delete(key)
    // Each browser profile shares its cookie across tabs. Do not overwrite a
    // different identity and leave other tabs showing stale privileges.
    const current = currentSession(q)
    if (current) {
      ensure(
        current.account?.id === account?.id,
        '此浏览器已登录其他账号。请在独立的浏览器个人资料或无痕窗口中打开新链接。重新连接将返回原账号。',
        409,
      )
      if (!account) entries.delete(value.ticket)
      return { csrf: current.csrf }
    }
    if (account) {
      const logins = [...sessions.values()].filter((a) => a.account?.id === account.id)
      ensure(logins.length < 8 && sessions.size < 240, '此账号已经登录多个窗口，请先退出不用的会话。', 429)
    } else {
      ensure(
        [...sessions.values()].filter((s) => !s.account).length < 16,
        '已达到所有者设备上限，请先退出其他设备。',
        429,
      )
      entries.delete(value.ticket)
    }
    const { cookie, csrf, expiresAt } = issueSession(account)
    res.header(
      'Set-Cookie',
      cookie +
        '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' +
        sessionAge / 1000 +
        (remote ? '; Secure' : ''),
    )
    return managed ? { csrf, expiresAt } : { csrf }
  })
  const lifetime = new AbortController()
  const reason = analyst(offices, queue, lifetime.signal)
  if (!managed && db.version >= 15) {
    registerGeneral(api, queue)
    registerPlanning(api, queue, !!remote)
  }
  registerCollab(api, offices, queue, reason)
  registerMeetings(api, offices, reason)
  registerGrowth(api, offices)
  registerIsolation(api, offices)
  registerMaintenance(api, offices, queue)
  registerBoard(api, offices)
  registerStaff(api, offices)
  if (!managed) registerProject(api, offices, !!remote)
  registerVersions(api, offices, queue, !!remote)
  registerEmergency(api, queue, () => queue.goals.suspend())
  const learningEnabled = !!offices.backend.versions && db.version >= 14 && !db.readOnly && !managed
  if (learningEnabled) registerLearning(api, queue.learning)
  if (offices.backend.versions && db.version >= 13) registerGoals(api, queue.goals)
  if (offices.backend.versions && db.version >= 12) registerIntegrations(api, queue.integration)
  if (git) (await import('./integration.js')).registerIntegration(api, offices)
  api.get(space + '/runs/:id/monitor', async (q) => {
    const { workspaceId: w, id } = params(q),
      r = db.job(w, id!)
    const frame = queue.control.monitors.get(db, r)
    if (r.kind !== 'implementation') return frame
    const revision = db.one<{ patchRef: string }>(
      'SELECT patch_ref FROM revisions WHERE task_id=? AND source_run_id=?',
      r.taskId,
      r.id,
    )
    if (!revision?.patchRef) return frame
    return {
      ...frame,
      code: excerpt(queue.vault.get(w, revision.patchRef).bytes.subarray(0, 64_000).toString('utf8')),
    }
  })
  api.post(space + '/roots/pick', async (q) => {
    q.raw.socket.setTimeout(130_000)
    return offices.pick(params(q).workspaceId, contract.selectRoot.parse(q.body))
  })
  if (!managed)
    api.get('/health/ready', async (_q, res) => {
      const ready = !db.readOnly && db.db.isOpen && !!db.one('SELECT 1 FROM workspaces LIMIT 1')
      return res.code(ready ? 200 : 503).send({ ready })
    })
  api.get('/api/session', async (q) => ({ csrf: session(q).csrf }))
  api.get('/api/workspaces', async (q) => {
    if (managed) return managed.lobby(q.query)
    const { account } = session(q),
      lobby = {
        ...offices.lobby(undefined, account?.workspaceId),
        ...(db.version >= 15 ? { generalEnabled: true, planningEnabled: true } : {}),
      }
    if (!account)
      return remote
        ? { ...lobby, remote: true }
        : learningEnabled
          ? { ...lobby, learningEnabled: true }
          : lobby
    return {
      ...lobby,
      account,
      remote: !!remote,
      workspaces: lobby.workspaces.filter((w) => w.id === account.workspaceId),
      available: [],
      picker: false,
      codex: false,
      providers: [],
      readOnly: lobby.readOnly || account.role === 'viewer',
    }
  })
  const lodge = new Lodge(offices)
  api.get(space + '/lodge', async (q) =>
    lodge.read(params(q).workspaceId, q.query, session(q).account?.workspaceId),
  )
  api.get(space + '/showcase', async (q) =>
    offices.showcase.page(params(q).workspaceId, galleryQuery.parse(q.query)),
  )
  api.post(space + '/showcase', async (q) =>
    offices.showcase.pin(params(q).workspaceId, displayPin.parse(q.body)),
  )
  api.get(space + '/state', async (q) => {
    const w = params(q).workspaceId
    const state = Object.keys(q.query as object).length
      ? statePage(offices, w, q.query)
      : offices.snapshot(w)
    // Members follow run statuses. Only the owner reviews approval details.
    return session(q).account ? { ...state, initialRequest: undefined, approvals: [] } : state
  })
  api.get(space + '/roots/:id', async (q) => {
    const { workspaceId: w, id } = params(q)
    const { info } = await offices.inspect(w, id!, false)
    const config = projectConfig(db, w, id!)
    return { base: info.base, dirty: info.dirty, ...(config.enabled ? { project: config } : {}) }
  })
  api.post('/api/workspaces', async (q, res) => {
    const body = contract.createOffice.parse(q.body)
    managed?.beforeCommit(res)
    if (managed)
      ensure(!body.roots.length && !body.theme && !body.dynamic, '受管演练只允许创建空办公室。', 403)
    return db.command(undefined, 'create', body, () =>
      offices.create(body.name, body.roots, body.theme, body.dynamic),
    ).data
  })
  // Saving, assembling and hiding vacant desks do not schedule work.
  function spaceCommand<T extends { commandId: string }>(
    path: string,
    schema: z.ZodType<T>,
    fn: (w: string, b: T) => { id: string },
  ) {
    api.post(space + path, async (q) => {
      const { workspaceId: w } = params(q)
      const b = schema.parse(q.body)
      return db.command(w, path, b, () => fn(w, b)).data
    })
  }
  spaceCommand('/initial-request', saveRequest, (w, b) =>
    offices.saveRequest(w, b.expectedVersion, b.request),
  )
  spaceCommand('/assemble', assembleTeam, (w, b) => offices.assemble(w, b))
  spaceCommand('/space/clear', clearDesks, (w, b) => offices.clearDesks(w, b.expectedVersion))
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
  api.get(space + '/usage', async (q) => usageReport(db, params(q).workspaceId, !!remote))
  api.post(space + '/usage/reconcile', async (q) => {
    ensure(!remote && !managed && !session(q).account, '该操作仅支持本机所有者。', 403)
    return reconcileCall(db, params(q).workspaceId, reconcileUsage.parse(q.body))
  })
  api.get(space + '/experience/:id', async (q) => {
    const { workspaceId: w, id } = params(q)
    const { text } = z.object({ text: z.string().max(200).default('') }).parse(q.query)
    return experiences(db, w, id!, text)
  })
  command('POST', '/budget', budgetChange, (w, _, b) => setBudget(db, w, b.budget))
  command('POST', '/experience/:id/forget', forget, (w, id) => {
    ensure(db.office(w).status !== 'archived', '办公室已归档。')
    ensure(
      db.run('DELETE FROM experiences WHERE workspace_id=? AND id=?', w, id).changes === 1,
      '经验不存在。',
      404,
    )
    db.event(w, 'experience.removed', '已移除一条经验。')
    return { id }
  })
  command('PATCH', '', contract.updateOffice, (w, _, b) => offices.manage(w, b.expectedVersion, b.status))
  api.get(space + '/schedules', async (q) => timers.list(params(q).workspaceId))
  command('POST', '/schedules', addSchedule, (w, _, b) => timers.add(w, b.job))
  command('POST', '/schedules/:id/cancel', cancelSchedule, (w, id, b) =>
    timers.cancel(w, id, b.expectedVersion),
  )
  command('POST', '/room', z.strictObject({ ...contract.command, room: roomSchema }), (w, _, b) =>
    offices.decorate(w, b.room),
  )
  command('POST', '/roots/manage', contract.rootAction, (w, _, b) => offices.changeRoot(w, b))
  command('POST', '/rename', contract.renameOffice, (w, _, b) =>
    offices.rename(w, b.name, b.expectedVersion),
  )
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
    const filename =
      kind === 'changes'
        ? 'changes-' + version + '.txt'
        : kind === 'patch'
          ? 'changes-' + version + '.patch'
          : 'report-' + version + '.txt'
    res.header('Content-Disposition', image ? 'inline' : 'attachment; filename="' + filename + '"')
    res.header('Content-Security-Policy', "default-src 'none'; sandbox")
    return res.type(image ? 'image/png' : 'text/plain; charset=utf-8').send(bytes)
  })
  const events = (q: FastifyRequest, res: FastifyReply) => {
    const w = params(q).workspaceId
    db.office(w)
    const auth = session(q)
    if (auth.account)
      ensure(
        streams.size < 28 &&
          [...streams.values()].filter((a) => a.account?.id === auth.account?.id).length < 6,
        '项目连接过多，请关闭部分窗口。',
        429,
      )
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
    streams.set(done, auth)
    db.listeners.add(send)
    push('retry: 1500\n\n')
    if (recent.length > 2000 || after > latest) push('event: reset\ndata: {}\n\n')
    else for (const e of recent) send(e)
  }
  api.get(space + '/events', events)
  api.addHook('preClose', async () => {
    for (const close of streams.keys()) close()
    lifetime.abort()
    await timers.close()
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
    if (managed) await managed.init()
    else if (!db.readOnly) await offices.init(config.grants ?? [])
    await api.ready()
    if (!managed) {
      if (!db.readOnly) queue.recover(!remote)
      timers.start()
    }
    return {
      api,
      ticket,
      offices,
      queue,
      timers,
      managed,
      renewManagedSession,
      issueEntry: managed ? undefined : issueEntry,
    }
  } catch (err) {
    await api.close()
    throw err
  }
}
