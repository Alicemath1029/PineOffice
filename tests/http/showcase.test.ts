import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { ShowcasePage } from '../../packages/shared/showcase.js'
import { setup as setupWorkspace } from '../workspace/fixture.js'
import { Client, denied, id, scope, sessionPath, setup } from './client.js'

const gallery = (w: string) => scope(w) + '/showcase'
const page = (c: Client, w: string, query = '') => c.json<ShowcasePage>(c.get(gallery(w) + query))
const pin = (itemId: string | null, expectedVersion = 0) => ({ itemId, expectedVersion, commandId: id() })
const current = async (c: Client, w: string) =>
  (await c.lobby()).workspaces.find((a) => a.id === w)!.showcase
const empty = { count: 0, review: 0, pinned: false, version: 0, display: null }

async function guest(owner: Client, w: string, role: 'editor' | 'viewer') {
  const { key } = await owner.json<{ key: string }>(
    owner.write(scope(w) + '/accounts', { role, name: role, days: 1, commandId: id() }),
  )
  const c = new Client(owner.app, owner.origin)
  const login = await c.write(sessionPath, { ticket: key })
  c.csrf = ((await login.json()) as { csrf: string }).csrf
  c.cookie = login.headers.get('set-cookie')!.split(';')[0]
  return c
}

test(
  '产物中心从真实交付读取版本和证据，历史上屏只影响展示，重启后保留指定版本',
  { timeout: 60000 },
  async (t) => {
    const { client: c, boot } = await setup(t)
    await c.login()
    const w = (await c.lobby()).workspaces[0].id,
      other = await c.create('另一办公室')
    assert.deepEqual(await current(c, w), empty)
    assert.deepEqual((await page(c, w)).groups, [])
    const { task, path, body } = await c.sample(w)
    await c.json(c.write(path, body), 202)
    const snapshot = await c.until(w, (s) => s.tasks[0].status === 'in_review')
    const candidate = snapshot.tasks[0].currentRevisionId
    assert.ok(candidate)
    const list = await page(c, w)
    assert.equal(list.summary.count, 4)
    assert.equal(list.summary.review, 1)
    assert.deepEqual(list.summary, await current(c, w))
    assert.deepEqual(
      list.groups.map(([head]) => head.kind),
      ['preview', 'code', 'checks', 'report'],
    )
    assert.doesNotMatch(
      JSON.stringify(list),
      /relative_path|relativePath|resultJson|instruction|providerTurnId/,
    )
    const [[image, baseline], [code], [suite], [report]] = list.groups
    assert.equal(image.current, true)
    assert.equal(image.taskId, task.id)
    assert.equal(image.revisionId, candidate)
    assert.equal(image.runId, suite.runId)
    assert.equal(baseline.baseline, true)
    assert.equal(baseline.current, false)
    assert.notEqual(baseline.revisionId, candidate)
    assert.deepEqual(list.summary.display, image)
    for (const [row, kind] of [
      [image, 'screenshot.desktop'],
      [baseline, 'screenshot.desktop'],
      [code, 'patch'],
      [report, 'report'],
    ] as const) {
      const proof = snapshot.artifacts.find((a) => a.id === row.artifactId)
      assert.equal(proof?.kind, kind)
      assert.equal(proof?.revisionId, row.revisionId)
      assert.equal(proof?.runId, kind === 'patch' ? null : row.runId)
      assert.equal(row.thumbnailId, kind === 'screenshot.desktop' ? proof.id : null)
    }
    const url = gallery(w)
    const body1 = pin(baseline.id)
    await denied(c.write(gallery(other), body1), 404)
    await denied(c.get(gallery(other) + '?itemId=' + image.id), 404)
    await denied(c.write(url, pin('report_' + image.runId)), 404)
    await denied(c.write(url, { ...body1, path: '/tmp/preview' }), 400)
    await denied(c.write(url, body1, 'POST', { 'x-pine-csrf': 'bogus' }), 403)
    await denied(c.request(url), 401)
    for (const role of ['viewer', 'editor'] as const) {
      const member = await guest(c, w, role)
      assert.deepEqual(
        (await member.lobby()).workspaces.map((a) => a.id),
        [w],
      )
      assert.deepEqual(await page(member, w), list)
      await denied(member.get(gallery(other)), 403)
      await denied(member.write(url, body1), 403)
      await denied(member.write(gallery(other), body1), 403)
    }
    const proof = c.app.queue.vault.get(w, baseline.thumbnailId!)
    const broken = Buffer.from(proof.bytes)
    broken[broken.length - 1] ^= 1
    await writeFile(proof.file, broken)
    await denied(c.write(url, body1), 409)
    assert.deepEqual(await current(c, w), list.summary)
    await writeFile(proof.file, proof.bytes)
    const first = await c.json(c.write(url, body1))
    assert.deepEqual(first, { id: w })
    assert.deepEqual(await c.json(c.write(url, body1)), first)
    await denied(c.write(url, { ...body1, itemId: code.id }), 409)
    assert.deepEqual(await current(c, w), { ...list.summary, display: baseline, pinned: true, version: 1 })
    assert.deepEqual(await current(c, other), empty)
    const after = await c.snapshot(w)
    assert.deepEqual(after.tasks, snapshot.tasks)
    assert.deepEqual(after.runs, snapshot.runs)
    const changed = after.events.filter((e) => e.type === 'showcase.updated')
    assert.equal(changed.length, 1)
    assert.equal(changed[0].taskId, task.id)
    assert.equal(changed[0].runId, baseline.runId)
    await c.app.api.close()
    const d = await boot()
    await d.login()
    assert.deepEqual((await page(d, w, '?itemId=' + baseline.id)).summary.display, baseline)
    const second = await guest(d, w, 'viewer')
    const requests = [pin(code.id, 1), pin(report.id, 1)]
    const results = await Promise.all(requests.map((v) => d.write(url, v)))
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
    const winner = results[0].ok ? code : report
    const pinned = { ...list.summary, display: winner, pinned: true, version: 2 }
    assert.deepEqual(await current(second, w), pinned)
    await d.json(d.write(url, body1))
    assert.deepEqual(await current(d, w), pinned)
    await d.json(d.write(url, pin(null, 2)))
    assert.deepEqual(await current(d, w), { ...list.summary, version: 3 })
    await d.json(
      d.write(
        scope(w),
        { commandId: id(), status: 'archived', expectedVersion: (await d.snapshot(w)).workspace.version },
        'PATCH',
      ),
    )
    await denied(d.write(url, pin(suite.id, 3)), 409)
    assert.equal((await page(d, w)).summary.version, 3)
  },
)

test('模型和 LayerFS 替身 · 文字产物只收录封存的最终步骤并按摘要读取', async (t) => {
  const f = await setupWorkspace(t)
  const c = await Client.connect(f.app)
  await c.login()
  const w = f.w
  const input = {
    title: '读书会策划',
    details: '控制预算，在周六安排读者见面会。',
    requirements: ['明确场地', '列出费用'],
    size: 3,
    format: 'plan',
  } as const
  const path = scope(w) + '/general'
  let n = 0
  f.behavior.reply = () => (++n < 3 ? '单人提案' : '团队合稿')
  const plan = await c.json<{ digest: string }>(c.write(path + '/preview', input))
  const { id: taskId } = await c.json<{ id: string }>(
    c.write(path + '/start', { commandId: id(), input, digest: plan.digest, confirm: true }),
    202,
  )
  const snapshot = await c.until(w, (state) =>
    state.tasks.some((t) => t.id === taskId && t.status === 'in_review'),
  )
  const steps = snapshot.runs.filter((r) => r.taskId === taskId)
  assert.equal(steps.length, 3)
  const list = await page(c, w)
  assert.equal(list.summary.count, 1)
  assert.equal(list.groups[0].length, 1)
  const item = list.groups[0][0]
  assert.equal(item.kind, 'answer')
  assert.equal(item.revisionId, null)
  assert.equal(item.runId, steps.find((r) => r.result === '团队合稿')!.id)
  assert.match(item.generalDigest!, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(list), /单人提案|团队合稿/)
  const download = path + '/' + taskId + '/' + item.generalDigest + '/download'
  assert.equal(await (await c.get(download)).text(), '团队合稿')
  const proposal = steps.find((r) => r.result === '单人提案')!
  await denied(c.write(gallery(w), pin('answer_' + proposal.id)), 404)
  await c.json(c.write(gallery(w), pin(item.id)))
  assert.equal((await current(c, w))?.pinned, true)
  const store = f.app.offices.store
  store.run("UPDATE runs SET result='替换内容' WHERE id=?", proposal.id)
  await denied(c.get(download), 409)
  await denied(c.write(gallery(w), pin(item.id, 1)), 409)
  assert.equal((await current(c, w))?.version, 1)
})
