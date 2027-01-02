import assert from 'node:assert/strict'
import { test } from 'node:test'
import { probeTemplate, webSkipped } from '../../apps/server/checkout/web-checks.js'
import { webPolicy } from '../../packages/shared/web-checks.js'
import { checkStep } from '../../apps/server/domain/monitor.js'
import {
  defaultProject,
  projectRequirements,
  projectSchema,
  webCases,
} from '../../packages/shared/project.js'

const step = { action: 'visible', role: 'combobox', name: '方向' }
const policy = { version: 1, app: 'start', steps: [step] }
const engineering = { image: 'sha256:' + 'd'.repeat(64), digest: 'e'.repeat(64), checks: ['build', 'test'] }
const baseline = { ...defaultProject(), enabled: true, pages: [], engineering }

test('原工程配置保持历史检查集，显式授权的浏览器策略封存两端要求', () => {
  const before = projectSchema.parse(baseline)
  assert.deepEqual(before, baseline)
  const required = ['engineering.build', 'engineering.test']
  assert.deepEqual(projectRequirements(before), required)
  const current = projectSchema.parse({ ...baseline, engineering: { ...engineering, web: policy } })
  assert.deepEqual(projectRequirements(current), [...required, ...webCases])
  for (const extra of [
    { app: 'file:///' },
    { script: 'x' },
    { command: 'npm' },
    { version: 2 },
    { steps: [{ ...step, url: 'https://pine.invalid' }] },
    { steps: [{ action: 'reload' }] },
    { steps: [{ ...step, action: 'hidden' }] },
    { steps: [{ ...step, name: 'a\nb' }] },
    { steps: Array(33).fill(step) },
  ]) {
    assert.equal(webPolicy.safeParse({ ...policy, ...extra }).success, false)
  }
})
test('定位模板只允许逐行调整选中的表达式，保留断言和所有其它字节', () => {
  const fields = [{ variable: 'item', name: '方向' }]
  const before = "  const item = modal.getByLabel('方向', { exact: true })"
  const after = "  const item = modal.getByRole('combobox', { name: '方向', exact: true })"
  const inspect = (line: string, suffix = 'await expect(item).toBeVisible()') =>
    probeTemplate(Buffer.from('// Case\n' + line + '\n' + suffix), fields)
  assert.equal(inspect(before).selectors[0].line, 2)
  assert.equal(inspect(before).selectors[0].byRole, false)
  assert.equal(inspect(after).selectors[0].byRole, true)
  assert.equal(inspect(before).template, inspect(after).template)
  assert.notEqual(inspect(before).template, inspect(after, '').template)
  assert.throws(() => inspect(before, after))
  assert.throws(() => inspect(after.replace('true', 'false')))
  assert.throws(() => inspect(after + '; run()'))
  const probe = { path: 'tests/browser/control.spec.ts', template: inspect(before).template, fields }
  assert.ok(webPolicy.safeParse({ ...policy, probe }).success)
  for (const extra of [
    { path: '../../control.spec.ts' },
    { fields: [...fields, ...fields] },
    { template: 'changed' },
  ])
    assert.equal(webPolicy.safeParse({ ...policy, probe: { ...probe, ...extra } }).success, false)
})
test('前置故障后明确记录未执行，禁止把错误或跳过计为通过', () => {
  assert.match(checkStep(webCases[0]), /桌面端.*开始检查/)
  assert.match(checkStep(webCases[1], 'error'), /手机端.*检查异常/)
  assert.equal(checkStep('engineering.unknown'), '项目检查')
  assert.deepEqual(
    webSkipped('环境错误').map((x) => [x.name, x.status, x.cause]),
    webCases.map((k) => [k, 'error', 'environment']),
  )
  assert.deepEqual(
    webSkipped('构建失败', 'failed').map((x) => [x.status, x.metrics]),
    webCases.map(() => ['failed', { failure: 'prerequisite' }]),
  )
})
