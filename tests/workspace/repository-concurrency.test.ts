import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { changeEmergency } from '../../apps/server/domain/emergency.js'
import { Planning } from '../../apps/server/domain/planning.js'
import { uid } from '../../apps/server/store/index.js'
import { planningQuery, planningStart } from '../../packages/shared/planning.js'
import { setup } from './fixture.js'

async function studio(t: TestContext) {
  const { app, w, rootId, behavior } = await setup(t, false, undefined, true)
  const { offices, queue } = app
  const { backend } = offices
  const { goals, s } = queue
  const planning = new Planning(queue, false)
  const query = (id = rootId) =>
    planningQuery.parse({
      brief: {
        request: '只读分析仓库结构和入口文件',
        context: '',
        route: 'read',
        size: 1,
        requirements: [],
        rootId: id,
      },
      inspectRepository: true,
    })
  const preview = () => planning.previewWithRepository(w, query())
  const command = async (id = rootId) => {
    const q = query(id)
    const { digest } = await planning.previewWithRepository(w, q)
    return planningStart.parse({ ...q, digest, confirm: true, commandId: uid() })
  }
  const draft = async (id = rootId) => (await planning.start(w, await command(id))).id
  const current = (id: string) => goals.current(w, id)
  const approve = (id: string) => {
    const { digest, version } = current(id)
    return goals.approve(w, id, { commandId: uid(), confirmed: true, digest, expectedVersion: version })
  }
  const clean = async () => {
    assert.equal(offices.rootBusy(rootId), false)
    assert.deepEqual(
      (await readdir(s.data)).filter((name) => name.startsWith('inspect-')),
      [],
    )
  }
  // Hold just the first snapshot export. A different project must still run
  // using the same scheduler, provider and version adapter.
  const duringExport = async (check: () => Promise<void>) => {
    const original = backend.materialize
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let notify!: () => void
    const entered = new Promise<void>((resolve) => (notify = resolve))
    backend.materialize = async (...args) => {
      backend.materialize = original
      notify()
      await gate
      return original.call(backend, ...args)
    }
    const reading = preview()
    try {
      await Promise.race([entered, reading.then(() => assert.fail('没有导出快照'))])
      assert.equal(offices.rootBusy(rootId), true)
      await check()
    } finally {
      backend.materialize = original
      release()
      await reading
    }
  }
  const reviewed = async (id: string) => {
    const end = Date.now() + 8000
    while (current(id).status === 'running' && Date.now() < end) await delay(20)
    const goal = current(id)
    assert.equal(goal.status, 'review', goal.reason)
    assert.equal(goal.usage.attempts, 1)
  }
  return {
    w,
    queue,
    offices,
    behavior,
    planning,
    query,
    command,
    draft,
    current,
    approve,
    clean,
    duringExport,
    reviewed,
  }
}

test('仓库索引 · 只暂停同项目派发，解锁后心跳自动执行一次', async (t) => {
  const { w, queue, offices, behavior, draft, current, approve, duringExport, reviewed } = await studio(t)
  const other = await offices.newProject(w, {
    name: '另一个项目',
    expectedVersion: queue.s.office(w).version,
    commandId: uid(),
  })
  const id = await draft()
  const second = await draft(other.id)
  await duringExport(async () => {
    await approve(id)
    const before = current(id)
    await approve(second)
    await reviewed(second)
    for (let i = 0; i < 3; i++) queue.goals.orchestrator.tick()
    const held = current(id)
    assert.equal(held.status, 'running')
    assert.equal(held.version, before.version)
    assert.equal(held.usage.attempts, 0)
    assert.equal(behavior.launches, 1)
  })
  await reviewed(id)
  assert.equal(behavior.launches, 2)
})

test('仓库索引 · 等待不延长授权时限，过期后解锁不派发', async (t) => {
  const { queue, behavior, draft, current, approve, duringExport } = await studio(t)
  const id = await draft()
  await duringExport(async () => {
    await approve(id)
    queue.goals.orchestrator.tick(current(id).expiresAt!)
    assert.match(current(id).reason, /超时/)
  })
  queue.goals.orchestrator.tick()
  assert.equal(current(id).status, 'blocked')
  assert.equal(current(id).usage.attempts, 0)
  assert.equal(behavior.launches, 0)
})

test('仓库索引 · 急停使在途导出失效，解除后不自动恢复目标', async (t) => {
  const { queue, w, behavior, draft, current, approve, clean, duringExport } = await studio(t)
  const id = await draft()
  const stop = (value: boolean) =>
    changeEmergency(queue, w, value, {
      commandId: uid(),
      confirmed: true,
      reason: value ? '暂停运行' : '核对完成',
      expectedVersion: value ? 0 : 1,
    })
  await assert.rejects(
    duringExport(async () => {
      await approve(id)
      queue.goals.orchestrator.tick()
      stop(true)
    }),
    /紧急停止/,
  )
  await clean()
  stop(false)
  queue.goals.orchestrator.tick()
  assert.equal(current(id).status, 'blocked')
  assert.equal(current(id).usage.attempts, 0)
  assert.equal(behavior.launches, 0)
})

test('仓库索引 · 导出失败清理目录和锁，同号重试可正常创建草稿', async (t) => {
  const { offices, planning, queue, w, command, clean, behavior } = await studio(t)
  const body = await command()
  const { backend } = offices
  const original = backend.materialize
  backend.materialize = async (...args) => {
    await original.call(backend, ...args)
    throw new Error('内部导出错误')
  }
  const failed = planning.start(w, body)
  const retry = planning.start(w, body)
  await Promise.all([failed, retry].map((result) => assert.rejects(result, /无法分析固定版本/)))
  await clean()
  assert.equal(queue.goals.list(w).length, 0)
  backend.materialize = original
  const { id } = await planning.start(w, body)
  assert.deepEqual(
    queue.goals.list(w).map((g) => g.id),
    [id],
  )
  assert.equal(behavior.launches, 0)
})

test('仓库索引 · 跨办公室拒绝读取，导出期间基线变化不保存草稿', async (t) => {
  const { offices, queue, w, behavior, query, planning, command, clean } = await studio(t)
  const other = offices.lobby().workspaces.find((office) => office.id !== w)!
  await assert.rejects(planning.previewWithRepository(other.id, query()), /不存在或不属于当前办公室/)
  const body = await command()
  const { backend } = offices
  const original = backend.inspect.bind(backend)
  let reads = 0
  backend.inspect = async (...args) => {
    const info = await original(...args)
    return ++reads === 2 ? { ...info, base: '32' + 'd'.repeat(64) } : info
  }
  await assert.rejects(planning.start(w, body), /仓库版本已变化/)
  await clean()
  assert.equal(queue.goals.list(w).length, 0)
  assert.equal(behavior.launches, 0)
})
