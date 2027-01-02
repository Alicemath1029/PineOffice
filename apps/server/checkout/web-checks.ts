import { join } from 'node:path'
import type { Page, Locator } from 'playwright'
import type { WebPolicy, WebStep } from '../../../packages/shared/web-checks.js'
import { viewports, webCases, type EngineeringConfig } from '../../../packages/shared/project.js'
import type { IsolationPolicy } from '../../../packages/shared/isolation.js'
import type { Result } from '../domain/evidence.js'
import type { CheckProgress } from './verify.js'
import { digest, type Files } from './engineering-snapshot.js'
import type { Docker } from './engineering-docker.js'
import { freshFile } from './io.js'
import { withWebRuntime } from './web-runtime.js'

type Probe = NonNullable<WebPolicy['probe']>
type Device = (typeof viewports)[number]

// Extract only two literal Playwright expressions. The rest of the test is opaque
// and must match the operator's template byte-for-byte, including all assertions.
export function probeTemplate(bytes: Buffer, fields: Probe['fields']) {
  if (bytes.length > 128 * 1024) throw new Error('定位用例过大。')
  const lines = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).split('\n')
  const selectors = fields.map(({ variable, name }) => {
    const prefix = 'const ' + variable + ' = modal.'
    const label = prefix + "getByLabel('" + name + "', { exact: true })"
    const role = prefix + "getByRole('combobox', { name: '" + name + "', exact: true })"
    const matches = lines.flatMap((line, i) => ([label, role].includes(line.trim()) ? [i] : []))
    if (matches.length !== 1) throw new Error('定位表达式缺失或不唯一。')
    const index = matches[0],
      byRole = lines[index].trim() === role
    lines[index] = lines[index].replace(byRole ? role : label, role)
    return { name, byRole, line: index + 1 }
  })
  return { template: digest(lines.join('\n')), selectors }
}

function locate(page: Page, step: Exclude<WebStep, { action: 'reload' }>) {
  if (step.role === 'label') return page.getByLabel(step.name, { exact: true })
  if (step.role === 'text') return page.getByText(step.name, { exact: true })
  return page.getByRole(step.role, { name: step.name, exact: true })
}

async function waitValue(locator: Locator, value: string) {
  await locator.waitFor({ state: 'visible' })
  const until = Date.now() + 4000
  do {
    if ((await locator.inputValue()) === value) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  } while (Date.now() < until)
  return false
}
async function perform(page: Page, step: WebStep) {
  if (step.action === 'reload') return !!(await page.reload({ waitUntil: 'domcontentloaded' }))?.ok()
  const target = locate(page, step)
  switch (step.action) {
    case 'fill':
      await target.fill(step.value)
      break
    case 'click':
      await target.click()
      break
    case 'select':
      await target.selectOption({ label: step.value })
      break
    case 'value':
      return waitValue(target, step.value)
    default:
      await target.waitFor({ state: step.action })
  }
  return true
}
const actionNames = {
  click: '点击',
  fill: '输入',
  select: '选择',
  visible: '可见',
  hidden: '隐藏',
  value: '值匹配',
  reload: '刷新',
}
const deviceName = (device: Device) => (device.name === 'mobile' ? '手机端' : '桌面端')

export function webSkipped(
  reason: string,
  status: 'failed' | 'error' = 'error',
  cause: Result['cause'] = 'environment',
): Result[] {
  return webCases.map((name) => ({
    name,
    status,
    message: reason,
    ...(status === 'error' ? { cause } : {}),
    metrics: { failure: 'prerequisite' },
  }))
}

export async function verifyWeb(
  docker: Docker,
  config: EngineeringConfig,
  files: Files,
  isolation: IsolationPolicy,
  output: string,
  progress?: CheckProgress,
  signal?: AbortSignal,
): Promise<Result[]> {
  const web = config.web!
  const webDigest = digest(JSON.stringify(web))
  const deadline = AbortSignal.timeout(isolation.timeoutSec * 1000)
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
  const results: Result[] = []
  try {
    // Each viewport starts with a fresh service and data store. Replaying the
    // same write on a shared service would contaminate the second scenario.
    for (const [index, device] of viewports.entries()) {
      stop.throwIfAborted()
      const name = webCases[index],
        mobile = device.name === 'mobile'
      progress?.(name)
      const start = Date.now()
      const result = await withWebRuntime(
        docker,
        config,
        files,
        isolation,
        async (browser, origin, fixture) => {
          const context = await fixture.context({
            viewport: { width: device.width, height: device.height },
            isMobile: mobile,
            hasTouch: mobile,
            locale: 'zh-CN',
            timezoneId: 'Asia/Shanghai',
            reducedMotion: 'reduce',
            deviceScaleFactor: 1,
          })
          try {
            context.setDefaultTimeout(6000)
            const page = await context.newPage()
            let httpStatus: number | undefined,
              pageErrors = 0,
              consoleErrors = 0,
              stage = 0
            page.on('pageerror', () => pageErrors++)
            page.on('console', (m) => {
              if (m.type() === 'error') consoleErrors++
            })
            page.on('response', (r) => {
              if (
                r.status() >= 400 &&
                ['fetch', 'xhr', 'document'].includes(r.request().resourceType()) &&
                new URL(r.url()).origin === origin
              )
                httpStatus ??= r.status()
            })
            const url =
              web.app === 'pineoffice'
                ? origin + '/#entry=' + encodeURIComponent(fixture.tickets[index])
                : origin + '/'
            if (!(await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 }))?.ok())
              throw new Error('候选服务未就绪。')
            let failure: 'ui' | 'api' | 'test' | undefined,
              note = '',
              path: string | undefined,
              firstMismatch = 0
            for (const step of web.steps) {
              stop.throwIfAborted()
              stage++
              const ok = await perform(page, step).catch((e) => {
                if (
                  page.isClosed() ||
                  !browser.isConnected() ||
                  step.action === 'reload' ||
                  !(
                    e instanceof Error &&
                    (e.name === 'TimeoutError' || e.message.includes('strict mode violation'))
                  )
                )
                  throw e
                return false
              })
              if (!ok) {
                failure = 'ui'
                note = '第 ' + stage + ' 步 · ' + actionNames[step.action] + '未满足'
                break
              }
            }
            if (!failure && mobile && web.probe) {
              const probe = web.probe,
                bytes = files.get(probe.path)
              const parsed = bytes && probeTemplate(bytes, probe.fields)
              if (!parsed || parsed.template !== probe.template)
                throw new Error('定位用例不符合已批准的断言模板。')
              const modal = page.getByRole('dialog')
              const mismatches: string[] = []
              for (const selector of parsed.selectors) {
                stage++
                const control = modal.getByRole('combobox', { name: selector.name, exact: true })
                if ((await control.count()) !== 1 || !(await control.isVisible())) {
                  failure = 'ui'
                  note = '组合框缺失或不可见 · 第 ' + stage + ' 步'
                  break
                }
                const candidate = selector.byRole
                  ? control
                  : modal.getByLabel(selector.name, { exact: true })
                if (
                  (await candidate.count()) !== 1 ||
                  !(await candidate.evaluate((el) => el.tagName === 'SELECT')) ||
                  !(await candidate.isVisible())
                ) {
                  firstMismatch ||= stage
                  mismatches.push(probe.path + ':' + selector.line + ':1')
                }
              }
              if (!failure && mismatches.length) {
                failure = 'test'
                stage = firstMismatch
                path = probe.path
                note =
                  mismatches.join('，') +
                  ' · 精确标签未匹配，按 combobox 角色和相同名称精确匹配可见。仅调整这些定位表达式，保留全部断言和其他字节。'
              }
            }
            if (
              !failure &&
              !(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
            ) {
              failure = 'ui'
              note = '页面横向溢出'
            }
            if (httpStatus) {
              failure = 'api'
              note = 'HTTP ' + httpStatus
            } else if (pageErrors) {
              failure = 'ui'
              note = '页面脚本异常'
            }
            if (page.isClosed() || !browser.isConnected() || new URL(page.url()).origin !== origin)
              throw new Error('浏览器会话异常。')
            const screenshot = join(output, name + '.png')
            await freshFile(
              screenshot,
              await page.screenshot({ type: 'png', animations: 'disabled', timeout: 6000 }),
            )
            stop.throwIfAborted()
            const title = failure
              ? { ui: '界面交互失败', test: '测试定位失败', api: '接口响应异常' }[failure]
              : '通过 ' + stage + ' 步'
            const result: Result = {
              name,
              status: failure ? 'failed' : 'passed',
              screenshot,
              message: [deviceName(device), title, note].filter(Boolean).join(' · '),
              metrics: {
                ms: Date.now() - start,
                stage,
                digest: config.digest,
                image: config.image,
                webDigest,
                browser: browser.version(),
                httpStatus,
                consoleErrors,
                pageErrors,
                failure,
                path: failure === 'test' ? path : undefined,
              },
            }
            return result
          } finally {
            await context.close()
          }
        },
        stop,
      )
      results.push(result)
      progress?.(name, result.status)
    }
    return results
  } catch {
    signal?.throwIfAborted()
    const missing = webSkipped(
      deadline.aborted
        ? '浏览器验收超时，已停止。'
        : '隔离服务、浏览器或固定用例无法核对。请检查运行环境和策略。',
      'error',
      deadline.aborted ? 'timeout' : 'environment',
    ).slice(results.length)
    for (const item of missing) progress?.(item.name, item.status)
    return results.concat(missing)
  }
}
