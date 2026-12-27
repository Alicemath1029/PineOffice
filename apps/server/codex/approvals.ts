import { lstatSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { record, requestId, type RequestId, type Row, type Rpc } from './transport.js'
import { validId, answer } from './policy.js'

export interface ApprovalRequest {
  id: string
  connectionEpoch: string
  requestId: string
  kind: 'command' | 'file'
  summary: string
  expiresAt: number
}

export interface ApprovalHooks {
  onApproval(request: ApprovalRequest): Promise<boolean>
  onApprovalClosed?(id: string): void
}

const command = 'item/commandExecution/requestApproval'
const file = 'item/fileChange/requestApproval'
const decline = { decision: 'decline' }

function rejection(method: string): Row | null {
  switch (method) {
    case command:
    case file:
      return decline
    case 'item/permissions/requestApproval':
      return { permissions: {}, scope: 'turn' }
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return { decision: 'denied' }
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null }
    case 'item/tool/requestUserInput':
      return { answers: {} }
    case 'item/tool/call':
      return { success: false, contentItems: [] }
    default:
      return null
  }
}

// "accept" can be executed outside the shell sandbox. A UI approval is not a
// general purpose terminal. Keep one-off approvals to literal inspect-only bins.
// No shell wrappers, networking, tokens, flags supplied by the model or hooks.
const inspectCommands = new Set(['/bin/pwd', '/bin/ls', '/bin/ls -la', '/bin/ls -l'])

function relativeFile(cwd: string, path: unknown) {
  if (
    typeof path !== 'string' ||
    !path ||
    /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(path) ||
    path.split(sep).includes('..')
  )
    return
  const rel = relative(cwd, resolve(cwd, path))
  if (!rel || rel.length > 180 || isAbsolute(rel) || answer(rel, cwd) !== rel) return
  let parent = cwd
  for (const segment of rel.split(sep)) {
    if (segment === '..' || segment.startsWith('.') || segment.includes(':')) return
    parent = resolve(parent, segment)
    try {
      const stat = lstatSync(parent, { throwIfNoEntry: false })
      if (stat && (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))))
        return
    } catch {
      return
    }
  }
  return rel
}

function changesSummary(cwd: string, item: Row | undefined) {
  if (
    !item ||
    item.type !== 'fileChange' ||
    !Array.isArray(item.changes) ||
    !item.changes.length ||
    item.changes.length > 8
  )
    return
  const names: string[] = []
  for (const change of item.changes) {
    if (!record(change) || !record(change.kind) || change.kind.move_path != null) return
    const path = relativeFile(cwd, change.path)
    if (!path) return
    const action =
      change.kind.type === 'add'
        ? '新增'
        : change.kind.type === 'update'
          ? '修改'
          : change.kind.type === 'delete'
            ? '删除'
            : null
    if (!action) return
    names.push(action + ' ' + path)
  }
  const description = names.join('、')
  return description.length <= 450 ? description : undefined
}

interface Pending {
  key: RequestId
  request: ApprovalRequest
  timer: NodeJS.Timeout
  recheck: () => boolean
}

export class Approvals {
  private seen = new Set<RequestId>()
  private changes = new Map<string, Row>()
  private pending?: Pending

  constructor(
    private readonly rpc: Rpc,
    private readonly hooks: ApprovalHooks,
    private readonly cwd: string,
    private readonly write: boolean,
    private readonly ttl: number,
  ) {}

  track(method: string, item: Row) {
    if (!this.write || !validId(item.id) || item.type !== 'fileChange') return
    if (method === 'item/completed') this.changes.delete(item.id)
    else if (method === 'item/started' && this.changes.size < 16 && changesSummary(this.cwd, item)) {
      // Never retain file content or patch bodies.
      const changes = (item.changes as Row[]).map(({ kind, path }) => ({ kind, path }))
      this.changes.set(item.id, { type: 'fileChange', changes })
    }
  }

  resolved(id: unknown) {
    if (requestId(id) && this.pending?.key === id) this.close()
  }

  close(cancel = false) {
    const p = this.pending
    if (!p) return
    this.pending = undefined
    clearTimeout(p.timer)
    if (cancel) this.rpc.respond(p.key, decline)
    try {
      this.hooks.onApprovalClosed?.(p.request.id)
    } catch {
      /* callback cannot expand access */
    }
  }

  handle(id: RequestId, method: string, params: Row, matches: boolean) {
    if (this.seen.has(id)) {
      if (this.pending?.key === id) this.close(true)
      return
    }
    if (this.seen.size >= 1024) throw new Error()
    this.seen.add(id)
    const refuse = () => this.rpc.respond(id, rejection(method))
    if (
      !this.write ||
      !matches ||
      this.pending ||
      !validId(params.itemId) ||
      (method !== file && method !== command) ||
      params.grantRoot != null ||
      params.additionalPermissions != null ||
      params.networkApprovalContext != null ||
      params.proposedNetworkPolicyAmendments != null ||
      params.environmentId != null ||
      params.permissions != null ||
      (params.availableDecisions != null &&
        (!Array.isArray(params.availableDecisions) || !params.availableDecisions.includes('accept')))
    )
      return refuse()

    const itemId = params.itemId
    const kind = method === command ? 'command' : 'file'
    let summary: string | undefined
    if (kind === 'command') {
      if (
        params.cwd !== this.cwd ||
        typeof params.command !== 'string' ||
        !inspectCommands.has(params.command)
      )
        return refuse()
      summary = '只运行一次本机命令 ' + params.command
    } else {
      summary = changesSummary(this.cwd, this.changes.get(itemId))
      if (!summary) return refuse()
    }
    const now = Date.now()
    const started = params.startedAtMs
    if (typeof started !== 'number' || !Number.isSafeInteger(started) || started > now + 5000)
      return refuse()
    const expiresAt = Math.min(started, now) + this.ttl
    if (expiresAt <= now) return refuse()
    const request: ApprovalRequest = {
      id: randomUUID(),
      connectionEpoch: this.rpc.epoch,
      requestId: JSON.stringify(id),
      summary,
      kind,
      expiresAt,
    }
    const decide = (allow: boolean) => {
      if (this.pending?.request !== request) return
      const yes = allow === true && Date.now() < expiresAt && this.pending.recheck()
      this.close()
      this.rpc.respond(id, { decision: yes ? 'accept' : 'decline' })
    }
    this.pending = {
      key: id,
      request,
      timer: setTimeout(() => decide(false), expiresAt - now),
      recheck: () => kind === 'command' || changesSummary(this.cwd, this.changes.get(itemId)) === summary,
    }
    try {
      this.hooks.onApproval({ ...request }).then(decide, () => decide(false))
    } catch {
      decide(false)
    }
  }
}
