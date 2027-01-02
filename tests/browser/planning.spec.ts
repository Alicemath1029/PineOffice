import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { CodexOptions } from '../../apps/server/codex/index.js'
import { createApp } from '../../apps/server/http/app.js'
import type { Proposal } from '../../packages/shared/planning.js'
import { defaultProject } from '../../packages/shared/project.js'
import { fixture } from '../workspace/fixture.js'
import { httpsStudio } from './https.js'

test.use({ ignoreHTTPSErrors: true })
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const start = (d: Locator) => button(d, '确认并开始')
const approve = (d: Locator) => d.getByRole('checkbox', { name: /已核对分工/ })
const delivery = (d: Locator) => d.locator('.general-text')

async function fits(d: Locator) {
  expect(
    await d.evaluate((node) =>
      [node, ...node.querySelectorAll('.sheet-content,.planning,.planning button')].every(
        (e) => e.scrollWidth <= e.clientWidth + 1,
      ),
    ),
  ).toBe(true)
}

// The browser, owner permissions, plans, receipts and scheduler are real.
// Replace only the model process and the LayerFS CLI.
async function studio(
  page: Page,
  replies: string[] | false,
  run: (d: Locator, calls: CodexOptions[], rootId: string) => Promise<void>,
  local = false,
  dynamic = false,
) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'pine-planning-')))
  const root = join(base, 'source')
  const calls: CodexOptions[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await mkdir(root)
    await writeFile(join(root, 'index.html'), '<h1>hello</h1>')
    const config: Parameters<typeof createApp>[0] = {
      data: join(base, 'office'),
      web: resolve(process.env.PINE_PREVIEW_TEST_WEB || 'dist/web'),
      storage: local ? 'layerfs' : 'git',
      layerCall: fixture(base).call,
      grants: local ? [{ path: root, write: true }] : [],
      codex: !!replies,
      start(options) {
        calls.push(options)
        options.onDispatch?.()
        options.onIdentity(randomUUID(), randomUUID())
        options.onUsage?.({ input: 21, output: 10, cached: 0, costUsd: 0.01 })
        return {
          result: Promise.resolve({
            status: 'completed',
            text: (replies && replies[calls.length - 1]) || '意外调用',
          }),
          async steer() {},
          async interrupt() {},
          dispose() {},
        }
      },
    }
    const remote = local ? undefined : await httpsStudio(config)
    const app = remote ?? (await createApp(config))
    try {
      const origin = remote?.origin ?? (await app.api.listen({ host: '127.0.0.1', port: 0 }))
      const o = app.offices
      const space = o.store.transaction(() =>
        o.create('规划室', local ? [o.lobby().available[0].id] : [], undefined, dynamic),
      ).id
      const rootId = o.snapshot(space).roots[0]?.id ?? ''
      if (local)
        o.store.run(
          'INSERT INTO project_config VALUES(?,?,1,?)',
          space,
          rootId,
          JSON.stringify({ ...defaultProject(), enabled: true }),
        )
      await page.addInitScript((id) => sessionStorage.setItem('pine.office', id), space)
      await page.goto(origin + '/#entry=' + app.ticket).catch(() => {
        throw Error('无法打开测试入口')
      })
      await button(page, '新建工单').click()
      const d = page.getByRole('dialog')
      if (!dynamic) await button(d, '智能规划').click()
      await run(d, calls, rootId)
      expect(errors).toEqual([])
    } finally {
      if (remote) await remote.close()
      else await app.api.close()
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

const suggestion: Proposal = {
  route: 'text',
  title: '校对邀请函',
  summary: '先整理活动信息再撰写',
  format: 'document',
  requirements: ['说明时间和地址'],
  questions: [],
  steps: [
    { role: '信息校对员', instruction: '核对原文', capability: 'checking', dependsOn: [] },
    { role: '邀请函撰稿人', instruction: '整理邀请函', capability: 'writing', dependsOn: [0] },
  ],
  development: [],
}

test('按需组队 · 从零成员到文字交付，组队与调用授权分开', async ({ page }) => {
  await studio(
    page,
    ['湖边漫步，午后乘船。'],
    async (d, calls) => {
      const request = '写一篇周末游记，上午湖边漫步，下午乘船'
      await d.getByLabel('项目需求').fill(request)
      await button(d, '预览分工').click()
      await expect(d.getByLabel('岗位')).toHaveValue('内容编辑')
      await button(d, '确认组队').click()
      await expect(d.getByLabel('你想完成什么')).toHaveValue(request)
      await button(d, '本地预览').click()
      await expect(d).toContainText('本轮调用 1 次')
      await expect(start(d)).toBeDisabled()
      expect(calls).toHaveLength(0)
      await approve(d).check()
      await start(d).click()
      await expect(delivery(d)).toContainText('午后乘船')
      expect(calls).toHaveLength(1)
      await button(d, '关闭').click()
      await button(page, '新建工单').click()
      await expect(button(d, '按需组队')).toBeVisible()
    },
    false,
    true,
  )
})

test('按需组队 · 已连接仓库时先建草稿，空名单不能直接授权研发目标', async ({ page }) => {
  await studio(
    page,
    false,
    async (d, calls) => {
      await button(d, '关闭').click()
      await button(page, '项目中心').click()
      await button(d, '研发目标').click()
      await expect(d).toContainText('请先邀请成员')
      await expect(button(d, '新建目标')).toBeDisabled()
      await button(d, '关闭').click()
      await button(page, '新建工单').click()
      await d.getByLabel('项目需求').fill('修复登录页面')
      await button(d, '预览分工').click()
      await expect(d.getByLabel('确认组队后')).toHaveValue('draft')
      await button(d, '确认组队').click()
      await expect(d).toHaveAccessibleName('派发工单')
      expect(calls).toHaveLength(0)
    },
    true,
    true,
  )
})

test('智能规划 · 模型建议独立授权、交接与逐项验收', async ({ page }) => {
  await studio(
    page,
    [JSON.stringify(suggestion), '校对记录：日期无误', '诚邀您周三下午三点前往大礼堂'],
    async (d, calls) => {
      await d.getByLabel('你想完成什么').fill('起草周三下午三点在大礼堂举办活动的邀请函')
      await button(d, '模型规划').click()
      const generate = button(d, '生成模型计划')
      await expect(generate).toBeDisabled()
      await d.getByLabel('仅授权本次模型规划').check()
      await button(d, '通用任务').click()
      await button(d, '智能规划').click()
      await expect(d.getByLabel('你想完成什么')).toHaveValue(/邀请函/)
      await button(d, '模型规划').click()
      await expect(generate).toBeDisabled()
      await d.getByLabel('仅授权本次模型规划').check()
      expect(calls).toHaveLength(0)
      await generate.click()
      await button(d, '查看计划').click()
      await expect(d).toContainText('信息校对员')
      await expect(d).toContainText('邀请函撰稿人')
      await expect(d).toContainText('本轮调用 2 次')
      await expect(d).toContainText('62 Token')
      await expect(d).not.toContainText('"dependsOn"')
      await expect(start(d)).toBeDisabled()
      expect(calls).toHaveLength(1)
      await approve(d).check()
      await start(d).click()
      await expect(delivery(d)).toContainText('大礼堂')
      expect(calls).toHaveLength(3)
      expect(calls[2].prompt).toContain('校对记录：日期无误')
      const accept = button(d, '确认验收')
      await expect(accept).toBeDisabled()
      await d.getByLabel('说明时间和地址').check()
      await accept.click()
      await expect(accept).toHaveCount(0)
      await button(d, '关闭').click()
      await button(page, '工单').click()
      await page.getByRole('button', { name: /规划 · 起草/ }).click()
      await button(d, '查看计划').click()
      await button(d, '查看已创建的工单').click()
      await expect(delivery(d)).toContainText('大礼堂')
      expect(calls).toHaveLength(3)
    },
  )
})

test('智能规划 · 复合任务先验收方案再保存研发草稿', async ({ page }) => {
  await studio(
    page,
    ['建议从校园内二手书展示页开始。'],
    async (d, calls, rootId) => {
      await d.getByLabel('你想完成什么').fill('先评估校园二手平台的可行性，确认后再开发首页')
      await d.getByText('调整分工与验收要求').click()
      await d.getByLabel('文字任务人数').selectOption('1')
      await button(d, '本地预览').click()
      await expect(d).toContainText('本轮仅交付文字方案')
      await approve(d).check()
      await start(d).click()
      await expect(delivery(d)).toContainText('二手书')
      await expect(button(d, '预览研发计划')).toHaveCount(0)
      for (const checkbox of await d.getByRole('checkbox').all()) await checkbox.check()
      await button(d, '确认验收').click()
      await d.getByLabel('关联研发项目').selectOption(rootId)
      await button(d, '预览研发计划').click()
      const save = button(d, '保存研发目标草稿')
      await expect(save).toBeDisabled()
      await expect(d).toContainText('最多 620 字')
      await d.getByText('查看草稿需求与约束').click()
      await expect(d.locator('.planning')).toContainText('二手书')
      await d.getByLabel(/已核对项目和研发步骤/).check()
      await save.click()
      await expect(button(d, '授权并启动')).toBeDisabled()
      expect(calls).toHaveLength(1)
    },
    true,
  )
})

test('智能规划 · 无执行器仍可预览、不派单', async ({ page }) => {
  await studio(page, false, async (d, calls) => {
    await d.getByLabel('你想完成什么').fill('起草周末登山活动的邀请函')
    await button(d, '本地预览').click()
    await expect(d).toContainText('可用的模型执行器不足')
    await expect(d.getByRole('list', { name: '本轮分工' })).toBeVisible()
    await expect(start(d)).toHaveCount(0)
    expect(calls).toHaveLength(0)
  })
})

test('智能规划 · 手机澄清、暂停调整和离线保护 @no-webgl', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  const clarify = JSON.stringify({ request: 'clarify', reason: '请说明目标语言' })
  await studio(page, [clarify, 'Good morning!'], async (d, calls) => {
    await d.getByLabel('你想完成什么').fill('翻译这段文字')
    await fits(d)
    await button(d, '本地预览').click()
    await expect(d).toContainText('还需要确认')
    await fits(d)
    await d.getByLabel('背景与材料').fill('早上好！')
    await button(d, '本地预览').click()
    await expect(start(d)).toBeDisabled()
    await approve(d).check()
    await fits(d)
    await page.context().setOffline(true)
    await expect(start(d)).toBeDisabled()
    expect(calls).toHaveLength(0)
    await page.context().setOffline(false)
    await start(d).click()
    await expect(d).toContainText('请说明目标语言')
    await expect(d).not.toContainText(clarify)
    await expect(delivery(d)).toHaveCount(0)
    await d.getByLabel('补充说明与调整建议').fill('请译为英文')
    await button(d, '预览调整方案').click()
    await expect(start(d)).toBeDisabled()
    await fits(d)
    expect(calls).toHaveLength(1)
    await approve(d).check()
    await start(d).click()
    await expect(delivery(d)).toHaveText('Good morning!')
    await expect(d.getByLabel('查看轮次')).toBeVisible()
    await fits(d)
    expect(calls).toHaveLength(2)
    expect(calls[1].prompt).toContain('请译为英文')
  })
})
