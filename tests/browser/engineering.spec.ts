import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createApp } from '../../apps/server/http/app.js'
import { setIsolation } from '../../apps/server/domain/isolation.js'
import { projectConfig } from '../../apps/server/checkout/project.js'
import { defaultIsolation } from '../../packages/shared/isolation.js'
import { fixture } from '../workspace/fixture.js'

const engineering = {
  image: 'sha256:' + 'a'.repeat(64),
  digest: 'b'.repeat(64),
  checks: ['typecheck', 'build', 'test'],
}
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const openPreview = async (page: Page, d: Locator) => {
  await button(page, '项目中心').click()
  await button(d, '项目预览').click()
  await button(d, '工程验收').click()
}
async function fits(d: Locator) {
  expect(await d.locator('.sheet-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
    true,
  )
}

// A real owner session and planning service, with an in-memory LayerFS CLI.
// A synthetic image identifier is enough to save a plan. These tests never
// authorize execution, start a model process or ask Docker to run a project.
async function studio(
  page: Page,
  run: (context: {
    d: Locator
    rootId: string
    otherId: string
    move: () => void
    read: () => ReturnType<typeof projectConfig>
  }) => Promise<void>,
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pine-engineering-ui-')))
  const root = join(dir, 'source')
  const other = join(dir, 'static')
  let changed = false,
    launches = 0
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    const layers = fixture(dir)
    await mkdir(root)
    await mkdir(other)
    await writeFile(join(other, 'index.html'), '<h1>Catalog</h1>')
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        private: true,
        name: 'catalog',
        scripts: { build: 'tsc', test: 'node --test' },
        devDependencies: { typescript: '6.0.2' },
      }),
    )
    await writeFile(join(root, 'catalog.ts'), 'export const catalog = ["一月", "四月"]\n')
    await writeFile(join(root, 'catalog.test.ts'), "import { catalog } from './catalog.js'\n")
    const app = await createApp({
      storage: 'layerfs',
      data: join(dir, 'office'),
      web: resolve(process.env.PINE_PREVIEW_TEST_WEB || 'dist/web'),
      grants: [
        { path: root, write: true },
        { path: other, write: true },
      ],
      codex: true,
      start() {
        launches++
        throw new Error('未授权模型调用')
      },
      layerCall: async (...args) =>
        changed && args[0] === 'branch' && args[1] === 'get'
          ? { commit: '32' + 'c'.repeat(64) }
          : layers.call(...args),
    })
    try {
      const o = app.offices,
        s = o.store
      const [rootId, otherId] = o.lobby().available.map((r) => r.id)
      const w = s.transaction(() => o.create('编程室', [rootId, otherId])).id
      s.transaction(() => setIsolation(s, w, { ...defaultIsolation(), ai: 'container' }))
      const origin = await app.api.listen({ host: '127.0.0.1', port: 0 })
      await page.addInitScript((id) => sessionStorage.setItem('pine.office', id), w)
      await page.goto(origin + '/#entry=' + app.ticket).catch(() => {
        throw Error('无法打开测试入口')
      })
      const d = page.getByRole('dialog')
      await run({
        d,
        rootId,
        otherId,
        move: () => {
          changed = true
        },
        read: () => projectConfig(s, w, rootId),
      })
      expect(errors).toEqual([])
      expect(launches).toBe(0)
      expect(layers.state.publications).toBe(0)
    } finally {
      await app.api.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('工程验收 · 固定镜像配置、确认撤回和基线校验', async ({ page }) => {
  await studio(page, async ({ d, read, move }) => {
    await openPreview(page, d)
    const bundle = d.getByLabel('工程配置 JSON'),
      confirm = d.getByLabel(/已核对基线和镜像/),
      save = button(d, '保存方案')
    await expect(d.getByLabel('npm test')).not.toBeVisible()
    await bundle.fill(JSON.stringify({ ...engineering, checks: ['build'] }))
    await expect(d).toContainText('配置无效')
    await expect(confirm).toBeDisabled()
    await bundle.fill(JSON.stringify({ ...engineering, includeNewTests: false }))
    await expect(d).toContainText('配置无效')
    await bundle.fill(JSON.stringify({ ...engineering, includeNewTests: true }))
    await expect(d).toContainText('固定测试通过后，独立运行新增的 Node.js 测试。')
    await expect(confirm).toBeEnabled()
    await bundle.fill(JSON.stringify(engineering))
    await expect(d).not.toContainText('固定测试通过后，独立运行新增的 Node.js 测试。')
    await expect(save).toBeDisabled()
    await expect(button(d, '运行预览')).toBeDisabled()
    await confirm.check()
    await bundle.fill(JSON.stringify({ ...engineering, command: 'bash' }))
    await expect(confirm).not.toBeChecked()
    await expect(save).toBeDisabled()
    await bundle.fill(JSON.stringify(engineering))
    await expect(d).toContainText('类型检查 → 工程构建 → 工程测试')
    await d.getByText(/镜像 a{12}/).click()
    await page.setViewportSize({ width: 320, height: 800 })
    await fits(d)
    await confirm.check()
    await save.click()
    await expect(d).toContainText('已保存方案 v1')
    expect(read().engineering).toEqual(engineering)
    await expect(confirm).not.toBeChecked()
    await button(d, '常规验收').click()
    await expect(save).toBeDisabled()
    const replace = d.getByLabel(/同意替换工程验收方案/)
    await replace.check()
    await button(d, '工程验收').click()
    await expect(confirm).not.toBeChecked()
    await button(d, '常规验收').click()
    await replace.check()
    move()
    await save.click()
    await expect(d.getByRole('alert')).toContainText('基线已变化')
    expect(read().engineering).toEqual(engineering)
  })
})

test('工程研发 · 读取仓库、并行计划与独立审查草稿', async ({ page }) => {
  await studio(page, async ({ d, rootId, otherId }) => {
    await openPreview(page, d)
    await d.getByLabel('工程配置 JSON').fill(JSON.stringify(engineering))
    await d.getByLabel(/已核对基线和镜像/).check()
    await button(d, '保存方案').click()
    await expect(d).toContainText('已保存方案 v1')
    await button(d, '关闭').click()
    await button(page, '新建工单').click()
    await button(d, '智能规划').click()
    const brief = d.getByLabel('你想完成什么')
    await brief.fill('分析 catalog.ts 的选项')
    await d.getByLabel('关联研发项目').selectOption(rootId)
    const read = d.getByLabel(/允许读取仓库基线/)
    await d.getByText('调整分工与验收要求').click()
    await d.getByLabel('任务方向').selectOption('read')
    await read.check()
    await button(d, '本地预览').click()
    await expect(d).toContainText('仓库分析')
    await expect(d.locator('.planning-path li').first()).toContainText('只读分析')
    await expect(d).not.toContainText('工程构建')
    await button(d, '返回调整').click()
    await d.getByText('调整分工与验收要求').click()
    await d.getByLabel('任务方向').selectOption('auto')
    await brief.fill('修改 catalog.ts 模块，增加五月选项并补充测试')
    await expect(read).not.toBeChecked()
    await button(d, '本地预览').click()
    await expect(d).toContainText('勾选读取仓库')
    await button(d, '返回调整').click()
    await read.check()
    await button(d, '模型规划').click()
    await expect(d).toContainText('索引摘要将发送给规划人')
    await expect(button(d, '生成模型计划')).toBeDisabled()
    await button(d, '返回调整').click()
    await button(d, '本地预览').click()
    await expect(d).toContainText('仓库分析')
    await expect(d.locator('.engineering-summary').first()).toContainText('catalog.ts')
    const planned = d.locator('.planning-path li')
    await expect(planned).toHaveCount(5)
    await expect(planned.nth(1)).toContainText('仅非测试文件')
    await expect(planned.nth(2)).toContainText('仅新增测试文件')
    await expect(planned.nth(3)).toContainText('非测试文件与新增测试')
    await expect(planned.last()).toContainText('独立审查')
    await d.getByText(/仓库索引与基线/).click()
    await page.setViewportSize({ width: 320, height: 800 })
    await fits(d)
    await d.getByLabel(/已核对项目和研发步骤/).check()
    await button(d, '保存研发目标草稿').click()
    await expect(button(d, '授权并启动')).toBeDisabled()
    const goal = d.locator('.goal-path li')
    await expect(goal.nth(1)).toContainText('仅非测试文件')
    await expect(goal.nth(2)).toContainText('仅新增测试文件')
    await expect(goal.last()).toContainText('独立审查')
    await expect(d).toContainText('工程测试')
    await fits(d)
    await button(d, '重新规划').click()
    const steps = d.locator('.goal-step')
    const source = steps.nth(1).getByLabel('写入范围')
    const tests = steps.nth(2).getByLabel('写入范围')
    const mode = steps.nth(1).getByLabel('执行方式')
    await expect(source).toHaveValue('source')
    await expect(tests).toHaveValue('tests')
    await expect(steps.last().getByLabel('写入范围')).toHaveCount(0)
    await mode.selectOption('read')
    await expect(source).toHaveCount(0)
    await mode.selectOption('write')
    await expect(source).toHaveValue('')
    await source.selectOption('source')
    const paths = steps.nth(1).getByLabel('限定写入路径')
    await paths.fill('../outside.ts')
    await expect(button(d, '保存新版草稿')).toBeDisabled()
    await paths.fill('src/search.ts\nsrc/search.ts')
    await expect(button(d, '保存新版草稿')).toBeDisabled()
    await paths.fill('src/search.ts\nsrc/search.css')
    await fits(d)
    const assignee = steps.last().getByLabel('负责人')
    const original = await assignee.inputValue()
    await expect(steps.last().getByLabel('执行方式')).toHaveValue('review')
    await assignee.selectOption(await steps.nth(1).getByLabel('负责人').inputValue())
    await expect(d).toContainText('独立审查人不能参与')
    await expect(button(d, '保存新版草稿')).toBeDisabled()
    await assignee.selectOption(original)
    await button(d, '保存新版草稿').click()
    await expect(d.getByLabel('计划版本')).toHaveValue('2')
    await expect(goal.nth(1)).toContainText('src/search.ts、src/search.css')
    await expect(goal.last()).toContainText('独立审查')
    await expect(goal.nth(1)).toContainText('仅非测试文件')
    await button(d, '重新规划').click()
    const project = d.getByLabel('项目仓库')
    await project.selectOption(otherId)
    await expect(steps.getByLabel('写入范围')).toHaveCount(0)
    await project.selectOption(rootId)
    await expect(paths).toHaveValue('')
    await expect(source).toHaveValue('')
    await expect(tests).toHaveValue('')
    await expect(steps.last().getByLabel('执行方式')).toHaveValue('review')
    await source.selectOption('source')
    await tests.selectOption('tests')
    await steps.nth(3).getByLabel('写入范围').selectOption('source')
    await button(d, '保存新版草稿').click()
    await expect(d.getByLabel('计划版本')).toHaveValue('3')
    await expect(goal.nth(2)).toContainText('仅新增测试文件')
    await expect(goal.nth(3)).toContainText('仅非测试文件')
    await expect(goal.last()).toContainText('独立审查')
    await expect(d.getByText(/仓库索引与基线/)).toHaveCount(0)
    await expect(button(d, '授权并启动')).toBeDisabled()
    await d.getByLabel('计划版本').selectOption('1')
    await expect(goal.nth(3)).toContainText('非测试文件与新增测试')
    await expect(d.getByText(/仓库索引与基线/)).toHaveCount(1)
  })
})
