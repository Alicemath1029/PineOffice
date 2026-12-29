// A deterministic child process exercising the actual JSONL transport. This
// fixture has no code path that invokes a model, shell, or external service.
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const { MOCK_CASE: scenario, MOCK_TRACE: trace } = process.env
const args = process.argv.slice(2)
const cwd = process.cwd()
const threadId = 'thread_A',
  turnId = 'turn_A'
const thread = { id: threadId, cwd, turns: [] }
const context = { threadId, turnId }
const turn = (status, items = []) => ({ id: turnId, status, items, error: null })
const message = (text, phase = 'final_answer') => ({ type: 'agentMessage', id: 'answer', phase, text })
const fixture = JSON.stringify({
  type: 'item.completed',
  item: { type: 'agent_message', text: 'raw-secret' },
})
const command = 'item/commandExecution/requestApproval'
const file = 'item/fileChange/requestApproval'
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
const success = (id, result = {}) => send({ id, result })
const reject = (id) => send({ id, error: { code: -32602, message: 'unsafe raw-secret' } })
const notify = (method, params) => send({ method, params })
const completed = (status = 'completed', items = []) =>
  notify('turn/completed', { threadId, turn: turn(status, items) })
const request = (id, method, options = {}) =>
  send({
    id,
    method,
    params: {
      ...context,
      itemId: 'inspect',
      startedAtMs: Date.now(),
      ...options,
    },
  })
const ask = (id, options = {}) => request(id, command, { command: '/bin/pwd', cwd, ...options })

function config() {
  const disabled = args.some((a) => a.includes('"preconfigured"={enabled=false}'))
  const features = Object.fromEntries(
    args.filter((a) => /^features\.\w+=false$/.test(a)).map((a) => [a.split(/[.=]/)[1], false]),
  )
  if (scenario === 'external') features.hooks = true
  const mcp = scenario === 'mcp' || scenario === 'stubborn'
  return {
    config: {
      model: scenario === 'retired' ? 'retired-model' : null,
      features,
      projects: { [cwd]: { trust_level: 'untrusted' } },
      notify: [],
      web_search: 'disabled',
      allow_login_shell: false,
      approval_policy: 'never',
      sandbox_mode: 'read-only',
      shell_environment_policy: {
        inherit: 'core',
        ignore_default_excludes: false,
        include_only: ['PATH', 'HOME'],
      },
      mcp_servers: mcp ? { preconfigured: { enabled: !disabled || scenario === 'stubborn' } } : {},
    },
  }
}

function start(id) {
  if (scenario === 'rejected') return reject(id)
  if (scenario === 'lost-start') return process.exit(0)
  if (scenario === 'legacy') return process.stdout.write(fixture + '\n')
  if (scenario === 'oversized') return process.stdout.write('x'.repeat(8 * 1024 * 1024 + 1))
  const started = () => success(id, { turn: turn('inProgress') })
  if (scenario === 'early') {
    notify('item/completed', { ...context, item: message('提前到达的回复') })
    completed()
    return started()
  }
  started()
  switch (scenario) {
    case 'text-limit':
      return completed('completed', [message('🌲'.repeat(4000))])
    case 'text-over':
      return completed('completed', [message('🌲'.repeat(4000) + '字')])
    case 'text-over-stream':
      notify('item/completed', { ...context, item: message('字'.repeat(8001)) })
      return completed('completed', [message('重复事件')])
    case 'monitor': {
      const command = {
        type: 'commandExecution',
        command: "/bin/zsh -lc 'git status raw-secret'",
        aggregatedOutput: 'raw-secret',
      }
      notify('item/started', { ...context, item: command })
      notify('item/completed', { ...context, item: { ...command, exitCode: 2 } })
      notify('item/started', { ...context, item: { type: 'reasoning', summary: 'raw-secret' } })
      notify('item/started', { ...context, turnId: 'other', item: command })
      notify('item/completed', {
        ...context,
        item: {
          type: 'fileChange',
          status: 'completed',
          changes: [
            { kind: { type: 'add' }, path: 'raw-secret', diff: 'raw-secret' },
            { kind: { type: 'delete' }, path: 'raw-secret' },
          ],
        },
      })
      notify('turn/diff/updated', { ...context, diff: 'diff --git a/x.ts b/x.ts\n+color: red' })
      return completed()
    }
    case 'proposal':
      return completed('completed', [
        message(
          JSON.stringify({
            summary: '检查完成',
            files: [{ path: 'style.css', content: 'h1 { color: green; }\n'.repeat(800) }],
          }),
        ),
      ])
    case 'invalid-usage':
      for (const total of [
        {},
        { inputTokens: 5, outputTokens: 'bad' },
        { inputTokens: 4, outputTokens: 5, cachedInputTokens: 9 },
        { inputTokens: 0, outputTokens: 0 },
      ])
        notify('thread/tokenUsage/updated', { ...context, tokenUsage: { total } })
      return completed()
    case 'lost':
      return process.exit(0)
    case 'malformed':
      return process.stdout.write('{"id":123\n')
    case 'conflict':
      return notify('turn/completed', {
        threadId,
        turn: { ...turn('completed'), error: { message: 'raw-secret' } },
      })
    case 'unsupported':
      return notify('turn/completed', {
        threadId,
        turn: { ...turn('failed'), error: { message: 'the raw-secret model is not supported' } },
      })
    case 'failed':
      return notify('turn/completed', {
        threadId,
        turn: { ...turn('failed'), error: { message: '401 raw-secret' } },
      })
    case 'command':
    case 'timeout':
    case 'disconnect':
    case 'readonly':
      return ask(8)
    case 'cancelled-request':
      ask('eight')
      notify('serverRequest/resolved', { threadId, requestId: 'eight' })
      return setTimeout(() => completed(), 80)
    case 'duplicate':
      ask(8)
      return ask(8)
    case 'file':
    case 'escaped-file':
    case 'link': {
      const path =
        scenario === 'file' ? 'web/index.html' : scenario === 'link' ? 'escape/config' : '../config'
      notify('item/started', {
        ...context,
        item: {
          id: 'edit',
          type: 'fileChange',
          changes: [{ path, kind: { type: 'update', move_path: null }, diff: 'raw-secret' }],
        },
      })
      return request('edit-123', file, { itemId: 'edit' })
    }
    case 'unsafe':
      ask(1, { threadId: 'other' })
      ask(2, { turnId: 'other' })
      ask(3, { command: '/bin/pwd && env' })
      ask(4, { networkApprovalContext: { host: 'example.invalid' } })
      ask(5, { cwd: '/' })
      ask(6, { startedAtMs: 0 })
      request(7, file, { grantRoot: '/' })
      request(8, 'item/permissions/requestApproval', { permissions: { network: { enabled: true } } })
      request(9, 'mcpServer/elicitation/request')
      request(10, 'item/tool/call')
      request(11, 'unexpected/request')
      ask(12, { availableDecisions: ['acceptForSession', 'decline'] })
      ask(13, { additionalPermissions: {} })
      request(14, file)
      return
    case 'interrupt':
    case 'steer':
    case 'idle':
      return
    case 'secrets':
      return completed('completed', [
        message(
          '结果\napi_key=raw-secret\nsk-key-raw-secret\nBearer raw-secret\n' +
            cwd +
            '/index.html\n-----BEGIN OPENSSH PRIVATE KEY-----\nraw-secret',
        ),
      ])
    default: {
      notify('item/started', {
        ...context,
        item: { type: 'commandExecution', id: 'a', command: 'raw-secret' },
      })
      notify('item/completed', {
        ...context,
        item: { type: 'commandExecution', id: 'a', aggregatedOutput: 'raw-secret' },
      })
      notify('item/completed', { ...context, item: message('raw-secret', 'commentary') })
      notify('item/completed', { ...context, item: { type: 'reasoning', content: ['raw-secret'] } })
      notify('item/completed', { ...context, threadId: 'other', item: message('raw-secret') })
      notify('turn/completed', { threadId, turn: { ...turn('failed'), id: 'other' } })
      const data = Buffer.from(
        JSON.stringify({ method: 'item/completed', params: { ...context, item: message('检查完毕') } }) +
          '\n',
      )
      const mid = data.indexOf('检') + 1
      process.stdout.write(data.subarray(0, mid))
      return setTimeout(() => {
        process.stdout.write(data.subarray(mid))
        completed()
      }, 7)
    }
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const frame = JSON.parse(line)
  const { id, method, params } = frame
  appendFileSync(trace, JSON.stringify(frame) + '\n')
  switch (method) {
    case 'initialize':
      if (scenario === 'dead') process.exit(0)
      if (scenario === 'no-ack') break
      success(String(id), { wrong: true })
      success(999, { stray: true })
      success(id, { userAgent: 'test' })
      break
    case 'initialized':
      break
    case 'config/read':
      success(id, config())
      break
    case 'model/list':
      success(id, {
        data: [{ id: 'current', model: 'current', hidden: false, isDefault: true }],
        nextCursor: null,
      })
      break
    case 'thread/resume':
    case 'thread/start': {
      const write = params.sandbox === 'workspace-write'
      const sandbox = write
        ? {
            type: 'workspaceWrite',
            writableRoots: scenario === 'roots' ? ['/'] : [],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          }
        : { type: 'readOnly', networkAccess: scenario === 'network' }
      if (scenario === 'wrong-path') thread.cwd = '/'
      success(id, {
        thread: { ...thread, ephemeral: scenario !== 'persisted' && params.ephemeral },
        cwd,
        sandbox,
        approvalPolicy: params.approvalPolicy,
        approvalsReviewer: 'user',
      })
      break
    }
    case 'mcpServerStatus/list':
      success(id, {
        data: scenario === 'tools' ? [{ name: 'other', tools: { external: {} } }] : [],
        nextCursor: null,
      })
      break
    case 'turn/start':
      if (scenario === 'resume')
        notify('thread/tokenUsage/updated', {
          threadId,
          turnId,
          tokenUsage: { total: { inputTokens: 160, outputTokens: 110, cachedInputTokens: 30 } },
        })
      start(id)
      break
    case 'turn/steer':
      if (params.input[0].text === 'expired') reject(id)
      else success(id, { turnId: params.input[0].text === 'wrong' ? 'other' : turnId })
      break
    case 'turn/interrupt':
      success(id)
      await delay(100)
      completed('interrupted')
      break
    case 'thread/read':
      if (scenario === 'wrong-path') thread.cwd = '/'
      if (scenario === 'wrong-thread') thread.id = 'not-this-thread'
      thread.turns = [turn(scenario === 'idle' ? 'inProgress' : 'completed', [message('已核对')])]
      success(id, { thread })
      break
    default:
      if (method) reject(id)
      else if (scenario !== 'unsafe' || id === 14) completed()
  }
}
