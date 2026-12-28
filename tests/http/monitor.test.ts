import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client, setup, id, scope, denied } from './client.js'
import { createApp } from '../../apps/server/http/app.js'
import type { ScreenFrame } from '../../packages/shared/index.js'

const endpoint = (w: string, run: string) => scope(w) + '/runs/' + run + '/monitor'
async function frame(c: Client, w: string, run: string) {
  const f = await c.json<ScreenFrame>(c.get(endpoint(w, run)))
  const steps = f.steps!
  assert.ok(steps.length > 0 && steps.length <= 80)
  assert.ok(
    steps.every(
      (e, i) =>
        Number.isSafeInteger(e.at) &&
        e.at > 0 &&
        e.at <= Date.now() + 1 &&
        (!i || steps[i - 1].at <= e.at) &&
        e.text.length <= 160 &&
        ['phase', 'tool', 'change', 'check', 'result'].includes(e.kind),
    ),
  )
  assert.ok(f.code.length <= 12000 && f.terminal.length <= 4000)
  return { ...f, steps }
}

test('工位按运行区分基线、开发、复测和报告，返工及重启后仍使用当轮补丁', { timeout: 90000 }, async (t) => {
  const { client: c, boot } = await setup(t)
  await c.login()
  const w = (await c.lobby()).workspaces[0].id
  const other = await c.create('其他项目')
  const { path, body } = await c.sample(w)
  const { id: first } = await c.json<{ id: string }>(c.write(path, { ...body, sampleFix: false }), 202)
  await denied(c.request(endpoint(w, first)), 401)
  await denied(c.get(endpoint(other, first)), 404)
  const s = await c.until(w, (state) => state.tasks[0].status === 'in_review')
  const t1 = s.tasks[0]
  const qa = s.runs.find((r) => r.kind === 'verification')!
  const baseline = s.runs.find((r) => r.mode === 'verify' && r.kind === 'review')!
  const delivery = s.runs.find((r) => r.mode === 'report')!
  const a = await frame(c, w, first)
  const b = await frame(c, w, qa.id)
  const d = await frame(c, w, delivery.id)
  const original = await frame(c, w, baseline.id)
  assert.match(a.code, /style\.css/)
  assert.match(a.code, /font-size: 37px/)
  assert.ok(a.steps.some((e) => e.kind === 'change' && e.text.includes('1 个文件')))
  assert.ok(!a.steps.some((e) => e.kind === 'check'))
  assert.equal(b.code, '')
  assert.ok(
    b.steps.some((e) => e.kind === 'check' && e.text.includes('补丁重建') && e.text.includes('通过')),
  )
  assert.ok(
    b.steps.some((e) => e.kind === 'check' && e.text.includes('手机端') && e.text.includes('未通过')),
  )
  assert.ok(!b.steps.some((e) => e.kind === 'change'))
  assert.ok(original.steps.some((e) => e.text.includes('复现基线')))
  assert.ok(!original.steps.some((e) => e.text.includes('补丁重建')))
  assert.equal(d.code, '')
  assert.ok(d.steps.some((e) => e.kind === 'phase' && e.text.includes('验证报告')))
  assert.ok(d.steps.some((e) => e.kind === 'result' && e.text.includes('未通过')))
  await c.json(
    c.write(scope(w) + '/tasks/' + t1.id + '/decision', {
      commandId: id(),
      decision: 'return',
      comment: '修复手机标题',
      revisionId: t1.currentRevisionId,
      expectedVersion: t1.version,
    }),
  )
  const next = await c.sample(w)
  const { id: second } = await c.json<{ id: string }>(c.write(next.path, next.body), 202)
  await c.until(w, (state) => state.tasks[0].status === 'in_review')
  const updated = await frame(c, w, second)
  assert.match(updated.code, /white-space: normal/)
  assert.doesNotMatch(updated.code, /font-size: 37px/)
  assert.deepEqual(await frame(c, w, first), a)
  // A pre-monitor run has only the legacy phase events and recorded verdicts.
  c.app.offices.store.run("DELETE FROM events WHERE run_id=? AND type='monitor.check'", baseline.id)
  await c.app.api.close()
  const restored = await boot()
  await restored.login()
  assert.deepEqual(await frame(restored, w, first), a)
  assert.deepEqual(await frame(restored, w, qa.id), b)
  assert.deepEqual(await frame(restored, w, delivery.id), d)
  assert.deepEqual(await frame(restored, w, second), updated)
  const old = await frame(restored, w, baseline.id)
  assert.ok(
    old.steps.some((e) => e.kind === 'check' && e.text.includes('手机端') && e.text.includes('未通过')),
  )
})

test('工具事件有界，工位历史仅保留安全元数据，不重放模型内容、命令参数或输出', async (t) => {
  const { client, config, boot } = await setup(t)
  await client.app.api.close()
  const privateText = 'forbidden-private-material'
  const app = await createApp({
    ...config,
    codex: true,
    start(o) {
      o.onIdentity(id(), id())
      o.onMessage(privateText)
      o.onScreen?.({
        terminal: '$ git …\n' + privateText + '\n进程退出 · 1',
        code:
          'diff --git a/.env b/.env\n+' +
          privateText +
          '\ndiff --git a/ui.ts b/ui.ts\n+color: blue\n+api_key=' +
          privateText,
        steps: [{ kind: 'phase', at: 0, text: privateText }],
      })
      o.onActivity?.({ type: 'command', program: 'git', started: true })
      o.onActivity?.({ type: 'command', program: privateText, started: false, exit: 1 })
      o.onActivity?.({ type: 'files', state: 'completed', added: 1, updated: 1, removed: 0 })
      for (let i = 0; i < 300; i++) o.onActivity?.({ type: 'diff', files: i + 1 })
      return {
        result: Promise.resolve({ status: 'completed' as const, text: privateText }),
        async interrupt() {},
        async steer() {},
        dispose() {
          o.onScreen?.({ terminal: '$ ls …', code: privateText })
          o.onMessage('正在整理回复')
        },
      }
    },
  })
  const c = new Client(app, await app.api.listen({ host: '127.0.0.1', port: 0 }))
  let key: string, w: string, current: Awaited<ReturnType<typeof frame>>
  try {
    await c.login()
    w = (await c.lobby()).workspaces[0].id
    const { path, body } = await c.sample(w)
    key = (
      await c.json<{ id: string }>(
        c.write(path, {
          ...body,
          mode: 'read',
          confirmWrite: false,
          confirmModel: true,
          instruction: privateText,
        }),
        202,
      )
    ).id
    await c.until(w, (state) => state.tasks[0].status === 'answered')
    current = await frame(c, w, key)
    assert.equal(current.terminal, '$ git …\n进程退出 · 1')
    assert.match(current.code, /color: blue/)
    assert.ok(!JSON.stringify(current).includes(privateText))
    assert.ok(!(await c.snapshot(w)).events.some((e) => e.message.includes(privateText)))
    assert.ok(current.steps.some((e) => e.kind === 'tool' && e.text.includes('git')))
    assert.ok(current.steps.some((e) => e.kind === 'tool' && e.text.includes('退出码 1')))
    assert.ok(current.steps.some((e) => e.kind === 'change' && e.text.includes('新增 1，修改 1')))
    assert.equal(current.steps.at(-1)?.kind, 'result')
    assert.ok(
      app.offices.store.need<{ n: number }>(
        "SELECT count(*) n FROM events WHERE run_id=? AND type LIKE 'monitor.%'",
        key,
      ).n <= 60,
    )
  } finally {
    await app.api.close()
  }
  const restored = await boot()
  await restored.login()
  const history = await frame(restored, w, key)
  assert.deepEqual(history.steps, current.steps)
  assert.ok(!JSON.stringify(history).includes(privateText))
})
