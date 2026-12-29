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
      /^\/(state|events|growth|board|meetings|collab|artifacts\/:id|experience\/:id|runs\/:id\/monitor|general\/:id(?:\/:digest\/download)?)$/.test(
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
}
