import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setImmediate, setTimeout as sleep } from 'node:timers/promises'
import { uid } from '../../apps/server/store/index.js'
import { approveGoal, createGoal, defaultLimits } from '../../packages/shared/goals.js'
import { setup } from './fixture.js'

const live = process.env.PINE_LAYERFS_LIVE === '1'
const cwd = new URL('../../', import.meta.url)
const args = [
  '--import',
  'tsx',
  '--import',
  './tests/workspace/without-git.mjs',
  '--input-type=module',
  '-e',
]

async function draft(t: TestContext) {
  const f = await setup(t, live)
  const { offices, queue } = f.app
  const employeeId = offices.team(f.w)[0].id
  const input = createGoal.parse({
    commandId: uid(),
    plan: {
      title: '只读核对',
      requirement: '检查项目文件。',
      criteria: '返回检查结果。',
      constraints: '不修改源文件。',
      rootId: f.rootId,
      limits: defaultLimits(),
      nodes: [{ key: 'inspect', title: '核对文件', mode: 'read', employeeId, dependsOn: [] }],
    },
  })
  const { id } = await queue.goals.save(f.w, input)
  const [goal] = queue.goals.list(f.w)
  assert.equal(goal.status, 'draft')
  const approve = approveGoal.parse({
    commandId: uid(),
    confirmed: true,
    digest: goal.digest,
    expectedVersion: goal.version,
  })
  return { f, id, approve }
}

type Fixture = Awaited<ReturnType<typeof draft>>

// The disposable child is the sole writer. Store listeners run after COMMIT,
// so killing it on run.queued leaves the attempt durable but never started.
// The other checkpoint is a confirmed provider turn before the usage receipt.
async function interrupt({ f, id, approve }: Fixture, at: 'queued' | 'started') {
  const data = f.app.offices.store.data
  await f.app.api.close()
  const source = `
    import {createApp} from './apps/server/http/app.ts'
    const {data, root, w, id, approve, at, live} = JSON.parse(process.argv[1])
    const pending = new Map()
    let seq = 0
    process.on('message', ({key, value}) => {
      pending.get(key)(value)
      pending.delete(key)
    })
    const layerCall = live ? undefined : (...args) => new Promise(resolve => {
      pending.set(++seq, resolve)
      process.send({key:seq, args})
    })
    const {offices,queue} = await createApp({
      data, grants:[{path:root,write:true}], codex:true, layerCall,
      start(options) {
        if (at !== 'started' || options.write) throw new Error('unexpected model call')
        options.onIdentity('child-session','child-turn')
        process.kill(process.pid, 'SIGKILL')
      }
    })
    if (at === 'queued') offices.store.listeners.add(event => {
      if (event.type === 'run.queued') process.kill(process.pid, 'SIGKILL')
    })
    await queue.goals.approve(w, id, approve)
    setInterval(() => {
      const [goal] = queue.goals.list(w)
      if (goal.status !== 'running') throw new Error(goal.status + ' ' + goal.reason)
    }, 100)
  `
  const payload = JSON.stringify({ data, root: f.root, w: f.w, id, approve, at, live })
  const child = spawn(process.execPath, [...args, source, payload], {
    cwd,
    timeout: live ? 90000 : 20000,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  })
  let diagnostic = ''
  child.stderr!.on('data', (text) => (diagnostic += text))
  // The in-memory LayerFS substitute stays in its original process. In live
  // mode the child invokes LayerFS directly against the same local store.
  child.on('message', async ({ key, args }: { key: number; args: string[] }) => {
    try {
      child.send({ key, value: await f.call(...args) })
    } catch (error) {
      diagnostic += String(error)
      child.kill()
    }
  })
  const [, signal] = await once(child, 'close')
  assert.equal(signal, 'SIGKILL', diagnostic)
  const db = new DatabaseSync(join(data, 'studio.sqlite'), { readOnly: true })
  try {
    const [row, ...others] = db
      .prepare(
        `SELECT r.id,r.status,r.provider_turn_id,m.began_at
      FROM goal_attempts a JOIN runs r ON r.id=a.run_id JOIN model_runs m ON m.run_id=r.id
      WHERE a.goal_id=?`,
      )
      .all(id)
    assert.ok(row)
    assert.equal(others.length, 0)
    assert.equal(row.status, at === 'queued' ? 'queued' : 'running')
    assert.equal(row.provider_turn_id, at === 'queued' ? null : 'child-turn')
    assert.equal(row.began_at !== null, at === 'started')
    return String(row.id)
  } finally {
    db.close()
  }
}

async function settled({ f }: Fixture) {
  const end = Date.now() + (live ? 90000 : 10000)
  while (Date.now() < end) {
    const [goal] = f.app.queue.goals.list(f.w)
    if (goal.status !== 'running') return goal
    await sleep(20)
  }
  assert.fail('目标未进入复核或阻断状态。')
}

async function replay({ f, approve, id }: Fixture) {
  const { w, app } = f
  const [before] = app.queue.goals.list(w)
  await f.restart()
  assert.deepEqual(await f.app.queue.goals.approve(w, id, approve), { id })
  f.app.queue.kick()
  await setImmediate()
  assert.deepEqual(f.app.queue.goals.list(w), [before])
  for (const table of ['goal_attempts', 'goal_jobs', 'runs', 'model_runs'])
    assert.equal(f.app.offices.store.all('SELECT 1 FROM ' + table).length, 1, table)
}

test('研发目标 · 排队事务提交后进程中断，重启只执行一次', async (t) => {
  const ctx = await draft(t)
  const { f } = ctx
  const runId = await interrupt(ctx, 'queued')
  const office = await f.restart()
  const goal = await settled(ctx)
  assert.equal(goal.status, 'review', goal.reason)
  assert.equal(goal.nodes[0].runId, runId)
  assert.equal(goal.nodes[0].status, 'passed')
  assert.equal(office.store.job(f.w, runId).status, 'completed')
  assert.equal(goal.usage.attempts, 1)
  assert.equal(goal.usage.calls, 1)
  assert.equal(goal.usage.unknown, 0)
  await replay(ctx)
  assert.equal(f.behavior.launches, 1)
})

test('研发目标 · 模型接单后进程中断，重启保留未知结果并阻断重放', async (t) => {
  const ctx = await draft(t)
  const { f } = ctx
  const runId = await interrupt(ctx, 'started')
  const office = await f.restart()
  const goal = await settled(ctx)
  assert.equal(goal.status, 'blocked')
  assert.equal(goal.nodes[0].runId, runId)
  assert.equal(goal.nodes[0].status, 'blocked')
  assert.equal(office.store.job(f.w, runId).status, 'unknown')
  assert.equal(goal.usage.attempts, 1)
  assert.equal(goal.usage.calls, 1)
  assert.equal(goal.usage.unknown, 1)
  await replay(ctx)
  assert.equal(f.app.offices.store.job(f.w, runId).status, 'unknown')
  assert.equal(f.behavior.launches, 0)
})

test('研发目标 · 同一工作室只允许一个进程推进已授权计划', async (t) => {
  const ctx = await draft(t)
  const { f, id, approve } = ctx
  await f.app.queue.goals.approve(f.w, id, approve)
  assert.equal(f.app.queue.goals.list(f.w)[0].status, 'running')
  const contender = `
    import assert from 'node:assert/strict'
    import {Store} from './apps/server/store/index.ts'
    assert.throws(() => new Store(process.argv[1]), /已有服务/)
  `
  const other = spawnSync(process.execPath, [...args, contender, f.app.offices.store.data], {
    cwd,
    timeout: 20000,
    encoding: 'utf8',
  })
  assert.ifError(other.error)
  assert.equal(other.status, 0, other.stderr)
  const goal = await settled(ctx)
  assert.equal(goal.status, 'review', goal.reason)
  assert.equal(goal.usage.attempts, 1)
  assert.equal(f.behavior.launches, 1)
})

test('研发目标 · 远程模式重启阻断本地排队计划并保留历史', async (t) => {
  const ctx = await draft(t)
  const { f } = ctx
  const runId = await interrupt(ctx, 'queued')
  const office = await f.restart(undefined, 'https://pine.invalid')
  const g = await settled(ctx)
  assert.equal(g.status, 'blocked')
  assert.match(g.reason, /远程/)
  assert.equal(office.store.job(f.w, runId).status, 'interrupted')
  await f.restart()
  assert.equal(f.app.queue.goals.list(f.w)[0].status, 'blocked')
  assert.equal(f.behavior.launches, 0)
})
