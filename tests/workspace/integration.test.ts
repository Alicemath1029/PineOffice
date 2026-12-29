import { DatabaseSync } from 'node:sqlite'
import { migrations } from '../../apps/server/store/migrations.js'
import { Releases } from '../../apps/server/domain/releases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { setup } from './fixture.js'
import { planIntegration } from '../../apps/server/domain/integration.js'
import { getIsolation, setIsolation } from '../../apps/server/domain/isolation.js'
import { uid } from '../../apps/server/store/index.js'
import type { IntegrationPreview } from '../../packages/shared/integrations.js'

function approve(p: IntegrationPreview, picks: number[]) {
  return {
    integration: {
      preview: p.preview,
      rebase: p.target !== p.base,
      picks,
      reason: '核对内容后保留所选输入',
    },
    expectedBase: p.target,
  }
}

for (const live of [false, true]) {
  const options = { skip: live && process.env.PINE_LAYERFS_LIVE !== '1' }
  const prefix = 'LayerFS · ' + (live ? '真实挂载' : '契约') + ' · '
  test(prefix + '解决冲突后保留独立集成版本，后续候选单独验证，重启可追溯', options, async (t) => {
    const f = await setup(t, live)
    const { app, rootId, run, releases, w, behavior } = f
    const a = await run(),
      b = await run(),
      ids = [a.body.revisionId, b.body.revisionId]
    const integration = app.queue.integration
    const review = await integration.preview(w, rootId, ids, false)
    assert.deepEqual(
      review.conflicts.map((c) => c.path),
      ['hello.txt'],
    )
    assert.deepEqual(
      review.conflicts[0].options.map((o) => o.source),
      [1, 2],
    )
    const result = await run(undefined, 'accept', 0, ids, approve(review, [2]))
    const first = integration.history(w)[0]
    assert.equal(first.candidate, result.body.candidate)
    assert.ok(first.commitId && first.digest)
    assert.notEqual(first.commitId, first.candidate)
    assert.equal(first.approval?.reason, '核对内容后保留所选输入')
    const s = app.offices.store
    const ref = s.need<{ project: string; branch: string }>(
      'SELECT project,branch FROM integration_versions WHERE run_id=?',
      first.runId,
    )
    await releases.withTree({ ...ref, commit: first.commitId }, first.digest, async (dir) => {
      assert.equal(readFileSync(join(dir, 'hello.txt'), 'utf8'), 'initial 2')
    })
    await releases.download(w, result.body.revisionId, async (dir) => {
      assert.equal(readFileSync(join(dir, 'hello.txt'), 'utf8'), 'initial 2 3')
    })
    assert.equal(s.all('SELECT * FROM quality_receipts').length, 3)
    assert.equal(behavior.launches, 3)
    assert.throws(() => s.run('DELETE FROM integration_versions'), /immutable/)
    // Choosing the first tree may produce no delta relative to the private fork.
    // A reviewer can still inspect this integration even when the model adds nothing.
    behavior.barrier = async (cwd) => {
      writeFileSync(join(cwd, 'hello.txt'), 'initial 1')
    }
    const equal = await run(undefined, 'accept', 0, ids, approve(review, [1]))
    const latest = integration.history(w)[0]
    assert.equal(latest.candidate, equal.body.candidate)
    assert.ok(latest.commitId)
    assert.equal(latest.digest, review.inputs[0].digest)
    assert.notEqual(latest.runId, first.runId)
    assert.equal(s.all('SELECT * FROM quality_receipts').length, 4)
    await f.restart()
    assert.deepEqual(f.app.queue.integration.history(w), [latest, first])
  })
  test(prefix + '旧工单按确认的新主版本重新集成，保留上游内容且发布重新验收的候选', options, async (t) => {
    const { app, rootId, run, releases, w, behavior } = await setup(t, live)
    const a = await run()
    behavior.disjoint = true
    const b = await run()
    const { id } = await releases.publish(w, b.body)
    const ids = [a.body.revisionId]
    const review = await app.queue.integration.preview(w, rootId, ids, true)
    assert.equal(review.target, id)
    assert.deepEqual(review.conflicts, [])
    const merged = await run(undefined, 'accept', 0, ids, approve(review, []))
    await releases.download(w, merged.body.revisionId, async (dir) => {
      assert.equal(readFileSync(join(dir, 'hello.txt'), 'utf8'), 'initial 1')
      for (const i of [2, 3]) assert.ok(existsSync(join(dir, 'file' + i + '.txt')))
    })
    await releases.publish(w, merged.body)
    assert.equal(behavior.publications, 2)
  })
}
test('预览绑定输入顺序、原基线和完整路径，遗漏、替换、伪造与越权均拒绝', async (t) => {
  const { app, rootId, w, run, behavior } = await setup(t)
  const integration = app.queue.integration
  behavior.barrier = async (cwd) => {
    for (let i = 0; i < 9; i++) writeFileSync(join(cwd, 'extra-' + i), String(behavior.launches))
  }
  const a = await run(),
    b = await run(),
    ids = [a.body.revisionId, b.body.revisionId]
  const review = await integration.preview(w, rootId, ids, false)
  assert.equal(review.conflicts.length, 10)
  const picks = review.conflicts.map(() => 1)
  await assert.rejects(integration.preview(w, rootId, [uid(), ids[0]], false), /未授权/)
  await assert.rejects(run(undefined, 'accept', 0, ids, approve(review, picks.slice(1))), /集成冲突/)
  await assert.rejects(run(undefined, 'accept', 0, [...ids].reverse(), approve(review, picks)), /预览/)
  await assert.rejects(
    run(
      undefined,
      'accept',
      0,
      ids,
      approve(
        review,
        picks.map(() => 0),
      ),
    ),
    /允许的来源/,
  )
  await assert.rejects(run(undefined, 'accept', 0, ids), /集成冲突/)
  assert.equal(behavior.launches, 2)
  assert.equal(integration.history(w).length, 4)
  assert.equal(integration.history(w)[0].review.conflicts.length, 10)
  assert.ok(integration.history(w).every((row) => !row.commitId))
})
test('主版本再次前移，过期的重新集成申请不能调用模型', async (t) => {
  const { app, rootId, w, run, releases, behavior } = await setup(t)
  const first = await run(),
    second = await run()
  await releases.publish(w, second.body)
  const ids = [first.body.revisionId]
  const preview = await app.queue.integration.preview(w, rootId, ids, true)
  assert.deepEqual(
    preview.conflicts[0].options.map((o) => o.source),
    [1, 0],
  )
  const next = await run(undefined, 'accept', 0, ids, approve(preview, [1]))
  await releases.publish(w, next.body)
  await assert.rejects(run(undefined, 'accept', 0, ids, approve(preview, [0])), /正式版本已更改/)
  assert.equal(behavior.launches, 3)
})
test('保存集成版本响应丢失只保留现场，不重放、不允许清理或发布', async (t) => {
  const f = await setup(t)
  const { app, run, w, behavior } = f
  behavior.disjoint = true
  const a = await run(),
    b = await run()
  behavior.dropCommit = true
  await assert.rejects(run(undefined, 'accept', 0, [a.body.revisionId, b.body.revisionId]))
  assert.equal(behavior.launches, 2)
  assert.equal(behavior.saves, 3)
  assert.equal(app.queue.integration.history(w)[0].commitId, null)
  await f.restart()
  assert.equal(f.app.offices.store.all("SELECT 1 FROM workspace_leases WHERE state='retained'").length, 1)
  assert.equal(behavior.saves, 3)
})
test('质量凭证绑定原始检查、策略和报告，变更配置阻止发布并保留历史下载', async (t) => {
  const { app, run, w, releases, behavior } = await setup(t)
  const { body } = await run()
  const s = app.offices.store
  assert.throws(() => s.run('DELETE FROM quality_receipts'), /immutable/)
  assert.throws(() => s.run("UPDATE quality_policies SET policy_json='{}'"), /immutable/)
  assert.throws(
    () => s.run('INSERT INTO legacy_implementations SELECT run_id,11 FROM quality_policies'),
    /legacy/,
  )
  s.transaction(() => setIsolation(s, w, { ...getIsolation(s, w), cpus: 2 }))
  await assert.rejects(releases.publish(w, body), /验收策略/)
  await releases.download(w, body.revisionId, async (dir) => assert.ok(existsSync(join(dir, 'hello.txt'))))
  s.run(
    'UPDATE checks SET metrics_json=? WHERE revision_id=?',
    JSON.stringify({ fake: true }),
    body.revisionId,
  )
  await assert.rejects(
    releases.download(w, body.revisionId, async () => {}),
    /原始证据/,
  )
  assert.equal(behavior.publications, 0)
})
test('目录删除或替换与子项新增只允许一次整棵子树裁决', () => {
  const tree = (items: Record<string, string>) => ({
    digest: '',
    entries: new Map(
      Object.entries(items).map(([name, hash]) => [name, { hash, size: 0, mode: hash ? 644 : 0 }]),
    ),
  })
  const base = tree({ dir: '', 'dir/x': '1' })
  for (const removed of [tree({}), tree({ dir: 'file' })]) {
    const result = planIntegration(base, [
      { dir: 'a', tree: removed, source: 1 },
      { dir: 'b', tree: tree({ dir: '', 'dir/x': '2', 'dir/y': '3' }), source: 2 },
    ])
    assert.deepEqual(
      result.conflicts.map((c) => c.path),
      ['dir'],
    )
    assert.deepEqual(
      result.conflicts[0].options.map((o) => o.source),
      [1, 2],
    )
  }
  const nested = { dir: '', 'dir/sub': '', 'dir/sub/x': '1', 'dir/y': '1' }
  const merged = planIntegration(tree(nested), [
    { dir: 'a', tree: tree({ ...nested, 'dir/sub/x': '2' }), source: 1 },
    { dir: 'b', tree: tree({ ...nested, 'dir/y': '2' }), source: 2 },
    { dir: 'c', tree: tree({ ...nested, unrelated: '3' }), source: 3 },
    { dir: 'main', tree: tree({}), source: 0 },
  ])
  assert.deepEqual(
    merged.conflicts.map((c) => [c.path, c.options.map((o) => o.source)]),
    [['dir', [1, 2, 0]]],
  )
})

for (const replace of [false, true]) {
  test(
    '目录' + (replace ? '被文件替换' : '删除') + '与子项修改冲突，调换来源和换基线仍按整棵子树裁决',
    async (t) => {
      const { app, w, rootId, behavior, run, runAt, releases } = await setup(t)
      const { integration } = app.queue
      behavior.disjoint = true
      behavior.barrier = async (cwd) => {
        mkdirSync(join(cwd, 'dir'))
        writeFileSync(join(cwd, 'dir/x'), 'old')
        writeFileSync(join(cwd, 'dir/y'), 'unchanged')
      }
      const base = await releases.publish(w, (await run()).body)
      behavior.barrier = async (cwd) => {
        writeFileSync(join(cwd, 'dir/x'), 'new')
      }
      const edit = await runAt(rootId, base.id)
      behavior.barrier = async (cwd) => {
        rmSync(join(cwd, 'dir'), { recursive: true })
        if (replace) writeFileSync(join(cwd, 'dir'), 'file')
      }
      const remove = await runAt(rootId, base.id)
      behavior.barrier = undefined
      const a = edit.body.revisionId,
        b = remove.body.revisionId
      for (const ids of [[a, b], [b, a], [a]]) {
        const rebase = ids.length === 1
        if (rebase) await releases.publish(w, remove.body)
        const review = await integration.preview(w, rootId, ids, rebase)
        assert.deepEqual(
          review.conflicts.map((c) => c.path),
          ['dir'],
        )
        assert.deepEqual(
          review.conflicts[0].options.map((o) => o.source),
          rebase ? [1, 0] : [1, 2],
        )
        for (const keep of [a, b]) {
          const pick = ids.indexOf(keep) + 1
          const result = await run(undefined, 'accept', 0, ids, approve(review, [pick]))
          await releases.download(w, result.body.revisionId, async (dir) => {
            if (keep === a) {
              assert.equal(readFileSync(join(dir, 'dir/x'), 'utf8'), 'new')
              assert.equal(readFileSync(join(dir, 'dir/y'), 'utf8'), 'unchanged')
            } else if (replace) assert.equal(readFileSync(join(dir, 'dir'), 'utf8'), 'file')
            else assert.equal(existsSync(join(dir, 'dir')), false)
          })
        }
      }
    },
  )
}

test('v11 旧候选升级后可下载并核对未知发布，不能冒用当前验收凭证', async (t) => {
  const f = await setup(t)
  const old = await f.run(),
    lost = await f.run()
  f.behavior.dropReply = true
  await assert.rejects(f.releases.publish(f.w, lost.body), /lost reply/)
  const office = await f.restart((data) => {
    // The current tasks/runs CHECK constraints differ from v11. Materialize
    // the historical schema from its own migrations, then project only the
    // columns it knew from the closed fixture. Never alter startup validation.
    const file = join(data, 'studio.sqlite')
    const source = join(data, 'fixture-source.sqlite')
    renameSync(file, source)
    writeFileSync(file, '', { mode: 0o600, flag: 'wx' })
    const db = new DatabaseSync(file)
    try {
      db.prepare('ATTACH DATABASE ? AS fixture').run(source)
      db.exec('PRAGMA foreign_keys=OFF; BEGIN;')
      for (const sql of migrations.slice(0, 11)) db.exec(sql)
      const objects = (kind: string) =>
        db
          .prepare("SELECT name,sql FROM main.sqlite_schema WHERE type=? AND name NOT GLOB 'sqlite_*'")
          .all(kind)
      const triggers = objects('trigger')
      // These are completed historical rows. Do not fire insert-time side effects again.
      for (const { name } of triggers) db.exec(`DROP TRIGGER main."${name}"`)
      for (const { name } of objects('table')) {
        const fields = db
          .prepare(`PRAGMA main.table_info("${name}")`)
          .all()
          .map((col) => `"${col.name}"`)
          .join(',')
        db.exec(`DELETE FROM main."${name}";
          INSERT INTO main."${name}" (${fields}) SELECT ${fields} FROM fixture."${name}" ORDER BY rowid`)
      }
      for (const { sql } of triggers) db.exec(String(sql))
      db.exec('PRAGMA user_version=11; COMMIT; PRAGMA foreign_keys=ON')
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      db.close()
    }
  })
  const s = office.store
  assert.equal(s.version, migrations.length)
  assert.equal(s.all('SELECT * FROM legacy_implementations').length, 2)
  const releases = new Releases(office, f.app.queue.vault, office.backend.versions!)
  await releases.download(f.w, old.body.revisionId, async (dir) =>
    assert.ok(existsSync(join(dir, 'hello.txt'))),
  )
  await assert.rejects(releases.publish(f.w, old.body), /升级前的运行/)
  assert.throws(
    () => f.app.queue.vault.validate(f.w, s.task(f.w, old.id), old.body.revisionId),
    /升级前的运行/,
  )
  await releases.reconcile(f.w, lost.body.revisionId)
  assert.equal(f.behavior.publications, 1)
})
