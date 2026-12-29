import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createAdapter, type CodexOptions } from '../../apps/server/codex/adapter.js'
import { type ApprovalRequest } from '../../apps/server/codex/index.js'
import { runtime } from '../../apps/server/codex/session.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((ok) => {
    resolve = ok
  })
  return { promise, resolve }
}

const fixture = fileURLToPath(new URL('./fixtures/server.mjs', import.meta.url))
function setup(t: TestContext, scenario: string) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pine.codex.')))
  const log = join(cwd, 'trace.jsonl')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const launches: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = []
  const adapter = createAdapter({
    ...runtime,
    rpcTimeout: scenario === 'no-ack' ? 300 : 5000,
    runTimeout: 10000,
    approvalTimeout: scenario === 'timeout' ? 150 : 3000,
    launch(dir, args, env) {
      launches.push({ args, env })
      return spawn(process.execPath, [fixture, ...args], {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: { MOCK_CASE: scenario, MOCK_TRACE: log },
      })
    },
  })
  const identities: unknown[] = []
  const activities: string[] = []
  const pending: ApprovalRequest[] = []
  const closed: string[] = []
  const ready = deferred<void>()
  const asked = deferred<ApprovalRequest>()
  const decision = deferred<boolean>()
  const trace = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  const run = (write = false, overrides: Partial<CodexOptions> = {}) => {
    const handle = adapter.startCodex({
      cwd,
      write,
      prompt: '检查商品页',
      onIdentity(thread, turn) {
        identities.push([thread, turn])
        if (turn) ready.resolve()
      },
      onMessage(message) {
        activities.push(message)
      },
      onApproval(request) {
        pending.push(request)
        asked.resolve(request)
        return decision.promise
      },
      onApprovalClosed(id) {
        closed.push(id)
      },
      ...overrides,
    })
    t.after(() => handle.dispose())
    return handle
  }
  return {
    cwd,
    run,
    adapter,
    identities,
    activities,
    pending,
    closed,
    decision,
    ready: ready.promise,
    asked: asked.promise,
    trace,
    launches,
  }
}

test('通用文字会话禁用工具、网络、续接和项目上下文，拒绝越权事件', async (t) => {
  const options: Partial<CodexOptions> = { textOnly: true, prompt: '整理会议纪要', tools: ['read'] }
  const f = setup(t, 'early')
  assert.deepEqual(await f.run(false, options).result, { status: 'completed', text: '提前到达的回复' })
  const trace = f.trace()
  const thread = trace.find((e) => e.method === 'thread/start').params
  assert.equal(thread.ephemeral, true)
  assert.equal(thread.approvalPolicy, 'never')
  assert.match(thread.developerInstructions, /文字材料/)
  assert.doesNotMatch(thread.developerInstructions, /项目|仓库/)
  const turn = trace.find((e) => e.method === 'turn/start').params
  assert.deepEqual(turn.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.deepEqual(turn.input, [{ type: 'text', text: options.prompt, text_elements: [] }])
  for (const flag of [
    'features.shell_tool=false',
    'features.unified_exec=false',
    'features.computer_use=false',
    'web_search="disabled"',
  ])
    assert.ok(f.launches[0].args.includes(flag))
  // Its trace file now makes this an invalid work directory.
  assert.equal((await f.run(false, options).result).status, 'failed')
  assert.equal(f.launches.length, 1)

  const invalid = setup(t, 'early')
  assert.equal((await invalid.run(true, options).result).status, 'failed')
  assert.equal((await invalid.run(false, { ...options, tools: ['read', 'shell'] }).result).status, 'failed')
  assert.equal(
    (
      await invalid.run(false, {
        ...options,
        resume: { threadId: 'other', input: 1, output: 1, cached: 0 },
      }).result
    ).status,
    'failed',
  )
  assert.equal((await invalid.run(false, { ...options, onProposal() {} }).result).status, 'failed')
  assert.equal(invalid.launches.length, 0)
  assert.equal((await setup(t, 'persisted').run(false, options).result).status, 'failed')
  assert.equal((await setup(t, 'network').run(false, options).result).status, 'failed')
  assert.equal((await setup(t, 'monitor').run(false, options).result).status, 'unknown')
  assert.deepEqual(await setup(t, 'text-limit').run(false, options).result, {
    status: 'completed',
    text: '🌲'.repeat(4000),
  })
  for (const scenario of ['text-over', 'text-over-stream']) {
    const result = await setup(t, scenario).run(false, options).result
    assert.equal(result.status, 'failed')
    assert.match(result.text, /8000/)
  }
  assert.equal((await setup(t, 'text-over').run().result).status, 'completed')
})

test('Codex 工位只显示本轮程序名、退出码和文件操作计数，不透出命令、工具输出和隐藏推理', async (t) => {
  const f = setup(t, 'monitor')
  const activity: unknown[] = [],
    frames: unknown[] = []
  const result = await f.run(true, { onActivity: (v) => activity.push(v), onScreen: (v) => frames.push(v) })
    .result
  assert.equal(result.status, 'completed')
  assert.deepEqual(activity, [
    { type: 'command', started: true, program: 'git', exit: undefined },
    { type: 'command', started: false, program: 'git', exit: 2 },
    { type: 'files', state: 'completed', added: 1, updated: 0, removed: 1 },
    { type: 'diff', files: 1 },
  ])
  assert.doesNotMatch(JSON.stringify({ activity, frames }), /raw-secret/)
})

test('隔离交付的原文只供服务端校验，超过展示长度仍保留完整内容，禁用执行工具和原生恢复', async (t) => {
  const f = setup(t, 'proposal')
  let raw = ''
  const onProposal = (text: string) => {
    raw = text
  }
  const blocked = await f.run(true, { onProposal, tools: ['read', 'write'] }).result
  assert.equal(blocked.status, 'failed')
  assert.equal(f.launches.length, 0)
  const result = await f.run(false, { onProposal, tools: ['read'] }).result
  assert.equal(result.status, 'completed')
  assert.equal(f.trace().find((x) => x.method === 'thread/start').params.ephemeral, true)
  assert.equal(f.launches[0].args.includes('features.shell_tool=false'), true)
  assert.doesNotMatch(result.text, /style\.css|green/)
  assert.equal(JSON.parse(raw).files[0].content, 'h1 { color: green; }\n'.repeat(800))
})

test('握手失败不发模型请求，计量拒绝时不能提交，异常用量不会伪报为零', async (t) => {
  let submits = 0
  const onDispatch = () => {
    submits++
  }
  const blocked = setup(t, 'external')
  assert.equal((await blocked.run(false, { onDispatch }).result).status, 'failed')
  assert.equal(submits, 0)
  const denied = setup(t, 'normal')
  assert.equal(
    (
      await denied.run(false, {
        onDispatch() {
          throw new Error('拒绝提交')
        },
      }).result
    ).status,
    'failed',
  )
  assert.equal(
    denied.trace().some((x) => x.method === 'turn/start'),
    false,
  )
  const malformed = setup(t, 'invalid-usage')
  const usage: unknown[] = []
  const result = await malformed.run(false, { onDispatch, onUsage: (value) => usage.push(value) }).result
  assert.equal(result.status, 'completed')
  assert.equal(submits, 1)
  assert.deepEqual(usage, [])
})

test('握手后才开始线程。分片 UTF-8、其它轮次和内部消息均不会污染本轮回复', async (t) => {
  const f = setup(t, 'normal')
  const run = f.run()
  assert.deepEqual(await run.result, { status: 'completed', text: '检查完毕' })
  assert.deepEqual(f.activities, ['正在执行本地检查'])
  assert.deepEqual(f.identities, [
    ['thread_A', undefined],
    ['thread_A', 'turn_A'],
  ])
  const events = f.trace()
  assert.deepEqual(
    events.map((e) => e.method),
    ['initialize', 'initialized', 'config/read', 'thread/start', 'mcpServerStatus/list', 'turn/start'],
  )
  assert.equal(events[0].params.capabilities.experimentalApi, false)
  assert.equal(events[3].params.sandbox, 'read-only')
  assert.equal(events[3].params.approvalPolicy, 'never')
  assert.deepEqual(events[5].params.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.equal(events[5].params.threadId, 'thread_A')
  assert.deepEqual(events[5].params.input, [{ type: 'text', text: '检查商品页', text_elements: [] }])
  assert.ok(f.launches[0].args.includes('features.hooks=false'))
  assert.ok(f.launches[0].args.includes('allow_login_shell=false'))
  assert.ok(f.launches[0].args.includes('web_search="disabled"'))
  const allowed = [
    'HOME',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'TERM',
    'SystemRoot',
    'LOCALAPPDATA',
    'USERPROFILE',
    'CODEX_HOME',
    'PATH',
  ]
  assert.ok(Object.keys(f.launches[0].env).every((k) => allowed.includes(k)))
  await assert.rejects(run.steer('已过期'))
})

test('只读模式无权审批。写任务仅接受单次允许，且线程与单轮均固定权限', async (t) => {
  const read = setup(t, 'readonly')
  assert.equal((await read.run().result).status, 'completed')
  assert.equal(read.pending.length, 0)
  assert.deepEqual(read.trace().at(-1), { id: 8, result: { decision: 'decline' } })
  const write = setup(t, 'command')
  const handle = write.run(true)
  const approval = await write.asked
  assert.ok(approval.expiresAt > Date.now())
  assert.match(approval.summary, /\/bin\/pwd/)
  assert.equal(approval.requestId, '8')
  assert.ok(approval.connectionEpoch)
  write.decision.resolve(true)
  assert.equal((await handle.result).status, 'completed')
  assert.deepEqual(write.closed, [approval.id])
  const frames = write.trace()
  assert.equal(frames[3].params.sandbox, 'workspace-write')
  assert.equal(frames[3].params.approvalPolicy, 'on-request')
  assert.deepEqual(frames[5].params.sandboxPolicy, {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true,
  })
  assert.deepEqual(frames.at(-1), { id: 8, result: { decision: 'accept' } })
})

test('文件审批须由本轮文件事件确认范围。拒绝上级路径、符号链接和没有对应变更的请求', async (t) => {
  const f = setup(t, 'file')
  const handle = f.run(true)
  const approval = await f.asked
  assert.equal(approval.kind, 'file')
  assert.equal(approval.summary, '修改 web/index.html')
  assert.doesNotMatch(JSON.stringify(approval), /raw-secret/)
  f.decision.resolve(false)
  assert.equal((await handle.result).status, 'completed')
  assert.deepEqual(f.trace().at(-1), { id: 'edit-123', result: { decision: 'decline' } })
  for (const scenario of ['link', 'escaped-file']) {
    const h = setup(t, scenario)
    if (scenario === 'link') symlinkSync(tmpdir(), join(h.cwd, 'escape'), 'dir')
    assert.equal((await h.run(true).result).status, 'completed')
    assert.equal(h.pending.length, 0)
    assert.equal(h.trace().at(-1).result.decision, 'decline')
  }
})

test('跨会话、越权、网络、额外权限、工具调用和未知方法默认拒绝，保留传入 RPC id', async (t) => {
  const f = setup(t, 'unsafe')
  assert.equal((await f.run(true).result).status, 'completed')
  assert.equal(f.pending.length, 0)
  const replies = f.trace().filter((e) => !e.method)
  assert.equal(replies.length, 14)
  assert.deepEqual(
    replies.map((e) => e.id),
    Array.from({ length: 14 }, (_, i) => i + 1),
  )
  for (const i of [0, 1, 2, 3, 4, 5, 6, 11, 12, 13])
    assert.deepEqual(replies[i].result, { decision: 'decline' })
  assert.deepEqual(replies[7].result, { permissions: {}, scope: 'turn' })
  assert.equal(replies[8].result.action, 'decline')
  assert.equal(replies[9].result.success, false)
  assert.equal(replies[10].error.code, -32601)
})

test('超时、服务端撤销、断线和重号使旧审批失效，旧决定不会写进新连接', async (t) => {
  const epochs = new Set<string>()
  for (const reason of ['timeout', 'cancelled-request', 'disconnect', 'duplicate']) {
    const f = setup(t, reason)
    const handle = f.run(true)
    const request = await f.asked
    epochs.add(request.connectionEpoch)
    if (reason === 'disconnect') handle.dispose()
    assert.equal((await handle.result).status, reason === 'disconnect' ? 'unknown' : 'completed')
    f.decision.resolve(true)
    await Promise.resolve()
    assert.deepEqual(f.closed, [request.id])
    const decisions = f
      .trace()
      .filter((e) => !e.method)
      .map((e) => e.result.decision)
    assert.deepEqual(decisions, reason === 'timeout' || reason === 'duplicate' ? ['decline'] : [])
  }
  assert.equal(epochs.size, 4)
})

test('追加绑定 expectedTurnId，过期不重试。中止受理后继续等待最终状态', async (t) => {
  const f = setup(t, 'steer'),
    h = f.run()
  await assert.rejects(h.steer('尚未开始'))
  await f.ready
  await h.steer('同时检查桌面')
  await assert.rejects(h.steer('expired'), /已结束/)
  await assert.rejects(h.steer('wrong'), /已结束/)
  await Promise.all([h.interrupt(), h.interrupt()])
  await assert.rejects(h.steer('停止中'))
  assert.equal(await Promise.race([h.result, delay(10, 'waiting')]), 'waiting')
  assert.equal((await h.result).status, 'interrupted')
  const events = f.trace()
  assert.equal(events.filter((e) => e.method === 'turn/start').length, 1)
  const steer = events.filter((e) => e.method === 'turn/steer')
  assert.equal(steer.length, 3)
  assert.equal(steer[0].params.expectedTurnId, 'turn_A')
  assert.equal(steer[0].params.threadId, 'thread_A')
  assert.deepEqual(
    events.filter((e) => e.method === 'turn/interrupt').map((e) => e.params),
    [{ threadId: 'thread_A', turnId: 'turn_A' }],
  )
})

test('派发前停止不消耗模型轮次，进程故障或握手超时可确定失败', async (t) => {
  const f = setup(t, 'idle')
  const h = f.run()
  await h.interrupt()
  assert.equal((await h.result).status, 'interrupted')
  assert.equal(f.identities.length, 0)
  for (const scenario of ['dead', 'no-ack', 'rejected', 'failed']) {
    const r = await setup(t, scenario).run().result
    assert.equal(r.status, 'failed', scenario)
    assert.doesNotMatch(r.text, /raw-secret/)
  }
})

test('启动应答前到达的事件仅在 id 核对后使用。断线、旧协议和破损帧不会触发重派', async (t) => {
  const early = setup(t, 'early')
  assert.deepEqual(await early.run().result, { status: 'completed', text: '提前到达的回复' })
  for (const scenario of ['lost-start', 'lost', 'legacy', 'oversized', 'malformed', 'conflict']) {
    const f = setup(t, scenario)
    const r = await f.run().result
    assert.equal(r.status, 'unknown', scenario)
    assert.equal(f.trace().filter((e) => e.method === 'turn/start').length, 1)
    assert.doesNotMatch(r.text, /raw-secret/)
    if (scenario === 'lost-start') assert.deepEqual(f.identities, [['thread_A', undefined]])
  }
})

test('核对只读取给定会话与轮次。目录、线程、轮次不同或尚无终态时保持未知', async (t) => {
  for (const scenario of ['normal', 'wrong-path', 'wrong-thread', 'idle', 'dead']) {
    const f = setup(t, scenario)
    const result = await f.adapter.inspectTurn(f.cwd, 'thread_A', 'turn_A')
    if (scenario === 'normal') assert.deepEqual(result, { status: 'completed', text: '已核对' })
    else assert.equal(result.status, 'unknown')
    const methods = f.trace().map((e) => e.method)
    assert.ok(methods.every((m) => ['initialize', 'initialized', 'config/read', 'thread/read'].includes(m)))
    if (scenario !== 'dead')
      assert.deepEqual(f.trace().at(-1).params, { threadId: 'thread_A', includeTurns: true })
  }
  const missing = setup(t, 'normal')
  assert.equal((await missing.adapter.inspectTurn(missing.cwd, 'thread_A', 'missing')).status, 'unknown')
})

test('检查生效配置，显式关闭预装 MCP。根目录、工具或网络偏离时禁止发送模型请求', async (t) => {
  const withTools = setup(t, 'mcp')
  assert.equal((await withTools.run().result).status, 'completed')
  assert.equal(withTools.launches.length, 2)
  assert.equal(withTools.trace().filter((e) => e.method === 'initialize').length, 2)
  assert.equal(withTools.trace().filter((e) => e.method === 'turn/start').length, 1)
  for (const scenario of ['stubborn', 'external', 'network', 'roots', 'tools', 'wrong-path']) {
    const f = setup(t, scenario)
    assert.equal((await f.run(scenario === 'roots').result).status, 'failed', scenario)
    assert.equal(f.trace().filter((e) => e.method === 'turn/start').length, 0)
  }
})

test('清除常见密钥、令牌及本机真实路径，回调失败时保留未核对状态', async (t) => {
  const f = setup(t, 'secrets')
  const r = await f.run().result
  assert.equal(r.status, 'completed')
  assert.doesNotMatch(r.text, /raw-secret/)
  assert.equal(r.text.includes(f.cwd), false)
  assert.match(r.text, /\.\/index.html/)
  const pending = setup(t, 'idle')
  const result = await pending.run(false, {
    onIdentity(_thread, turn) {
      if (turn) throw Error('raw-secret')
    },
  }).result
  assert.equal(result.status, 'unknown')
  assert.doesNotMatch(result.text, /raw-secret/)
})

test('预设模型失效时在启动前核对账号默认模型，执行时被拒不会自动换模型重试', async (t) => {
  const fallback = setup(t, 'retired')
  assert.equal((await fallback.run().result).status, 'completed')
  assert.equal(fallback.trace().find((x) => x.method === 'thread/start').params.model, 'current')
  assert.match(fallback.activities[0], /默认模型/)
  const rejected = setup(t, 'unsupported')
  const result = await rejected.run().result
  assert.equal(result.status, 'failed')
  assert.match(result.text, /不支持所选模型/)
  assert.doesNotMatch(result.text, /raw-secret/)
  assert.equal(rejected.trace().filter((e) => e.method === 'turn/start').length, 1)
})

test('原生对话续接须核对线程、权限与目录，只计新增用量', async (t) => {
  const f = setup(t, 'resume')
  const usage: unknown[] = []
  const handle = f.run(false, {
    resume: { threadId: 'thread_A', input: 60, output: 100, cached: 12 },
    onUsage: (x) => usage.push(x),
  })
  assert.equal((await handle.result).status, 'completed')
  assert.deepEqual(usage, [{ input: 100, output: 10, cached: 18 }])
  assert.equal(f.trace().filter((x) => x.method === 'thread/resume').length, 1)
  assert.equal(f.trace().filter((x) => x.method === 'thread/start').length, 0)
  const other = setup(t, 'normal')
  assert.equal(
    (await other.run(false, { resume: { threadId: 'other', input: 0, output: 0, cached: 0 } }).result)
      .status,
    'failed',
  )
  assert.ok(!other.trace().some((x) => x.method === 'turn/start'))
})
