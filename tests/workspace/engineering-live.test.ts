import { test } from 'node:test'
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
import { createApp } from '../../apps/server/http/app.js'
import { layerCLI } from '../../apps/server/workspace/layer-cli.js'
import { Client, id, scope, denied } from '../http/client.js'

test(
  '工程协作 · 真实挂载与断网构建、有限返工、独立审查及人工验收',
  { skip: process.env.PINE_LAYERFS_LIVE !== '1', timeout: 160000 },
  async (t) => {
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
      ['--import', 'tsx', 'scripts/prepare-engineering.mjs', root],
      { encoding: 'utf8', timeout: 30000 },
    )
    const engineering = engineeringConfig.parse(JSON.parse(prepared))
    t.after(() => {
      execFileSync('docker', ['image', 'rm', engineering.image], { stdio: 'ignore', timeout: 10000 })
    })
    const layerCall = layerCLI(join(data, 'layerfs'))
    const prompts: string[] = []
    const reviewSummary = 'REVIEW_PASS\n已核对 value.js 输出 42，符合偶数约束。'
    const app = await createApp({
      data,
      grants: [{ path: root, write: true }],
      layerCall,
      codex: true,
      // Only the model is substituted. A separate authenticated owner must authorize both writes.
      start(o) {
        assert.equal(o.write, false)
        assert.deepEqual(o.tools, ['read'])
        assert.deepEqual(readdirSync(o.cwd), [])
        prompts.push(o.prompt)
        o.onIdentity(id(), id())
        o.onUsage?.({ input: 10, output: 5, cached: 0, costUsd: 0.01 })
        o.onProposal!(
          JSON.stringify(
            o.engineering?.review
              ? { summary: reviewSummary, files: [] }
              : {
                  summary: '调整数值',
                  files: [
                    {
                      path: 'value.js',
                      content: 'module.exports = ' + (prompts.length === 1 ? 41 : 42) + '\n',
                    },
                  ],
                },
          ),
        )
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
    assert.equal(await readFile(join(root, 'value.js'), 'utf8'), original)
  },
)
