import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { benchmark, compare, template } from '../../scripts/plan-benchmark.js'

test('规划评测 · 二十项中英文场景覆盖分工、依赖与澄清', () => {
  const report = benchmark()
  const { results } = report
  assert.equal(results.length, 20)
  assert.equal(new Set(results.map((r) => r.id)).size, 20)
  assert.deepEqual(
    new Set(results.map((r) => r.expected)),
    new Set(['text', 'read', 'write', 'mixed', 'clarify', 'unsupported']),
  )
  assert.ok(results.some((r) => /^[A-Za-z]/.test(r.request)))
  assert.ok(results.some((r) => /^\p{Script=Han}/u.test(r.request)))
  assert.deepEqual(report, benchmark())
  for (const row of results) {
    assert.ok(row.request && row.rubric)
    if (row.expected === 'unsupported' || row.expected === 'clarify') {
      assert.ok(row.questions.length, row.id)
    } else {
      assert.equal(row.actual, row.expected, row.id)
      assert.equal(!!row.steps.length, ['text', 'mixed'].includes(row.expected), row.id)
      assert.equal(!!row.development.length, row.expected !== 'text', row.id)
      assert.equal(
        row.development.some((s) => s.mode === 'write'),
        ['mixed', 'write'].includes(row.expected),
        row.id,
      )
    }
    for (const steps of [row.steps, row.development]) {
      steps.forEach((step, index) =>
        assert.ok(
          step.dependsOn.every((n) => n < index),
          row.id,
        ),
      )
    }
  }
  assert.equal(report.matched, 20)
  assert.equal(report.clarifications, 5)
  assert.equal(
    report.textTeams.reduce((n, team) => n + team.tasks, 0),
    9,
  )
  assert.equal(
    report.textTeams.reduce((n, team) => n + team.size * team.tasks, 0),
    report.textSteps,
  )
  assert.ok(report.textTeams.every((team) => team.tasks > 0))
})

// Synthetic observations test the arithmetic only. They never enter the CLI baseline.
function observations() {
  const sheet = template()
  return {
    ...sheet,
    results: sheet.results.map(({ id, group }, i) => ({
      id,
      group,
      firstPass: group === 'dynamic' || i < 15,
      interventions: group === 'solo' ? 2 : 1,
      quality: i < 30 ? 75 : 95,
      seconds: 1.5,
      costUsd: 0.01,
    })),
  }
}

test('规划评测 · 外录三组结果按同题汇总，不从路由推断质量', () => {
  const blank = template()
  assert.equal(blank.results.length, 60)
  assert.ok(blank.results.every((r) => r.quality === null && r.firstPass === null && r.costUsd === null))
  assert.throws(() => compare(blank))
  assert.ok(!('summary' in benchmark()))
  const sheet = observations()
  const { summary } = compare(sheet)
  assert.deepEqual(summary[0], {
    group: 'solo',
    count: 20,
    firstPassRate: 0.25,
    interventions: 40,
    meanQuality: 85,
    totalSeconds: 30,
    totalUsd: 0.2,
  })
  assert.deepEqual(summary[1], { ...summary[0], group: 'fixed', interventions: 20 })
  assert.deepEqual(summary[2], { ...summary[1], group: 'dynamic', firstPassRate: 1 })
  assert.deepEqual(compare({ ...sheet, results: sheet.results.toReversed() }).summary, summary)
})

test('规划评测 · 缺失、重复、错版和无效读数拒绝比较', () => {
  const sheet = observations()
  const [first, ...rest] = sheet.results
  assert.throws(() => compare({ ...sheet, suite: 'old' }))
  assert.throws(() => compare({ ...sheet, results: rest }))
  assert.throws(() => compare({ ...sheet, results: [rest[0], ...rest] }), /重复/)
  for (const patch of [
    { id: 'other' },
    { group: 'new' },
    { firstPass: 1 },
    { interventions: 0.5 },
    { quality: 101 },
    { quality: -1 },
    { seconds: 0 },
    { costUsd: -0.1 },
    { costUsd: Infinity },
    { costUsd: null },
    { quality: undefined },
    { extra: true },
  ])
    assert.throws(() => compare({ ...sheet, results: [{ ...first, ...patch }, ...rest] }))
})
