import { type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { createApp } from '../../apps/server/http/app.js'
import { uid, sha } from '../../apps/server/store/index.js'
import { dispatch } from '../../packages/shared/index.js'
import { layerCLI, type Call } from '../../apps/server/workspace/layer-cli.js'
import { Releases } from '../../apps/server/domain/releases.js'

// Exercise the real SQLite, scheduler, proof checks, HTTP and release flow.
// Only the external model and the LayerFS process are replaced.
export function fixture(dir: string) {
  const refs = new Map<string, string>(),
    starts = new Map<string, string>(),
    mounts = new Map<string, { ref: string; cwd: string }>()
  const save = (ref: string, cwd: string) => {
    const commit = '32' + sha(uid())
    cpSync(cwd, join(dir, commit), { recursive: true })
    refs.set(ref, commit)
    return { commit }
  }
  const state = {
    unmount: 'ok' as 'ok' | 'dirty' | 'missing-reply' | 'replaced',
    corruptMount: false,
    peak: 0,
    lost: false,
    store: false,
    publications: 0,
  }
  const call: Call = async (...args) => {
    const [kind, action, p, b, from] = args
    const option = (name: string) => {
      assert.ok(args.includes(name))
      return args[args.indexOf(name) + 1]
    }
    const ref = p + '/' + b
    switch (kind + ' ' + action) {
      case 'home init':
        return { version: '2.0.1' }
      case 'store list':
        return { items: state.store ? [{ store: 'pine', engine: 'sqlite' }] : [] }
      case 'store create':
        state.store = true
        return {}
      case 'project list':
        return {
          items: [...refs.keys()]
            .filter((key) => key.endsWith('/main'))
            .map((key) => ({ store: 'pine', project: key.slice(0, -5), state: 'ready', op: null })),
          next_cursor: null,
        }
      case 'project init':
        assert.ok(!existsSync(join(b, '.env')))
        return save(p + '/main', b)
      case 'branch get':
        return { commit: refs.get(ref) }
      case 'branch list': {
        const branch = option('--prefix')
        const key = p + '/' + branch
        return {
          items: refs.has(key)
            ? [{ branch, id: sha(key).slice(0, 34), commit: refs.get(key), forked_from: starts.get(key) }]
            : [],
          next_cursor: null,
        }
      }
      case 'workspace list': {
        const project = option('--project')
        return {
          items: [...mounts.values()].filter((m) => m.ref.startsWith(project + '/')),
          not_listed: [],
          next_cursor: null,
        }
      }
      case 'branch fork': {
        const commit = option('--at')
        assert.equal(commit, refs.get(p + '/' + from))
        assert.ok(!refs.has(ref))
        refs.set(ref, commit)
        starts.set(ref, commit)
        return { commit }
      }
      case 'workspace mount': {
        const cwd = option('--path'),
          commit = refs.get(ref)!,
          workspace = 'host:' + b
        cpSync(join(dir, commit), cwd, { recursive: true })
        if (state.corruptMount) writeFileSync(join(cwd, 'hello.txt'), 'unexpected')
        mounts.set(workspace, { ref, cwd })
        state.peak = Math.max(state.peak, mounts.size)
        return { workspace, path: cwd, commit }
      }
      case 'workspace commit': {
        const m = mounts.get(p)!
        assert.equal(option('--expected'), refs.get(m.ref))
        return save(m.ref, m.cwd)
      }
      case 'workspace unmount': {
        if (state.unmount === 'dirty') throw new Error('Dirty')
        const { cwd } = mounts.get(p)!
        for (const file of readdirSync(cwd)) rmSync(join(cwd, file), { recursive: true })
        mounts.delete(p)
        if (state.unmount === 'replaced') {
          renameSync(cwd, cwd + '.original')
          mkdirSync(cwd)
        }
        return state.unmount === 'missing-reply' ? {} : { ok: true }
      }
      case 'project export': {
        const commit = option('--at')
        assert.ok(refs.has(p + '/' + option('--branch')))
        assert.ok(!existsSync(b))
        cpSync(join(dir, commit), b, { recursive: true })
        return { commit }
      }
      case 'branch publish': {
        assert.equal(option('--expected'), refs.get(p + '/main'))
        assert.equal(option('--at'), refs.get(ref))
        state.publications++
        const result = save(p + '/main', join(dir, option('--at')))
        if (state.lost) throw new Error('lost response')
        return result
      }
      default:
        throw new Error(args.join(' '))
    }
  }
  return { call, state, mounts }
}
export async function setup(
  t: Pick<TestContext, 'after' | 'diagnostic'>,
  live = false,
  web?: string,
  site = false,
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pine-layers-'))),
    root = join(dir, 'source'),
    data = join(dir, 'office')
  mkdirSync(root)
  writeFileSync(join(root, 'hello.txt'), 'initial')
  writeFileSync(join(root, '.env'), 'excluded')
  if (site) writeFileSync(join(root, 'index.html'), '<h1>ready</h1>')
  const fake = fixture(dir)
  let count = 0
  const behavior = {
    disjoint: false,
    reportUsage: true,
    identify: true,
    prompts: [] as string[],
    reply: undefined as undefined | ((prompt: string) => string),
    tools: [] as string[][],
    interrupts: 0,
    launches: 0,
    dropReply: false,
    dropCommit: false,
    dropUnmount: false,
    saves: 0,
    publications: 0,
    barrier: undefined as undefined | ((cwd: string) => Promise<void>),
  }
  const call = live ? layerCLI(join(data, 'layerfs')) : fake.call
  const layerCall: Call = async (...args) => {
    const publish = args[0] === 'branch' && args[1] === 'publish'
    if (publish) behavior.publications++
    const save = args[0] === 'workspace' && args[1] === 'commit'
    if (save) behavior.saves++
    const result = await call(...args)
    if (args[0] === 'workspace' && args[1] === 'unmount' && behavior.dropUnmount)
      throw new Error('lost unmount response')
    if (save && behavior.dropCommit) throw new Error('lost commit response')
    if (publish && behavior.dropReply) {
      behavior.dropReply = false
      throw new Error('lost reply after publish')
    }
    return result
  }
  const start = (publicOrigin?: string) =>
    createApp({
      publicOrigin,
      data,
      web,
      grants: [{ path: root, write: true }],
      codex: true,
      layerCall,
      start(options) {
        if (behavior.identify) options.onIdentity(uid(), uid())
        assert.ok(!existsSync(join(options.cwd, '.git')))
        assert.ok(!existsSync(join(options.cwd, '.env')))
        if (live && options.write)
          assert.notEqual(
            statSync(options.cwd).dev,
            statSync(dirname(options.cwd)).dev,
            'expected a host mount',
          )
        behavior.launches++
        behavior.prompts.push(options.prompt)
        behavior.tools.push(options.tools ?? [])
        if (behavior.reportUsage) options.onUsage?.({ input: 7, output: 3, cached: 0, costUsd: 0.01 })
        if (options.write) {
          const path = join(options.cwd, 'hello.txt')
          if (behavior.disjoint) writeFileSync(join(options.cwd, 'file' + ++count + '.txt'), 'content')
          else writeFileSync(path, readFileSync(path, 'utf8') + ' ' + ++count)
        }
        return {
          result: Promise.resolve(behavior.barrier?.(options.cwd)).then(() => ({
            status: 'completed' as const,
            text: behavior.reply?.(options.prompt) ?? 'done',
          })),
          async steer() {},
          async interrupt() {
            behavior.interrupts++
          },
          dispose() {},
        }
      },
    })
  let app = await start()
  t.after(async () => {
    if (live) t.diagnostic('LayerFS test data retained for safe offline cleanup ' + dir)
    await app.api.close()
    if (!live) rmSync(dir, { recursive: true, force: true })
    else assert.deepEqual(await call('workspace', 'list'), { items: [] })
  })
  const { offices: o, queue } = app,
    s = o.store
  const w = s.transaction(() => o.create('测试', [o.lobby().available[0].id])).id
  const rootId = o.snapshot(w).roots[0].id
  const base = (await o.inspect(w, rootId, true)).info.base
  const releases = new Releases(o, queue.vault, o.backend.versions!)
  async function runAt(
    rootId: string,
    base: string,
    taskId?: string,
    decision: 'accept' | 'return' = 'accept',
    seat = 0,
    inputRevisionIds?: string[],
    review?: {
      integration: NonNullable<ReturnType<typeof dispatch.parse>['integration']>
      expectedBase: string
    },
    projectVersion?: number,
  ) {
    const employeeId = o.team(w)[seat].id
    const id = taskId ?? s.transaction(() => o.newTask(w, { employeeId, title: '修改内容' })).id
    const input = dispatch.parse({
      projectVersion,
      inputRevisionIds,
      commandId: uid(),
      expectedVersion: s.task(w, id).version,
      employeeId,
      mode: 'write',
      rootId,
      integration: review?.integration,
      expectedBase: review?.expectedBase ?? base,
      confirmWrite: true,
      confirmModel: true,
    })
    s.transaction(() => queue.dispatch(w, id, input))
    queue.kick()
    const end = Date.now() + (live ? 120000 : 10000)
    while (
      !['in_review', 'failed', 'cancelled', 'changes_requested', 'unknown'].includes(
        s.task(w, id).status,
      ) &&
      Date.now() < end
    )
      await sleep(20)
    const task = s.task(w, id)
    if (task.status !== 'in_review')
      throw new Error(
        '任务未完成 ' + JSON.stringify(s.all('SELECT status,result FROM runs WHERE task_id=?', id)),
      )
    const revisionId = task.currentRevisionId!
    const candidate = o.snapshot(w).revisions.find((r) => r.id === revisionId)!.checkpointId!
    assert.equal(candidate.length, 66)
    s.transaction(() =>
      queue.vault.decision(w, id, {
        decision,
        expectedVersion: task.version,
        revisionId,
        commandId: uid(),
        comment: '核对文件',
      }),
    )
    return {
      id,
      body: {
        commandId: uid(),
        confirmed: true as const,
        expectedVersion: s.task(w, id).version,
        revisionId,
        candidate,
        expectedMain: review?.expectedBase ?? base,
      },
    }
  }
  async function restart(between?: (data: string) => void, publicOrigin?: string) {
    await app.api.close()
    between?.(data)
    app = await start(publicOrigin)
    return app.offices
  }
  return {
    run: runAt.bind(undefined, rootId, base),
    runAt,
    w,
    releases,
    root,
    rootId,
    dir,
    ...fake,
    get app() {
      return app
    },
    restart,
    behavior,
  }
}
