// Explicitly opt in. This journey sends two real read requests on an isolated sample.
// No externally selected project, credential contents or conversation is loaded here.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { createApp } from '../../apps/server/http/app.ts'

if (!process.argv.includes('--use-account')) throw Error('需要 --use-account 确认两次真实只读请求。')
const data = await mkdtemp(join(tmpdir(), 'pine-live-'))
const { api, offices, ticket } = await createApp({
  storage: 'git',
  data,
  web: resolve('dist/web'),
  codex: true,
})
const browser = await chromium.launch({ headless: true, args: ['--disable-webgl'] })
const page = await browser.newPage()
const w = offices.lobby().workspaces[0].id
const state = () => offices.snapshot(w)
const button = (name) => page.getByRole('button', { name, exact: true })
const dialog = page.getByRole('dialog')
const message = '请只读检查商品页 style.css，定位标题截断原因。不要修改文件。'
async function read() {
  await button('Codex 只读').click()
  await dialog.getByPlaceholder(/需要员工/).fill(message)
  await dialog.getByRole('checkbox').check()
  await button('确认只读派单').click()
}
async function started(index) {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    const snapshot = state()
    const r = snapshot.runs[0]
    if (snapshot.runs.length === index && r.mode === 'read') {
      if (r.status === 'failed' || r.status === 'unknown') throw new Error(r.result)
      if (snapshot.events.some((e) => e.runId === r.id && e.type === 'model.started')) return r.id
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('真实模型未能在一分钟内进入运行状态。')
}
try {
  const address = await api.listen({ host: '127.0.0.1', port: 0 })
  await page.goto(address + '/#entry=' + ticket)
  await page.locator('aside .task-link').first().click()
  await read()
  const first = await started(1)
  await dialog.getByPlaceholder('给本轮追加要求').fill('请同时考虑桌面宽度，并用一句话说明。')
  await button('追加').click()
  await dialog.getByText('补充要求已送达。', { exact: true }).waitFor({ timeout: 18000 })
  await page.reload()
  await page.locator('aside .task-link').first().click()
  await button('再派一轮').waitFor({ timeout: 150000 })
  assert.equal(state().runs.length, 1)
  const run = state().runs[0]
  assert.equal(run.id, first)
  assert.equal(run.status, 'completed')
  assert.match(run.result, /标题|截断|溢出|white-space|ellipsis/i)
  console.log('首次派单、追加、页面刷新和同一运行结果已核对。')
  await button('再派一轮').click()
  await read()
  const second = await started(2)
  await button('停止').click()
  await dialog.getByText('已取消', { exact: true }).waitFor({ timeout: 60000 })
  assert.equal(state().runs[0].id, second)
  assert.equal(state().runs[0].status, 'interrupted')
  assert.equal(state().runs.length, 2)
  console.log('第二轮中断已确认。共两轮真实只读调用。')
} finally {
  await browser.close()
  const finished = state().runs.every((r) => ['completed', 'interrupted', 'failed'].includes(r.status))
  await api.close()
  if (!finished) console.warn('尚有待核对运行，临时工作区已保留。')
  if (finished) await rm(data, { recursive: true, force: true })
}
