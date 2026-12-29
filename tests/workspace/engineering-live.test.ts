import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, realpath, writeFile, readFile, stat } from 'node:fs/promises'
import { readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { defaultProject, engineeringConfig } from '../../packages/shared/project.js'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { defaultBudget } from '../../packages/shared/execution.js'
import { defaultLimits, type Goal } from '../../packages/shared/goals.js'
import { workDir } from '../../apps/server/domain/control.js'
import type { CodexOptions } from '../../apps/server/codex/index.js'
import { createApp } from '../../apps/server/http/app.js'
import { layerCLI } from '../../apps/server/workspace/layer-cli.js'
import { Client, id, scope, denied } from '../http/client.js'

type Reply = { summary: string; files: { path: string; content: string }[] }

async function openProject(
  t: TestContext,
  propose: (options: CodexOptions, call: number) => Reply,
  flags: string[] = [],
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-live-engine-')))
  const root = join(dir, 'source'),
    data = join(dir, 'office')
  await mkdir(root)
  const name = 'pine-even',
    version = '1.0.0'
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name, version, scripts: { build: 'node --check value.js', test: 'node --test' } }),
  )
  await writeFile(
    join(root, 'package-lock.json'),
    JSON.stringify({ name, version, lockfileVersion: 3, packages: { '': { name, version } } }),
  )
  const original = 'module.exports = 0\n'
  await writeFile(join(root, 'value.js'), original)
  await writeFile(
    join(root, 'value.test.js'),
    "require('node:test')('even',()=>require('node:assert/strict').equal(require('./value.js') % 2, 0))\n",
  )
  const prepared = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/prepare-engineering.mjs', root, ...flags],
    { encoding: 'utf8', timeout: 30000 },
  )
  const engineering = engineeringConfig.parse(JSON.parse(prepared))
  t.after(() => {
    execFileSync('docker', ['image', 'rm', engineering.image], { stdio: 'ignore', timeout: 10000 })
  })
  const layerCall = layerCLI(join(data, 'layerfs'))
  const prompts: string[] = []
  const app = await createApp({
    data,
    grants: [{ path: root, write: true }],
    layerCall,
    codex: true,
    // Only the model is substituted. A separate authenticated owner must authorize each write.
    start(o) {
      assert.equal(o.write, false)
      assert.deepEqual(o.tools, ['read'])
      assert.deepEqual(readdirSync(o.cwd), [])
      prompts.push(o.prompt)
      o.onIdentity(id(), id())
      o.onUsage?.({ input: 10, output: 5, cached: 0, costUsd: 0.01 })
      o.onProposal!(JSON.stringify(propose(o, prompts.length)))
      return {
        result: Promise.resolve({ status: 'completed' as const, text: '已返回建议' }),
        async interrupt() {},
        async steer() {},
        dispose() {},
      }
    },
  })
  t.after(async () => {
    t.diagnostic('LayerFS test data retained for safe offline cleanup ' + dir)
    await app.api.close()
    assert.deepEqual(await layerCall('workspace', 'list'), { items: [] })
  })
  const c = await Client.connect(app)
  await c.login()
  const rootId = (await c.lobby()).available[0].id
  const w = await c.create('工程验收', [rootId])
  const prefix = scope(w)
  const [writer, reviewer] = (await c.snapshot(w)).employees
  const { base } = await c.json<{ base: string }>(c.get(prefix + '/roots/' + rootId))
  const config = { ...defaultProject(), enabled: true, pages: [], engineering }
  const preview = prefix + '/roots/' + rootId + '/preview'
  const configure = (confirmContainer: boolean) =>
    c.write(preview, { commandId: id(), config, expectedBase: base, confirmContainer })
  await denied(configure(false), 409)
  await c.json(configure(true))
  return { app, c, w, rootId, prefix, base, writer, reviewer, root, original, prompts }
}

test(
  '工程协作 · 真实挂载与断网构建、有限返工、独立审查及人工验收',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1', timeout: 160000 },
  async (t) => {
    const reviewSummary = 'REVIEW_PASS\n已核对 value.js 输出 42，符合偶数约束。'
    const { app, c, w, rootId, prefix, base, writer, reviewer, root, original, prompts } =
      await openProject(t, (o, call) =>
        o.engineering?.review
          ? { summary: reviewSummary, files: [] }
          : {
              summary: '调整数值',
              files: [{ path: 'value.js', content: 'module.exports = ' + (call === 1 ? 41 : 42) + '\n' }],
            },
      )
    const write = {
      key: 'code',
      mode: 'write',
      employeeId: writer.id,
      title: '修改目标数值',
      dependsOn: [],
    }
    const review = {
      key: 'review',
      mode: 'read',
      employeeId: reviewer.id,
      title: '独立审查',
      review: true,
      dependsOn: ['code'],
    }
    const plan = {
      title: '可靠交付',
      requirement: '将 value.js 导出的数字改为 42',
      criteria: '数值为 42，且是偶数',
      constraints: '不得改动已有测试',
      rootId,
      limits: { ...defaultLimits(), attempts: 3, reworks: 1, dollars: 2 },
      nodes: [write, review],
    }
    const path = prefix + '/goals'
    const save = (nodes = plan.nodes) => c.write(path, { commandId: id(), plan: { ...plan, nodes } })
    await denied(save(), 409)
    await c.json(
      c.write(prefix + '/isolation', {
        commandId: id(),
        policy: { ...defaultIsolation(), ai: 'container', requireContainer: true },
      }),
    )
    await c.json(
      c.write(prefix + '/budget', {
        commandId: id(),
        budget: { ...defaultBudget(), retries: 1, calls: 3 },
      }),
    )
    await denied(save([write]), 409)
    await denied(save([write, { ...review, employeeId: writer.id }]), 409)
    const { id: goalId } = await c.json<{ id: string }>(save())
    const goal = async () => (await c.json<Goal[]>(c.get(path)))[0]
    const draft = await goal()
    assert.equal(draft.status, 'draft')
    assert.equal(prompts.length, 0)
    await c.json(
      c.write(path + '/' + goalId + '/approve', {
        commandId: id(),
        confirmed: true,
        expectedVersion: draft.version,
        digest: draft.digest,
      }),
    )
    const s = app.queue.s
    const approved = new Set<string>()
    const end = Date.now() + 100000
    let g = await goal()
    while (g.status === 'running' && Date.now() < end) {
      const state = await c.snapshot(w)
      for (const request of state.approvals) {
        if (approved.has(request.id)) continue
        assert.equal(request.kind, 'file')
        assert.match(request.summary, /value\.js/)
        assert.ok(approved.size < 2)
        const cwd = workDir(s, s.job(w, request.runId))
        assert.notEqual((await stat(cwd)).dev, (await stat(dirname(cwd))).dev)
        assert.equal(
          await readFile(join(cwd, 'value.js'), 'utf8'),
          approved.size ? 'module.exports = 41\n' : original,
        )
        const decide = () =>
          c.write(prefix + '/approvals/' + request.id + '/decision', {
            commandId: id(),
            runId: request.runId,
            decision: 'approve',
          })
        await c.json(decide())
        approved.add(request.id)
      }
      await delay(80)
      g = await goal()
    }
    assert.equal(
      g.status,
      'review',
      JSON.stringify({ events: g.events, runs: s.all('SELECT status,result FROM runs') }),
    )
    assert.equal(prompts.length, 3)
    assert.equal(approved.size, 2)
    assert.equal(s.all("SELECT 1 FROM workspace_leases WHERE state='closed'").length, 2)
    assert.equal(s.all('SELECT 1 FROM version_releases').length, 0)
    assert.deepEqual(
      g.nodes.map((n) => n.attempts),
      [2, 1],
    )
    assert.match(prompts[1], /module.exports = 41/)
    assert.match(prompts[1], /engineering.test/)
    assert.match(prompts[2], /module.exports = 42/)
    assert.match(prompts[2], /REVIEW_PASS/)
    const [candidate, audit] = g.nodes
    const task = s.task(w, candidate.taskId!)
    assert.equal(task.status, 'in_review')

    const proof = s.need<{ suiteId: string; summary: string }>(
      "SELECT q.suite_id,c.summary FROM quality_receipts q JOIN checks c ON q.suite_id=c.run_id WHERE q.revision_id=? AND c.case_id='engineering.test'",
      candidate.revisionId,
    )
    assert.deepEqual(
      s
        .all<{ status: string }>(
          "SELECT status FROM checks WHERE case_id='engineering.test' AND revision_id IN (SELECT revision_id FROM quality_receipts) ORDER BY rowid",
        )
        .map((r) => r.status),
      ['failed', 'passed'],
    )
    const complete = () =>
      c.write(path + '/' + goalId + '/complete', {
        commandId: id(),
        confirmed: true,
        expectedVersion: g.version,
      })
    await denied(complete(), 409)
    await c.json(
      c.write(prefix + '/tasks/' + task.id + '/decision', {
        commandId: id(),
        expectedVersion: task.version,
        revisionId: candidate.revisionId,
        decision: 'accept',
      }),
    )
    // Corrupt each piece of evidence in turn, preserving all approvals and the final candidate.
    assert.throws(
      () =>
        s.run(
          'UPDATE quality_receipts SET digest=? WHERE revision_id=?',
          'a'.repeat(64),
          candidate.revisionId,
        ),
      /immutable provenance/,
    )
    const replaceSummary = (text: string) =>
      s.run(
        "UPDATE checks SET summary=? WHERE run_id=? AND case_id='engineering.test'",
        text,
        proof.suiteId,
      )
    replaceSummary('被篡改的验证报告')
    await denied(complete(), 409)
    replaceSummary(proof.summary)
    assert.equal(s.job(w, audit.runId!).result, reviewSummary)
    const reviewEvidence = (text: string) => s.run('UPDATE runs SET result=? WHERE id=?', text, audit.runId)
    const changed = 'REVIEW_PASS\n替换审查依据'
    reviewEvidence(changed)
    await denied(complete(), 409)
    reviewEvidence(reviewSummary)
    await c.json(complete())
    assert.equal((await goal()).status, 'completed')
    assert.equal(s.all('SELECT 1 FROM version_releases').length, 0)
    const delivery = (await c.snapshot(w)).revisions.find((r) => r.id === candidate.revisionId)!
    const publish = () =>
      c.write(prefix + '/versions/publish', {
        commandId: id(),
        confirmed: true,
        revisionId: delivery.id,
        candidate: delivery.checkpointId,
        expectedMain: base,
        expectedVersion: s.task(w, task.id).version,
      })
    // An accepted goal cannot authorize publishing a revision whose independent review changed.
    reviewEvidence(changed)
    await denied(publish(), 409)
    assert.equal(s.all('SELECT 1 FROM version_releases').length, 0)
    assert.equal((await c.json<{ base: string }>(c.get(prefix + '/roots/' + rootId))).base, base)
    reviewEvidence(reviewSummary)
    await c.json(publish())
    assert.equal(
      s.need<{ state: string }>('SELECT state FROM version_releases WHERE revision_id=?', delivery.id)
        .state,
      'published',
    )
    // The confirmed release is now the baseline. Keep provenance but never
    // re-apply the already published revision to itself.
    const completeGoal = await goal()
    const goals = app.queue.goals
    const next = {
      kind: 'extend' as const,
      note: '继续完善数值说明',
      expectedVersion: completeGoal.version,
    }
    reviewEvidence(changed)
    await assert.rejects(goals.preview(w, completeGoal.id, next))
    reviewEvidence(reviewSummary)
    const extensionPreview = await goals.preview(w, completeGoal.id, next)
    await goals.continue(w, completeGoal.id, {
      ...next,
      confirmed: true,
      commandId: id(),
      digest: extensionPreview.digest,
    })
    const extended = goals.current(w, completeGoal.id)
    assert.equal(extended.status, 'draft')
    assert.equal(extended.plan.continuation?.seeds[0].revisionId, delivery.id)
    assert.notEqual(extended.base, base)
    assert.deepEqual(goals.orchestrator.evidence.inputs(extended, extended.nodes[0]), [])
    assert.equal(prompts.length, 3)
    assert.equal(await readFile(join(root, 'value.js'), 'utf8'), original)
  },
)

test(
  '工程续作 · 真实挂载复用旁支、修复失败版本并在验收后追加需求',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1', timeout: 180000 },
  async (t) => {
    const { app, c, w, rootId, prefix, writer, reviewer, root, original, prompts } = await openProject(
      t,
      (o) => {
        const step = o.engineering!
        if (step.review) return { summary: 'REVIEW_PASS\n已核对偶数和范围约束及新增用例。', files: [] }
        if (step.integrated) return { summary: '上游两项修改兼容，无须额外修改。', files: [] }
        if (step.writeScope === 'tests')
          return {
            summary: '新增范围测试',
            files: [
              {
                path: 'range.test.js',
                content:
                  "require('node:test')('range',()=>require('node:assert/strict').ok(require('./value.js') <= 44))\n",
              },
            ],
          }
        const value = o.prompt.includes('module.exports = 42')
          ? 44
          : o.prompt.includes('module.exports = 41')
            ? 42
            : 41
        return {
          summary: '修改数值',
          files: [{ path: 'value.js', content: 'module.exports = ' + value + '\n' }],
        }
      },
      ['--test', 'value.test.js', '--include-new-tests'],
    )
    const { goals, s } = app.queue
    await c.json(
      c.write(prefix + '/isolation', {
        commandId: id(),
        policy: { ...defaultIsolation(), ai: 'container', requireContainer: true },
      }),
    )
    await c.json(
      c.write(prefix + '/budget', {
        commandId: id(),
        budget: { ...defaultBudget(), retries: 0, calls: 7 },
      }),
    )
    const write = { mode: 'write', employeeId: writer.id, dependsOn: [] }
    const path = prefix + '/goals'
    const { id: goalId } = await c.json<{ id: string }>(
      c.write(path, {
        commandId: id(),
        plan: {
          title: '偶数与范围验证',
          requirement: '把数值改为 42 并增加范围上限测试',
          criteria: '输出不超过 44 的偶数',
          constraints: '不得修改原有测试',
          rootId,
          // Serial dispatch makes the independent test branch complete before the rejected implementation.
          limits: { ...defaultLimits(), parallel: 1, attempts: 4, reworks: 0, dollars: 2 },
          nodes: [
            { ...write, key: 'tests', writeScope: 'tests', title: '新增范围测试' },
            { ...write, key: 'code', writeScope: 'source', title: '实现数值' },
            { ...write, key: 'join', title: '合并实现与测试', dependsOn: ['tests', 'code'] },
            {
              key: 'review',
              mode: 'read',
              review: true,
              employeeId: reviewer.id,
              title: '独立核对',
              dependsOn: ['join'],
            },
          ],
        },
      }),
    )
    const url = path + '/' + goalId
    const goal = async () => (await c.json<Goal[]>(c.get(path)))[0]
    const inputs = (runId: string) =>
      s
        .all<{ revisionId: string }>(
          'SELECT revision_id FROM run_inputs WHERE run_id=? ORDER BY rowid',
          runId,
        )
        .map((r) => r.revisionId)
    const approvals: string[] = []
    const run = async (expected: 'blocked' | 'review') => {
      const draft = await goal()
      assert.equal(draft.status, 'draft')
      assert.equal(draft.approvedAt, null)
      await c.json(
        c.write(url + '/approve', {
          commandId: id(),
          expectedVersion: draft.version,
          digest: draft.digest,
          confirmed: true,
        }),
      )
      const refs = draft.plan.continuation
      const checkManaged = async (active: boolean) => {
        if (!refs) return
        const { tasks } = await c.snapshot(w)
        for (const ref of [...refs.retained, ...refs.seeds]) {
          const source = tasks.find((task) => task.id === ref.taskId)
          assert.equal(source?.goalId, goalId)
          assert.equal(source?.goalManaged, active, ref.key)
        }
      }
      await checkManaged(true)
      const deadline = Date.now() + 60000
      let current = await goal()
      while (current.status === 'running' && Date.now() < deadline) {
        for (const request of (await c.snapshot(w)).approvals) {
          if (approvals.includes(request.id)) continue
          assert.equal(request.kind, 'file')
          const cwd = workDir(s, s.job(w, request.runId))
          assert.notEqual((await stat(cwd)).dev, (await stat(dirname(cwd))).dev)
          await c.json(
            c.write(prefix + '/approvals/' + request.id + '/decision', {
              commandId: id(),
              runId: request.runId,
              decision: 'approve',
            }),
          )
          approvals.push(request.id)
        }
        await delay(100)
        current = await goal()
      }
      assert.equal(
        current.status,
        expected,
        JSON.stringify({ events: current.events, runs: s.all('SELECT status,result FROM runs') }),
      )
      await checkManaged(false)
      return current
    }
    const accept = async (g: Goal) => {
      const delivery = g.nodes.find((n) => n.delivery)!
      const task = s.task(w, delivery.taskId!)
      const complete = () =>
        c.write(url + '/complete', { commandId: id(), expectedVersion: g.version, confirmed: true })
      await denied(complete(), 409)
      await c.json(
        c.write(prefix + '/tasks/' + task.id + '/decision', {
          commandId: id(),
          expectedVersion: task.version,
          revisionId: delivery.revisionId,
          decision: 'accept',
        }),
      )
      await c.json(complete())
      const completed = await goal()
      assert.equal(completed.status, 'completed')
      return completed
    }

    const blocked = await run('blocked')
    const [side, failed] = blocked.nodes
    assert.equal(side.status, 'passed')
    assert.equal(failed.status, 'blocked')
    assert.equal(prompts.length, 2)
    const failedId = s.task(w, failed.taskId!).currentRevisionId!
    assert.equal(
      s.need<{ status: string }>(
        "SELECT status FROM checks WHERE revision_id=? AND case_id='engineering.test'",
        failedId,
      ).status,
      'failed',
    )
    const repair = {
      kind: 'repair' as const,
      key: 'code',
      note: '按失败的偶数检查修正实现',
      expectedVersion: blocked.version,
    }
    await assert.rejects(goals.preview(w, goalId, { ...repair, key: 'review' }), { status: 409 })
    await assert.rejects(
      goals.preview(w, goalId, { kind: 'extend', note: '提前追加', expectedVersion: blocked.version }),
      { status: 409 },
    )
    const preview = await goals.preview(w, goalId, repair)
    assert.deepEqual(
      preview.plan.continuation?.retained.map((r) => r.runId),
      [side.runId],
    )
    assert.deepEqual(
      preview.plan.continuation?.seeds.map((r) => r.revisionId),
      [failedId],
    )
    const command = { ...repair, confirmed: true as const, digest: preview.digest, commandId: id() }
    await assert.rejects(goals.continue(w, goalId, { ...command, digest: '0'.repeat(64) }), { status: 409 })
    await assert.rejects(goals.continue(w, goalId, { ...command, note: '替换说明' }), { status: 409 })
    assert.equal((await goal()).generation, 1)
    const contenders = [command, { ...command, commandId: id() }]
    const concurrent = await Promise.allSettled(contenders.map((input) => goals.continue(w, goalId, input)))
    assert.deepEqual(concurrent.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
    const winner = contenders[concurrent.findIndex((r) => r.status === 'fulfilled')]
    assert.deepEqual(await goals.continue(w, goalId, winner), { id: goalId })
    const draft = await goal()
    assert.equal(draft.generation, 2)
    assert.equal(draft.history[0].digest, blocked.digest)
    assert.equal(prompts.length, 2)
    const repaired = await run('review')
    assert.deepEqual(
      repaired.nodes.map((n) => n.attempts),
      [0, 1, 1, 1],
    )
    assert.equal(repaired.nodes[0].runId, side.runId)
    assert.equal(repaired.nodes[0].revisionId, side.revisionId)
    assert.deepEqual(inputs(repaired.nodes[1].runId!), [failedId])
    assert.deepEqual(inputs(repaired.nodes[2].runId!), [side.revisionId, repaired.nodes[1].revisionId])
    assert.match(prompts[2], /module.exports = 41/)
    assert.match(prompts[2], /engineering.test/)
    assert.match(prompts[2], /value\.test\.js:1/)
    assert.match(prompts[3], /range\.test\.js/)
    assert.match(prompts[4], /module.exports = 42/)
    assert.partialDeepStrictEqual(repaired.metrics, { members: 1, reworks: 1, recovered: 1, approvals: 1 })
    await denied(
      c.write(url + '/replan', { commandId: id(), expectedVersion: repaired.version, plan: repaired.plan }),
      409,
    )
    // Repairing a previously retained branch attributes its seed to the
    // original attempt, even though the adjacent generation did not run it.
    const inverse = await goals.preview(w, goalId, {
      kind: 'repair',
      key: 'tests',
      note: '补充边界测试',
      expectedVersion: repaired.version,
    })
    assert.equal(inverse.plan.continuation?.seeds[0].runId, side.runId)
    assert.equal(inverse.plan.continuation?.retained[0].runId, repaired.nodes[1].runId)
    const done = await accept(repaired)
    const extend = {
      kind: 'extend' as const,
      note: '把输出继续提升到 44，保留范围测试',
      expectedVersion: done.version,
    }
    const next = await goals.preview(w, goalId, extend)
    assert.deepEqual(
      next.plan.nodes.map((n) => n.key),
      ['join', 'review'],
    )
    assert.deepEqual(
      next.plan.continuation?.seeds.map((r) => r.revisionId),
      [repaired.nodes[2].revisionId],
    )
    await goals.continue(w, goalId, { ...extend, confirmed: true, digest: next.digest, commandId: id() })
    const extension = await goal()
    assert.equal(extension.generation, 3)
    const continuation = extension.plan.continuation!
    const replan = (plan: Goal['plan']) =>
      c.write(url + '/replan', { commandId: id(), expectedVersion: extension.version, plan })
    await denied(replan({ ...extension.plan, continuation: undefined }), 409)
    await denied(
      replan({ ...extension.plan, continuation: { ...continuation, note: '替换追加需求' } }),
      409,
    )
    const limits = { ...extension.plan.limits, tokens: extension.plan.limits.tokens + 1000 }
    await c.json(replan({ ...extension.plan, limits }))
    const adjusted = await goal()
    assert.equal(adjusted.generation, 4)
    assert.equal(adjusted.status, 'draft')
    assert.deepEqual(adjusted.plan, { ...extension.plan, limits })
    assert.notEqual(adjusted.digest, extension.digest)

    // approve() queues dispatch on the next turn. Stop synchronously before any model is called.
    await goals.approve(w, goalId, {
      commandId: id(),
      expectedVersion: adjusted.version,
      digest: adjusted.digest,
      confirmed: true,
    })
    s.transaction(() => goals.halt(goals.current(w, goalId), '派发前中断续作', 'blocked'))
    const interrupted = await goal()
    assert.equal(interrupted.status, 'blocked')
    assert.deepEqual(interrupted.usage, { attempts: 0, calls: 0, unknown: 0, tokens: 0, dollars: 0 })
    assert.ok(interrupted.nodes.every((node) => !node.runId && !node.revisionId))
    assert.equal(s.all('SELECT 1 FROM version_releases').length, 0)
    const resume = {
      kind: 'repair' as const,
      key: 'join',
      note: '继续未完成的范围调整',
      expectedVersion: interrupted.version,
    }
    const retry = await goals.preview(w, goalId, resume)
    assert.equal(retry.plan.continuation?.generation, interrupted.generation)
    assert.deepEqual(retry.plan.continuation?.seeds, continuation.seeds)
    await goals.continue(w, goalId, { ...resume, confirmed: true, digest: retry.digest, commandId: id() })
    assert.equal(prompts.length, 5)
    const updated = await run('review')
    assert.equal(updated.id, goalId)
    assert.equal(updated.generation, 5)
    assert.deepEqual(
      updated.history.map((g) => g.digest),
      [interrupted.digest, extension.digest, repaired.digest, blocked.digest],
    )
    assert.deepEqual(inputs(updated.nodes[0].runId!), [repaired.nodes[2].revisionId])
    assert.deepEqual(inputs(updated.nodes[1].runId!), [updated.nodes[0].revisionId])
    assert.match(prompts[5], /继续提升到 44/)
    assert.match(prompts[5], /module.exports = 42/)
    assert.match(prompts[6], /module.exports = 44/)
    assert.match(prompts[6], /range\.test\.js/)
    await accept(updated)
    assert.equal(approvals.length, 4)
    assert.equal(s.all('SELECT 1 FROM version_releases').length, 0)
    assert.equal(await readFile(join(root, 'value.js'), 'utf8'), original)
  },
)
