import type { FastifyInstance, FastifyRequest } from 'fastify'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { type Access, issueAccount, disableAccount } from '../../../packages/shared/access.js'
import { identifier } from '../../../packages/shared/index.js'
import { type Store, ensure, sha, uid } from '../store/index.js'

const space = '/api/workspaces/:workspaceId'
const fields = 'id,workspace_id,name,role,expires_at'
const params = z.object({ workspaceId: identifier })
const target = params.extend({ id: identifier })
const permitted = new Set([
  '/tasks',
  '/board/:id/edit',
  '/board/:id/priority',
  '/board/:id/children',
  '/collab/:id/comment',
  '/collab/:id/delegate',
  '/notes',
  '/filter-views',
])
const identities = new WeakMap<FastifyRequest, Access>()
const taskStatus = z.enum([
  'draft',
  'active',
  'changes_requested',
  'in_review',
  'accepted',
  'cancelled',
  'answered',
])
const localDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number)
    const date = new Date(0)
    date.setUTCFullYear(year, month - 1, day)
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  }, '日期格式无效')
const filterSchema = z
  .object({
    q: z.string().max(200),
    employeeId: z.union([z.literal(''), identifier]),
    status: z.union([z.literal(''), taskStatus]),
    from: z.union([z.literal(''), localDay]),
    to: z.union([z.literal(''), localDay]),
  })
  .strict()
  .refine((filters) => !filters.from || !filters.to || filters.from <= filters.to, {
    path: ['from'],
    message: '开始日期不能晚于结束日期',
  })
const viewName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((value) => !value.includes('\0'), '视图名不能包含 NUL')
const viewCommand = z.discriminatedUnion('op', [
  z
    .object({
      commandId: z.string().uuid(),
      op: z.literal('create'),
      name: viewName,
      filters: filterSchema,
    })
    .strict(),
  z
    .object({
      commandId: z.string().uuid(),
      op: z.literal('rename'),
      id: identifier,
      version: z.number().int().nonnegative(),
      name: viewName,
    })
    .strict(),
  z
    .object({
      commandId: z.string().uuid(),
      op: z.literal('delete'),
      id: identifier,
      version: z.number().int().nonnegative(),
    })
    .strict(),
])
export function issueLink(s: Store, ticket: string) {
  if (s.version < 9 || !/^pine_[a-zA-Z0-9_-]{43}$/.test(ticket)) return
  return s.one<Access>(
    `SELECT ${fields} FROM accounts WHERE digest=? AND disabled_at IS NULL AND expires_at>?`,
    sha(ticket),
    Date.now(),
  )
}
export function authorize(q: FastifyRequest, path: string, account: Access, write: boolean) {
  identities.set(q, account)
  if (path === '/api/session' || path === '/api/session/end' || (path === '/api/workspaces' && !write))
    return
  ensure(
    path.startsWith(space) && params.safeParse(q.params).data?.workspaceId === account.workspaceId,
    '仅限账号所在项目。',
    403,
  )
  const endpoint = path.slice(space.length)
  if (!write) {
    ensure(
      /^\/(state|events|growth|board|meetings|collab|filter-views|showcase|lodge|artifacts\/:id|experience\/:id|runs\/:id\/monitor|general\/:id(?:\/:digest\/download)?)$/.test(
        endpoint,
      ),
      '请使用项目所有者账号。',
      403,
    )
    return
  }
  ensure(account.role === 'editor' && permitted.has(endpoint), '这个账号没有此操作权限。', 403)
}
export function registerAccess(api: FastifyInstance, s: Store, revoke: (id: string) => void) {
  const base = space + '/accounts'
  api.get(base, async (q) => {
    const w = params.parse(q.params).workspaceId
    s.office(w)
    if (s.version < 9) return { accounts: [], recent: [] }
    return {
      accounts: s.all<Access>(
        `SELECT ${fields} FROM accounts WHERE workspace_id=? AND disabled_at IS NULL AND expires_at>? ORDER BY rowid DESC`,
        w,
        Date.now(),
      ),
      recent: s.all(
        `SELECT a.name,r.route,r.at,r.status FROM account_actions r JOIN accounts a ON a.id=r.account_id WHERE a.workspace_id=? ORDER BY r.rowid DESC LIMIT 20`,
        w,
      ),
    }
  })
  api.post(base, async (q) => {
    const w = params.parse(q.params).workspaceId,
      b = issueAccount.parse(q.body)
    ensure(s.office(w).status !== 'archived', '办公室已归档。')
    const key = 'pine_' + randomBytes(32).toString('base64url')
    const response = s.command(w, 'accounts.add', b, () => {
      ensure(
        s.need<{ n: number }>(
          'SELECT count(*) n FROM accounts WHERE workspace_id=? AND disabled_at IS NULL AND expires_at>?',
          w,
          Date.now(),
        ).n < 50,
        '请先撤销不用的账号。',
      )
      const id = uid()
      s.run(
        'INSERT INTO accounts(id,workspace_id,name,role,digest,expires_at) VALUES(?,?,?,?,?,?)',
        id,
        w,
        b.name,
        b.role,
        sha(key),
        Date.now() + b.days * 86_400_000,
      )
      s.event(w, 'account.added', '已开通项目账号 · ' + b.name)
      return { id }
    })
    ensure(!response.replay, '此链接只显示一次，如已遗失请撤销并新建。')
    return { ...response.data, key }
  })
  api.post(base + '/:id/disable', async (q) => {
    const { workspaceId: w, id } = target.parse(q.params),
      b = disableAccount.parse(q.body)
    const result = s.command(w, 'accounts.disable/' + id, b, () => {
      ensure(
        s.run(
          'UPDATE accounts SET disabled_at=? WHERE workspace_id=? AND id=? AND disabled_at IS NULL',
          Date.now(),
          w,
          id,
        ).changes === 1,
        '账号不存在或已撤销。',
        404,
      )
      revoke(id)
      s.event(w, 'account.disabled', '已撤销项目账号。')
      return { id }
    })
    return result.data
  })
  api.get(space + '/filter-views', async (q) => {
    const w = params.parse(q.params).workspaceId
    const account = identities.get(q)
    ensure(!account || account.workspaceId === w, '仅限账号所在项目。', 403)
    const office = s.office(w)
    const canWrite = !s.readOnly && office.status !== 'archived' && (!account || account.role === 'editor')
    if (s.version < 16) return { items: [], canWrite: false }
    const rows = s.all<{
      id: string
      name: string
      filtersJson: string
      version: number
    }>(
      'SELECT id,name,filters_json,version FROM filter_views WHERE workspace_id=? AND account_id IS ? ORDER BY updated_at DESC,rowid DESC',
      w,
      account?.id ?? null,
    )
    return {
      items: rows.map(({ filtersJson, ...item }) => ({
        ...item,
        filters: JSON.parse(filtersJson),
      })),
      canWrite,
    }
  })
  api.post(space + '/filter-views', async (q) => {
    const w = params.parse(q.params).workspaceId
    const account = identities.get(q)
    ensure(!account || account.workspaceId === w, '仅限账号所在项目。', 403)
    ensure(!account || account.role === 'editor', '这个账号没有此操作权限。', 403)
    ensure(!s.readOnly, '数据库升级未完成。当前仅可查看记录。', 503)
    ensure(s.version >= 16, '数据库升级未完成。当前不支持筛选视图。', 503)
    ensure(s.office(w).status !== 'archived', '办公室已归档。')
    const b = viewCommand.parse(q.body)
    const accountId = account?.id ?? null
    const scope = account ? 'account:' + account.id : 'owner'
    const result = s.command(w, 'filter-views/' + scope + '/' + b.op, b, () => {
      if (b.op === 'create') {
        ensure(
          s.need<{ n: number }>(
            'SELECT count(*) n FROM filter_views WHERE workspace_id=? AND account_id IS ?',
            w,
            accountId,
          ).n < 20,
          '每个账号最多保存20个筛选视图。',
        )
        ensure(
          !s.one<{ id: string }>(
            'SELECT id FROM filter_views WHERE workspace_id=? AND account_id IS ? AND name COLLATE NOCASE=?',
            w,
            accountId,
            b.name,
          ),
          '已有同名筛选视图。',
        )
        const id = uid()
        s.run(
          'INSERT INTO filter_views(id,workspace_id,account_id,name,filters_json) VALUES(?,?,?,?,?)',
          id,
          w,
          accountId,
          b.name,
          JSON.stringify(b.filters),
        )
        s.event(w, 'filter_view.created', '已保存筛选视图。')
        return { id }
      }
      if (b.op === 'rename') {
        const current = s.need<{ version: number }>(
          'SELECT version FROM filter_views WHERE workspace_id=? AND account_id IS ? AND id=?',
          w,
          accountId,
          b.id,
        )
        ensure(current.version === b.version, '筛选视图版本已变化，请刷新后重试。')
        ensure(
          !s.one<{ id: string }>(
            'SELECT id FROM filter_views WHERE workspace_id=? AND account_id IS ? AND name COLLATE NOCASE=? AND id<>?',
            w,
            accountId,
            b.name,
            b.id,
          ),
          '已有同名筛选视图。',
        )
        ensure(
          s.run(
            'UPDATE filter_views SET name=?,version=version+1,updated_at=? WHERE workspace_id=? AND account_id IS ? AND id=? AND version=?',
            b.name,
            Date.now(),
            w,
            accountId,
            b.id,
            b.version,
          ).changes === 1,
          '筛选视图版本已变化，请刷新后重试。',
        )
        s.event(w, 'filter_view.renamed', '已重命名筛选视图。')
        return { id: b.id }
      }
      const current = s.need<{ version: number }>(
        'SELECT version FROM filter_views WHERE workspace_id=? AND account_id IS ? AND id=?',
        w,
        accountId,
        b.id,
      )
      ensure(current.version === b.version, '筛选视图版本已变化，请刷新后重试。')
      ensure(
        s.run(
          'DELETE FROM filter_views WHERE workspace_id=? AND account_id IS ? AND id=? AND version=?',
          w,
          accountId,
          b.id,
          b.version,
        ).changes === 1,
        '筛选视图版本已变化，请刷新后重试。',
      )
      s.event(w, 'filter_view.deleted', '已删除筛选视图。')
      return { id: b.id }
    })
    return result.data
  })
}
