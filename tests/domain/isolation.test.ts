import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { checkout, createSample } from '../../apps/server/checkout/index.js'
import { createProviderAdapter } from '../../apps/server/providers/cli.js'
import { startIsolated } from '../../apps/server/domain/isolation.js'
import { buildInContainer } from '../../apps/server/checkout/project-container.js'
import type { CodexOptions, CodexRun } from '../../apps/server/codex/index.js'
import { defaultIsolation, type IsolationPolicy } from '../../packages/shared/isolation.js'
import { defaultProject, projectNodeImage } from '../../packages/shared/project.js'
const ready =
  spawnSync('docker', ['image', 'inspect', projectNodeImage], { stdio: 'ignore', timeout: 5000 }).status ===
  0
const live = { skip: ready ? false : '本机没有固定 Node 镜像', timeout: 60000 }
const policy: IsolationPolicy = {
  ...defaultIsolation(),
  version: 1,
  ai: 'container',
  requireContainer: true,
  memoryMB: 512,
  workMB: 128,
  timeoutSec: 30,
}
async function workspace(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'pine-isolation-test-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const original = join(base, 'origin')
  const cwd = join(base, 'checkout')
  await createSample(original)
  await checkout(original, cwd)
  await writeFile(join(cwd, '.env'), 'NEVER_FORWARD')
  await writeFile(join(cwd, 'test.ts'), 'const api_key="NEVER_FORWARD"')
  const style = join(cwd, 'style.css')
  const before = await readFile(style, 'utf8')
  const options: CodexOptions = {
    provider: 'codex',
    write: true,
    prompt: '改进 style.css',
    cwd,
    tools: ['read', 'write', 'shell'],
    onIdentity() {},
    onMessage() {},
    onApproval: async () => false,
  }
  return { base, cwd, style, before, options }
}
const never = () => {
  throw new Error('不得启动模型')
}

test('通用任务经容器核验完整文字，不加载项目或执行文件提案', live, async (t) => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'pine-isolation-text-')))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const activity: unknown[] = []
  const options: CodexOptions = {
    cwd,
    provider: 'gemini',
    textOnly: true,
    write: false,
    tools: ['read'],
    prompt: '整理会议纪要\n' + '文字🌲@'.repeat(5400),
    assertOwned: async () => assert.fail('不得加载项目'),
    onApproval: async () => assert.fail('不得申请权限'),
    onIdentity() {},
    onMessage() {},
    onActivity: (event) => activity.push(event),
  }
  let launched = 0
  const start = (o: CodexOptions): CodexRun => {
    launched++
    assert.equal(o.prompt, options.prompt)
    assert.equal(o.textOnly, true)
    assert.equal(o.onProposal, undefined)
    assert.deepEqual(o.tools, ['read'])
    assert.equal(o.write, false)
    return {
      result: Promise.resolve({ status: 'completed', text: '会议结论' }),
      async interrupt() {},
      async steer() {},
      dispose() {},
    }
  }
  for (const bad of [{ ...options, tools: ['read', 'shell'] } as CodexOptions, { ...options, write: true }])
    assert.equal((await startIsolated(bad, policy, start, never).result).status, 'failed')
  assert.equal((await startIsolated(options, defaultIsolation(), start, never).result).status, 'failed')
  assert.equal(launched, 0)
  assert.deepEqual(await startIsolated(options, policy, start, never).result, {
    status: 'completed',
    text: '会议结论',
  })
  assert.deepEqual(activity, [{ type: 'snapshot', count: 1, skipped: 0, isolated: true }])
  assert.equal(launched, 1)
  assert.deepEqual(await readdir(cwd), [])
})

const content = 'h1 { color: green; }\n'
type ProposedFile = { path: string; content: string }
const mockFiles =
  (files: ProposedFile[]) =>
  (o: CodexOptions): CodexRun => {
    assert.doesNotMatch(o.prompt, /NEVER_FORWARD/)
    assert.equal(o.write, false)
    return {
      result: Promise.resolve({
        status: 'completed',
        text: JSON.stringify({ summary: '修改', files }),
      }),
      async interrupt() {},
      async steer() {},
      dispose() {},
    }
  }
const mock = (path = 'style.css') => mockFiles([{ path, content }])

test('权限缺失与容器模式禁用时拒绝执行，不在本地回退', async (t) => {
  const { options } = await workspace(t)
  let starts = 0
  const start = () => {
    starts++
    return never()
  }
  for (const input of [
    { ...options, tools: ['read'] as ['read'] },
    { ...options, tools: [] },
  ]) {
    const out = await startIsolated(input, policy, start).result
    assert.equal(out.status, 'failed')
  }
  assert.equal((await startIsolated(options, defaultIsolation(), start).result).status, 'failed')
  assert.equal(starts, 0)
})

test('隔离模型拒绝越界、只读写入和未批准的结果；中断等待审批不落盘', live, async (t) => {
  const { options, style, before } = await workspace(t)
  const result = await startIsolated(options, policy, mock('../escape.ts')).result
  assert.equal(result.status, 'failed')
  assert.match(result.text, /不安全/)
  const readonly = await startIsolated({ ...options, write: false }, policy, mock()).result
  assert.match(readonly.text, /只读/)
  const declined = await startIsolated(options, policy, mock()).result
  assert.match(declined.text, /未通过/)
  let notify = () => {}
  const pending = new Promise<void>((resolve) => {
    notify = resolve
  })
  const turn = startIsolated(
    {
      ...options,
      onApproval: () => {
        notify()
        return new Promise<boolean>(() => {})
      },
    },
    policy,
    mock(),
  )
  await Promise.race([pending, turn.result.then((r) => assert.fail(r.text))])
  await turn.interrupt()
  assert.equal((await turn.result).status, 'interrupted')
  assert.equal(await readFile(style, 'utf8'), before)
})

test('工程分工在试写与审批前整批拒绝越界提议，合法文件仍可交付', live, async (t) => {
  const { cwd, options } = await workspace(t)
  const prefix = '// existing line\n'.repeat(150)
  const source = { path: 'search.ts', content: prefix + 'export const enabled = true\n' }
  const added = { path: 'search.test.ts', content: "import './search'\n" }
  const baseline = { path: 'existing.spec.ts', content: 'throw Error()\n' }
  const original = prefix + 'export const enabled = false\n'
  let display = ''
  await writeFile(join(cwd, source.path), original)
  await writeFile(join(cwd, baseline.path), 'export {}\n')
  await writeFile(join(cwd, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  const originalEntries = (await readdir(cwd)).sort()
  const events: string[] = []
  function propose(
    writeScope: 'source' | 'tests' | undefined,
    files: ProposedFile[],
    task: { changed: string[]; integrated?: boolean; review?: boolean } = { changed: [] },
  ) {
    events.length = 0
    return startIsolated(
      {
        ...options,
        write: !task.review,
        tools: task.review ? ['read'] : options.tools,
        engineering: { writeScope, integrated: false, review: false, ...task },
        onScreen(frame) {
          display = frame.code ?? ''
        },
        onActivity(action) {
          if (action.type === 'proposal') events.push(action.stage)
        },
        async onApproval() {
          events.push('approval')
          return true
        },
      },
      policy,
      (input) => {
        events.push('model')
        return mockFiles(files)(input)
      },
    ).result
  }
  for (const [scope, legal, blocked] of [
    ['tests', added, source],
    ['source', source, added],
    ['tests', added, baseline],
    [undefined, source, baseline],
    [undefined, source, { path: 'scripts/build.ts', content: 'export {}' }],
    [undefined, source, { path: 'vite.config.ts', content: 'export default {}' }],
    [undefined, source, { path: 'packages/web/Package.json', content: '{}' }],
    [undefined, source, { path: 'pnpm-lock.yaml', content: '{}' }],
  ] as const) {
    const result = await propose(scope, [legal, blocked])
    assert.equal(result.status, 'failed', blocked.path)
    assert.match(
      result.text,
      blocked.path === 'pnpm-lock.yaml' ? /不安全路径/ : /受保护文件|授权范围/,
      blocked.path,
    )
    assert.deepEqual(events, ['model'], blocked.path)
    assert.equal(await readFile(join(cwd, source.path), 'utf8'), original)
    assert.equal(await readFile(join(cwd, baseline.path), 'utf8'), 'export {}\n')
    assert.equal(await readFile(join(cwd, 'pnpm-lock.yaml'), 'utf8'), 'lockfileVersion: 9\n')
    assert.deepEqual((await readdir(cwd)).sort(), originalEntries, blocked.path)
  }
  for (const [scope, file] of [
    ['tests', added],
    ['source', source],
  ] as const) {
    const result = await propose(scope, [file])
    assert.equal(result.status, 'completed', result.text)
    assert.deepEqual(events, ['model', 'proposed', 'staged', 'approval', 'written'])
    if (scope === 'source') assert.match(display, /第 151 行[\s\S]{0,100}enabled = true/)
    assert.equal(await readFile(join(cwd, file.path), 'utf8'), file.content)
  }
  const updated = { path: added.path, content: "import './search.ts'\n" }
  const integration = { integrated: true, changed: [source.path, added.path] }
  const integrated = await propose(undefined, [updated], integration)
  assert.equal(integrated.status, 'completed', integrated.text)
  assert.deepEqual(events, ['model', 'proposed', 'staged', 'approval', 'written'])
  assert.equal(await readFile(join(cwd, added.path), 'utf8'), updated.content)
  const verified = await propose(undefined, [], integration)
  assert.equal(verified.status, 'completed', verified.text)
  assert.deepEqual(events, ['model'])
  for (const scope of [undefined, 'tests', 'source'] as const) {
    const empty = await propose(scope, [], { changed: scope ? [] : [source.path] })
    assert.equal(empty.status, 'failed')
    assert.match(empty.text, /未提出可交付的修改/)
    assert.deepEqual(events, ['model'])
  }
  for (const task of [{ integrated: true }, { review: true }]) {
    for (const changed of [[], [source.path, '.env']]) {
      const incomplete = await propose(undefined, [], { ...task, changed })
      assert.equal(incomplete.status, 'failed')
      assert.match(incomplete.text, /快照未覆盖全部变更/)
      assert.deepEqual(events, [])
    }
  }
})

test('Claude 与 Gemini 无工具适配器使用容器筛选的快照，提议经人工确认后才落入副本', live, async (t) => {
  const { options, style, base, before } = await workspace(t)
  const binary = join(base, 'local-cli')
  await writeFile(
    binary,
    '#!' +
      process.execPath +
      '\n' +
      `
    const fs=require('node:fs'),assert=require('node:assert/strict')
    const prompt=fs.readFileSync(0,'utf8')
    assert.doesNotMatch(prompt,/NEVER_FORWARD/)
    assert.match(prompt,/style.css/)
    assert.deepEqual(fs.readdirSync(process.cwd()),[])
    const text=JSON.stringify({summary:'通过',files:[{path:'style.css',content:` +
      JSON.stringify(content) +
      `}]})
    process.stdout.write(JSON.stringify(process.env.ANTHROPIC_API_KEY?{type:'result',subtype:'success',is_error:false,result:text}:{response:text}))
  `,
    { mode: 0o700 },
  )
  const local = createProviderAdapter({
    locate: () => binary,
    key: () => 'only-for-test-fixture',
    timeout: 10000,
    approvalTimeout: 2000,
  })
  for (const provider of ['claude', 'gemini'] as const) {
    await writeFile(style, before)
    let approvals = 0
    const events: string[] = []
    const turn = startIsolated(
      {
        ...options,
        provider,
        onActivity: (e) => events.push(e.type === 'proposal' ? e.stage : e.type),
        onApproval: async (request) => {
          approvals++
          assert.equal(request.kind, 'file')
          assert.equal(await readFile(style, 'utf8'), before)
          return true
        },
      },
      policy,
      never,
      local,
    )
    const result = await turn.result
    assert.equal(result.status, 'completed', result.text)
    assert.deepEqual(events, ['snapshot', 'cli', 'proposed', 'staged', 'written'])
    assert.equal(approvals, 1)
    assert.equal(await readFile(style, 'utf8'), content)
  }
})

test('容器资源上限生效，静态项目无需 package.json 且不执行安装脚本', live, async (t) => {
  const { base } = await workspace(t)
  const src = join(base, 'static')
  await mkdir(src)
  await writeFile(join(src, 'index.html'), '<h1>静态文件</h1>')
  await writeFile(join(src, 'package-lock.json'), 'not an installable lockfile')
  const settings = { ...defaultProject(), enabled: true }
  const staticRun = await buildInContainer(src, settings, policy)
  assert.equal(
    staticRun.assets.get('index.html')?.bytes.toString(),
    '<h1>静态文件</h1>',
    staticRun.assetError,
  )
  await rm(join(src, 'package-lock.json'))
  await writeFile(
    join(src, 'package.json'),
    JSON.stringify({ name: 'isolation-case', scripts: { test: 'node verify.cjs' } }),
  )
  await writeFile(
    join(src, 'verify.cjs'),
    `
    const fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict')
    assert.equal(process.getuid(),1000)
    assert.deepEqual(Object.keys(os.networkInterfaces()).filter(key=>key!=='lo'),[])
    const stat=fs.statfsSync('/work')
    assert.equal(stat.bsize*stat.blocks,128*1024*1024)
    if(fs.existsSync('/sys/fs/cgroup/memory.max')){
      assert.equal(Number(fs.readFileSync('/sys/fs/cgroup/memory.max','utf8')),512*1024*1024)
      const [quota,period]=fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim().split(' ').map(Number)
      assert.equal(quota/period,1)
    }
  `,
  )
  const checked = await buildInContainer(src, { ...settings, pages: [], test: true }, policy)
  assert.equal(checked.results[0]?.status, 'passed', checked.results[0]?.message)
})
