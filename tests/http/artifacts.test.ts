import assert from 'node:assert/strict'
import { readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { denied, id, scope, setup } from './client.js'

test(
  '从真实 HTTP 工单派发到验收，下载只接受同办公室、同版本且完整的证据',
  { timeout: 60_000 },
  async (t) => {
    const { client: c } = await setup(t)
    await c.login()
    const w = (await c.lobby()).workspaces[0].id
    const other = await c.create('不同办公室')
    const { task, path, body } = await c.sample(w)
    const [queued, repeated] = await Promise.all([
      c.json<{ id: string }>(c.write(path, body), 202),
      c.json<{ id: string }>(c.write(path, body), 202),
    ])
    assert.deepEqual(repeated, queued)
    await denied(c.write(path, { ...body, commandId: id() }), 409)
    await denied(
      c.write(
        scope(w),
        { commandId: id(), expectedVersion: (await c.snapshot(w)).workspace.version, status: 'archived' },
        'PATCH',
      ),
      409,
    )
    await denied(c.write(scope(other) + '/runs/' + queued.id + '/interrupt', { commandId: id() }), 404)
    const current = await c.until(w, (state) => state.tasks[0].status === 'in_review')
    assert.equal(current.runs.filter((run) => run.kind === 'implementation').length, 1)
    assert.ok(current.runs.every((run) => run.status === 'completed'))
    const candidate = current.tasks.find((item) => item.id === task.id)!
    const revisionId = candidate.currentRevisionId
    assert.ok(revisionId)
    const baseline = current.revisions.find((item) => !item.sourceRunId)!
    assert.notEqual(revisionId, baseline.id)
    assert.equal(
      current.checks.find((item) => item.revisionId === baseline.id && item.caseId === 'mobile')!.status,
      'failed',
    )
    const checks = current.checks.filter((item) => item.revisionId === revisionId)
    assert.equal(checks.length, 2)
    assert.ok(checks.every((item) => item.status === 'passed'))
    const evidence = current.artifacts.filter((item) => item.revisionId === revisionId)
    const patch = evidence.find((item) => item.kind === 'patch')!
    const report = evidence.find((item) => item.kind === 'report')!
    const photo = evidence.find((item) => item.kind === 'screenshot.mobile')!
    const photoUrl = scope(w) + '/artifacts/' + photo.id
    await denied(c.request(photoUrl), 401)
    for (const item of evidence) {
      assert.ok(!Object.hasOwn(item, 'relativePath'))
      await denied(c.get(scope(other) + '/artifacts/' + item.id), 404)
    }
    const screen = await c.get(photoUrl)
    assert.equal(screen.status, 200)
    assert.equal(screen.headers.get('content-type'), 'image/png')
    assert.equal(screen.headers.get('content-disposition'), 'inline')
    assert.equal(screen.headers.get('cache-control'), 'no-store')
    assert.match(screen.headers.get('content-security-policy')!, /sandbox/)
    const png = Buffer.from(await screen.arrayBuffer())
    assert.equal(png.readUInt32BE(16), 390)
    assert.equal(png.readUInt32BE(20), 844)
    const download = await c.get(scope(w) + '/artifacts/' + patch.id)
    assert.match(download.headers.get('content-type')!, /^text\/plain/)
    assert.match(download.headers.get('content-disposition')!, /^attachment;.*\.patch"/)
    const diff = await download.text()
    assert.match(diff, /^diff --git a\/style.css b\/style.css/)
    assert.doesNotMatch(diff, /\.pine\/|\/Users\/|\/var\/folders\//)
    const reportText = await (await c.get(scope(w) + '/artifacts/' + report.id)).text()
    assert.match(reportText, new RegExp(checks[0].runId))
    assert.match(reportText, new RegExp(body.expectedBase))
    assert.match(reportText, /松林周末徒步路线指南/)
    for (const field of ['lines', 'overflowX', 'overflowY', 'button', 'browser'])
      assert.ok(reportText.includes(field))
    const decision = scope(w) + '/tasks/' + task.id + '/decision'
    const accept = { commandId: id(), expectedVersion: candidate.version, revisionId, decision: 'accept' }
    await denied(c.write(scope(other) + '/tasks/' + task.id + '/decision', accept), 404)
    await denied(c.write(decision, { ...accept, revisionId: baseline.id }), 409)
    await denied(c.write(decision, { ...accept, expectedVersion: accept.expectedVersion - 1 }), 409)
    // Substitute, remove and redirect a file after verification, without passing
    // paths to the API. Each attempt must fail without consuming the command ID.
    const db = c.app.offices.store
    const find = (artifact: string) =>
      join(
        db.data,
        db.need<{ relativePath: string }>('SELECT relative_path FROM artifacts WHERE id=?', artifact)
          .relativePath,
      )
    const screenshot = find(photo.id)
    const altered = Buffer.from(png)
    altered[altered.length - 3] ^= 1
    await writeFile(screenshot, altered)
    await denied(c.get(photoUrl), 409)
    await denied(c.write(decision, accept), 409)
    await unlink(screenshot)
    const missingPhoto = await c.json<{ message: string }>(c.write(decision, accept), 409)
    assert.match(missingPhoto.message, /手机截图/)
    await symlink(find(patch.id), screenshot)
    await denied(c.get(photoUrl), 409)
    await denied(c.write(decision, accept), 409)
    await unlink(screenshot)
    await writeFile(screenshot, png)
    const patchBytes = await readFile(find(patch.id))
    await unlink(find(patch.id))
    const missingPatch = await c.json<{ message: string }>(c.write(decision, accept), 409)
    assert.match(missingPatch.message, /补丁/)
    await writeFile(find(patch.id), patchBytes)
    assert.equal((await c.snapshot(w)).tasks[0].version, candidate.version)
    const decisions = await Promise.all([
      c.write(decision, accept),
      c.write(decision, { ...accept, commandId: id() }),
    ])
    assert.deepEqual(decisions.map((r) => r.status).sort(), [200, 409])
    const saved = decisions.find((r) => r.ok)!
    assert.deepEqual(await saved.json(), { id: task.id })
    const after = await c.snapshot(w)
    assert.equal(after.tasks[0].status, 'accepted')
    assert.equal(after.tasks[0].version, candidate.version + 1)
    assert.equal(after.events.filter((e) => e.type === 'task.accepted').length, 1)
    assert.equal((await c.snapshot(other)).artifacts.length, 0)
  },
)
