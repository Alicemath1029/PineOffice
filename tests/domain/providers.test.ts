import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createSample, checkout } from '../../apps/server/checkout/index.js'
import { createProviderAdapter } from '../../apps/server/providers/cli.js'
import type { ApprovalRequest, CodexOptions } from '../../apps/server/codex/index.js'

type Provider = 'claude' | 'gemini'
const fakeKey = 'fake-unit-fixture-0123456789'
const changed = 'h1 { white-space:normal; }\n'
async function fixture(t: TestContext, textOnly = false) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'pine-provider-test-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const original = join(base, 'original'),
    cwd = join(base, 'checkout')
  if (textOnly) await mkdir(cwd)
  else {
    await createSample(original)
    await checkout(original, cwd)
    await writeFile(join(cwd, '.env'), 'shouldNeverAppear')
    await writeFile(join(cwd, 'config.ts'), 'const api_key="confidential"')
  }
  const style = join(cwd, 'style.css')
  const trace = join(base, 'trace.json')
  const binary = join(base, 'local-provider')
  await writeFile(
    binary,
    '#!' +
      process.execPath +
      '\n' +
      String.raw`
const fs=require('node:fs')
const path=require('node:path')
const args=process.argv.slice(2)
const env=process.env
const claude=!!env.ANTHROPIC_API_KEY
const payload=fs.readFileSync(0,'utf8')
const policy=args.indexOf('--policy')
const id=args[args.indexOf('--model')+1]
fs.writeFileSync(` +
      JSON.stringify(trace) +
      String.raw`,JSON.stringify({
  args,envKeys:Object.keys(env),cwd:process.cwd(),home:env.HOME,payload,pid:process.pid,
  policy:policy<0?'':fs.readFileSync(args[policy+1],'utf8'),
  settings:claude?{}:JSON.parse(fs.readFileSync(path.join(env.HOME,'.gemini/settings.json'),'utf8')),
}))
const file={path:'style.css',content:'h1 { white-space:normal; }\n'}
const proposal={summary:'完成检查',files:[file,{path:'nested/site.ts',content:'export const value = 1\n'}]}
if(id==='read')proposal.files=[]
if(id==='escape')proposal.files.push({path:'../outside.ts',content:'bad'})
if(id==='hidden')proposal.files.push({path:'.git/config.json',content:'bad'})
if(id==='secret')proposal.files.push({path:'site.ts',content:'password=test'})
if(id==='invisible')proposal.files.push({path:'config.ts',content:'overwrite'})
if(id==='repeat')proposal.files.push({path:'STYLE.CSS',content:'bad'})
if(id==='command')proposal.exec='ls'
if(id==='invalid')process.stdout.write('unterminated')
else if(id==='huge')process.stdout.write('X'.repeat(1024*1024+1))
else if(id==='sleep')setTimeout(()=>{},30000)
else if(id==='stderr'){process.stderr.write(env.GEMINI_API_KEY||env.ANTHROPIC_API_KEY);process.exit(1)}
else if(id==='leak'){proposal.summary=env.GEMINI_API_KEY||env.ANTHROPIC_API_KEY;process.stdout.write(JSON.stringify({response:JSON.stringify(proposal)}))}
else{
 const answer=id==='text'?'邀请函正文':id==='blank'?' ':JSON.stringify(proposal)
 const result=claude?{type:'result',subtype:'success',is_error:false,result:answer,usage:{input_tokens:10,output_tokens:5,cache_read_input_tokens:3,cache_creation_input_tokens:2},total_cost_usd:0.025}:
 {response:answer,stats:{models:{one:{tokens:{prompt:7,candidates:4,cached:3}},two:{tokens:{prompt:2,candidates:1,thoughts:1}}},tools:{totalCalls:id==='tool'?1:0}}}
  if(id==='missingUsage'){delete result.stats;delete result.usage}
  if(id==='tool'&&claude)result.permission_denials=[{tool_name:'Read'}]
  if(id==='badUsage'){
    if(claude)result.usage.output_tokens='bad'
    else result.stats.models.two.tokens.prompt=-1
  }
  process.stdout.write(JSON.stringify(result))
}
`,
    { mode: 0o700 },
  )
  const rt = { locate: () => binary, key: () => fakeKey, timeout: 10000, approvalTimeout: 5000 }
  const start = createProviderAdapter(rt)
  const approvals: ApprovalRequest[] = [],
    closed: string[] = [],
    events: string[] = []
  const usage: Array<{ input: number; output: number; cached: number; costUsd?: number }> = []
  const options = (provider: Provider, model: string): CodexOptions => ({
    cwd,
    prompt: '修复 style.css。 @/etc/test',
    provider,
    model,
    write: true,
    tools: ['read', 'write', 'shell'],
    onApproval: async (request) => {
      approvals.push(request)
      return true
    },
    onApprovalClosed: (id) => closed.push(id),
    onIdentity: (thread, turn) => {
      assert.ok(thread && turn)
    },
    onMessage: (msg) => events.push(msg),
    onUsage: (entry) => usage.push(entry),
    onScreen: (frame) => events.push(JSON.stringify(frame)),
  })
  const readTrace = async () =>
    JSON.parse(await readFile(trace, 'utf8')) as {
      args: string[]
      home: string
      cwd: string
      payload: string
      envKeys: string[]
      policy: string
      settings: {
        tools: { core: string[] }
        admin: { mcp: { enabled: boolean } }
        hooksConfig: { enabled: boolean }
      }
      pid: number
    }
  return { base, cwd, original, style, rt, start, options, approvals, closed, usage, events, readTrace }
}

test('Claude 和 Gemini 仅接收本轮文字，保留用量核算且拒绝工具结果', async (t) => {
  const f = await fixture(t, true)
  for (const provider of ['gemini', 'claude'] as const) {
    const o: CodexOptions = {
      ...f.options(provider, 'text'),
      textOnly: true,
      write: false,
      tools: ['read'],
      prompt: '起草邀请函 @张先生',
      assertOwned: async () => assert.fail('不得加载项目'),
    }
    const before = f.usage.length
    assert.deepEqual(await f.start(o).result, { status: 'completed', text: '邀请函正文' })
    assert.equal(f.usage.length, before + 1)
    const trace = await f.readTrace()
    assert.notEqual(trace.cwd, f.cwd)
    assert.doesNotMatch(trace.payload, /@|项目|summary|files/)
    assert.deepEqual(JSON.parse(trace.payload.split('\n').at(-1)!), { task: o.prompt })
    if (provider === 'gemini') {
      assert.deepEqual(trace.settings.tools.core, [])
      assert.match(trace.policy, /deny/)
      assert.match(trace.args[trace.args.indexOf('--prompt') + 1], /文字成果/)
    } else {
      assert.equal(trace.args[trace.args.indexOf('--tools') + 1], '')
      assert.ok(trace.args.includes('--no-session-persistence'))
    }
    for (const model of ['tool', 'blank'])
      assert.equal((await f.start({ ...o, model }).result).status, 'failed')
    assert.equal((await f.start({ ...o, write: true, tools: ['read', 'write'] }).result).status, 'failed')
  }
  assert.deepEqual(f.approvals, [])
  assert.deepEqual(await readdir(f.cwd), [])
})

for (const provider of ['gemini', 'claude'] as const) {
  test(provider + ' · 启动失败不计费，缺少用量或只返回部分有效数据时保持未知', async (t) => {
    const f = await fixture(t)
    let submissions = 0
    const onDispatch = () => {
      submissions++
    }
    const missing = createProviderAdapter({ ...f.rt, locate: () => join(f.base, 'not-installed') })
    const failed = await missing({ ...f.options(provider, 'read'), onDispatch }).result
    assert.equal(failed.status, 'failed')
    assert.equal(submissions, 0)
    for (const model of ['missingUsage', 'badUsage']) {
      await f.start({ ...f.options(provider, model), onDispatch, onApproval: async () => false }).result
    }
    assert.equal(submissions, 2)
    assert.deepEqual(f.usage, [])
  })
  test(provider + ' · 仅发送脱敏快照、无工具非交互执行、用量统计及审批后写入独立副本', async (t) => {
    const f = await fixture(t)
    const untouched = await readFile(f.style, 'utf8')
    const steps: unknown[] = []
    const result = await f.start({ ...f.options(provider, 'fixture'), onActivity: (e) => steps.push(e) })
      .result
    assert.equal((steps[0] as { type: string }).type, 'snapshot')
    assert.deepEqual(steps.slice(1), [
      { type: 'cli', provider, exit: 0 },
      { type: 'proposal', stage: 'proposed', count: 2 },
      { type: 'proposal', stage: 'written', count: 2 },
    ])
    assert.doesNotMatch(JSON.stringify(steps), /style.css|fake-unit|site.ts/)
    assert.deepEqual(result, { status: 'completed', text: '完成检查' })
    assert.equal(await readFile(f.style, 'utf8'), changed)
    assert.equal(await readFile(join(f.cwd, 'nested', 'site.ts'), 'utf8'), 'export const value = 1\n')
    assert.equal(await readFile(join(f.original, 'style.css'), 'utf8'), untouched)
    assert.equal(f.approvals.length, 1)
    assert.equal(f.approvals[0].kind, 'file')
    assert.match(f.approvals[0].summary, /style\.css/)
    assert.deepEqual(f.closed, [f.approvals[0].id])
    const trace = await f.readTrace()
    assert.ok(trace.payload.includes('style.css'))
    assert.doesNotMatch(
      trace.payload,
      /@\/etc|shouldNeverAppear|\.env|config\.ts|confidential|"path":"[^"]*\.woff2"/,
    )
    assert.doesNotMatch(
      JSON.stringify(trace.args),
      /style.css|修复|bypassPermissions|yolo|skip-permissions/,
    )
    assert.ok(!trace.envKeys.some((key) => /NODE_OPTIONS|CODEX|TOKEN/.test(key)))
    assert.notEqual(trace.cwd, f.cwd)
    await assert.rejects(readFile(join(trace.home, '.gemini', 'settings.json')), { code: 'ENOENT' })
    if (provider === 'claude') {
      assert.deepEqual(f.usage, [{ input: 15, output: 5, cached: 3, costUsd: 0.025 }])
      assert.ok(trace.args.includes('--bare') && trace.args.includes('--strict-mcp-config'))
      assert.equal(trace.args[trace.args.indexOf('--tools') + 1], '')
      assert.ok(!trace.envKeys.includes('GEMINI_API_KEY'))
    } else {
      assert.deepEqual(f.usage, [{ input: 9, output: 6, cached: 3 }])
      assert.match(trace.policy, /decision = "deny"/)
      assert.equal(trace.settings.admin.mcp.enabled, false)
      assert.equal(trace.settings.hooksConfig.enabled, false)
      assert.deepEqual(trace.settings.tools.core, [])
      assert.ok(!trace.envKeys.includes('ANTHROPIC_API_KEY'))
    }
    assert.ok(!f.events.join('').includes(fakeKey))
  })
}

test('CLI 拒绝越权、未授权、异常输出、敏感内容与路径穿透', async (t) => {
  const f = await fixture(t)
  const original = await readFile(f.style, 'utf8')
  const read = f.options('gemini', 'read')
  const readonly: CodexOptions = { ...read, write: false, tools: ['read'] }
  for (const tools of [undefined, [], ['read'], ['write']] as const) {
    const outcome = await f.start({ ...read, tools: tools ? [...tools] : undefined }).result
    assert.match(outcome.text, /权限/)
  }
  await assert.rejects(f.readTrace(), { code: 'ENOENT' })
  assert.match(
    (await createProviderAdapter({ ...f.rt, locate: () => undefined })(read).result).text,
    /未找到 Gemini CLI/,
  )
  assert.match(
    (await createProviderAdapter({ ...f.rt, key: () => undefined })(read).result).text,
    /GEMINI_API_KEY/,
  )
  assert.equal((await f.start(readonly).result).status, 'completed')
  assert.match((await f.start({ ...readonly, model: 'attempt' }).result).text, /只读/)
  for (const model of [
    'escape',
    'hidden',
    'secret',
    'invisible',
    'repeat',
    'command',
    'invalid',
    'huge',
    'stderr',
    'leak',
    'tool',
    '--malicious',
  ]) {
    const result = await f.start(f.options('gemini', model)).result
    assert.equal(result.status, 'failed', model)
    assert.ok(!result.text.includes(fakeKey))
    assert.ok(!result.text.includes(f.base))
  }
  assert.equal(f.approvals.length, 0)
  assert.equal(await readFile(f.style, 'utf8'), original)
  await assert.rejects(readFile(join(f.base, 'outside.ts')), { code: 'ENOENT' })
})

test('CLI 拒绝审批、超时、停止、写入前链接替换，不修改原仓库', async (t) => {
  const f = await fixture(t)
  const original = await readFile(f.style, 'utf8')
  const write = f.options('claude', 'write')
  assert.match((await f.start({ ...write, onApproval: async () => false }).result).text, /未获批准/)
  const never = () => new Promise<boolean>(() => {})
  const expire = createProviderAdapter({ ...f.rt, approvalTimeout: 40 })
  assert.match((await expire({ ...write, onApproval: never }).result).text, /过期/)
  let offered!: () => void
  const notification = new Promise<void>((resolve) => {
    offered = resolve
  })
  const pending = f.start({
    ...write,
    onApproval: () => {
      offered()
      return never()
    },
  })
  await notification
  await pending.interrupt()
  assert.equal((await pending.result).status, 'interrupted')
  const timed = createProviderAdapter({ ...f.rt, timeout: 300 })(f.options('gemini', 'sleep'))
  await assert.rejects(timed.steer('补充'), /不支持/)
  assert.match((await timed.result).text, /超时/)
  const running = f.start(f.options('claude', 'sleep'))
  await sleep(150)
  await running.interrupt()
  assert.equal((await running.result).status, 'interrupted')
  running.dispose()
  const race = await f.start({
    ...write,
    onApproval: async () => {
      await symlink(f.original, join(f.cwd, 'nested'))
      return true
    },
  }).result
  assert.equal(race.status, 'failed')
  assert.equal(await readFile(f.style, 'utf8'), original)
  await assert.rejects(readFile(join(f.original, 'site.ts')), { code: 'ENOENT' })
})

test('CLI 先读需求点名的源码，保留 task 文件并排除独立密钥前缀', async (t) => {
  const { contextFor } = await import('../../apps/server/providers/cli-files.js')
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'pine-priority-')))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const target = 'task-list.tsx'
  const ref = 'mobile-progress.spec.ts'
  const key = 'sk-' + fakeKey
  for (const [path, code] of [
    ['main.ts', 'export {}'],
    [target, 'export const group = "task-assignee"'],
    [ref, 'export {}'],
    [key + '.ts', 'export {}'],
    ['config.ts', 'export const example = "' + key + '"'],
  ])
    await writeFile(join(cwd, path), code)
  const ctx = await contextFor(
    cwd,
    target + ' ' + ref,
    true,
    () => {},
    async () => {},
  )
  assert.deepEqual([...ctx.files.keys()], [target, ref, 'main.ts'])
  assert.equal(ctx.prompt.includes(key), false)
})
