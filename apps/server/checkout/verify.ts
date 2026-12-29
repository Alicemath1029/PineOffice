import { browserLaunchFailure } from './browser.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright'
import { MiB, outside, fixedFile, freshFile, isMissing, realDir } from './io.js'

const cases = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const
const entry = 'https://preview.pine.invalid/'
const title = '松林周末徒步路线指南'
const policy = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'none'",
  "object-src 'none'",
  "connect-src 'none'",
  "img-src 'none'",
  "frame-src 'none'",
].join('; ')

interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}
export type StorefrontResult = {
  name: 'desktop' | 'mobile'
  status: 'passed' | 'failed' | 'error'
  message: string
  cause?: 'environment' | 'timeout' | 'unavailable'
  screenshot?: string
  metrics?: {
    width: number
    height: number
    browser: string
    text: string
    lines: number
    overflowX: number
    overflowY: number
    pageOverflow: number
    title: Bounds | null
    button: Bounds | null
  }
}

type Resource = { contentType: string; body: Buffer }
const assetTypes = [
  ['index.html', 'text/html; charset=utf-8'],
  ['style.css', 'text/css; charset=utf-8'],
  ['trail.woff2', 'font/woff2'],
  ['latin.woff2', 'font/woff2'],
] as const

async function loadResources(root: string) {
  const resources = new Map<string, Resource>()
  for (const [file, contentType] of assetTypes) {
    const body = await fixedFile(join(root, file), 2 * MiB).catch((error: unknown) => {
      if (isMissing(error)) return undefined
      throw error
    })
    if (body) resources.set(entry + file, { body, contentType })
  }
  return resources
}

async function measure(
  browser: Browser,
  resources: Map<string, Resource>,
  output: string,
  spec: (typeof cases)[number],
  signal: AbortSignal,
): Promise<StorefrontResult> {
  const { name, width, height } = spec
  // No listening socket, cookies, shared context, user profile or filesystem URL.
  const context = await browser.newContext({
    javaScriptEnabled: false,
    serviceWorkers: 'block',
    acceptDownloads: false,
    offline: true,
    viewport: { width, height },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: 'light',
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    isMobile: name === 'mobile',
  })
  const stop = () => {
    void context.close().catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    context.setDefaultTimeout(6_000)
    const denied = new Set<string>()
    await context.route('**/*', async (route) => {
      const req = route.request()
      const resource = resources.get(req.url())
      if (req.method() !== 'GET' || !resource) {
        denied.add(req.resourceType())
        return route.abort('blockedbyclient')
      }
      return route.fulfill({
        ...resource,
        headers: {
          'content-security-policy': policy,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        },
      })
    })
    const page = await context.newPage()
    await page.goto(entry + 'index.html', { waitUntil: 'load' })
    const metrics = await page.evaluate(async () => {
      await document.fonts.ready
      const heading = document.querySelector<HTMLElement>('[data-testid="title"]')
      const purchase = document.querySelector<HTMLElement>('[data-testid="buy"]')
      if (!heading || !purchase) return null
      const titleRect = heading.getBoundingClientRect()
      const buyRect = purchase.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(heading)
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
      const style = getComputedStyle(heading)
      const actualLines = new Set(rects.map((r) => Math.round(r.top))).size
      const left = Math.min(...rects.map((r) => r.left))
      const right = Math.max(...rects.map((r) => r.right))
      // The CJK font em box can exceed the CSS line box even when every glyph fits.
      const visible = [heading, purchase].every((el) => {
        let cursor: HTMLElement | null = el
        const rect = el.getBoundingClientRect()
        if (
          !rect.width ||
          !rect.height ||
          rect.left < -0.5 ||
          rect.right > innerWidth + 0.5 ||
          rect.top < -0.5 ||
          rect.bottom > innerHeight + 0.5
        )
          return false
        while (cursor) {
          const css = getComputedStyle(cursor)
          if (
            css.visibility !== 'visible' ||
            Number(css.opacity) < 0.1 ||
            css.display === 'none' ||
            css.clipPath !== 'none'
          )
            return false
          if (
            cursor !== el &&
            (css.overflowX === 'hidden' ||
              css.overflowY === 'hidden' ||
              css.overflowX === 'clip' ||
              css.overflowY === 'clip')
          ) {
            const bound = cursor.getBoundingClientRect()
            if (
              rect.bottom > bound.bottom + 1 ||
              rect.top < bound.top - 1 ||
              rect.right > bound.right + 1 ||
              rect.left < bound.left - 1
            )
              return false
          }
          cursor = cursor.parentElement
        }
        return true
      })
      const lineHeight = parseFloat(style.lineHeight) || 0
      return {
        text: heading.innerText.trim().slice(0, 180),
        lines: actualLines,
        overflowX: Math.max(
          heading.scrollWidth - heading.clientWidth,
          Math.ceil(right - titleRect.right - 1),
          Math.ceil(titleRect.left - left - 1),
          0,
        ),
        overflowY: Math.max(
          heading.scrollHeight - heading.clientHeight,
          Math.ceil(lineHeight * actualLines - titleRect.height - 1),
          0,
        ),
        pageOverflow: Math.max(document.documentElement.scrollWidth - innerWidth, 0),
        title: {
          left: titleRect.left,
          right: titleRect.right,
          top: titleRect.top,
          bottom: titleRect.bottom,
        },
        button: { left: buyRect.left, right: buyRect.right, top: buyRect.top, bottom: buyRect.bottom },
        visible:
          visible &&
          parseFloat(style.fontSize) >= 16 &&
          style.color !== 'rgba(0, 0, 0, 0)' &&
          purchase.innerText.trim() === '加入购物袋',
        viewport: innerWidth,
        loaded:
          [...document.fonts].some((font) => font.family === 'Trail' && font.status === 'loaded') &&
          document.fonts.check('40px Trail', heading.innerText),
      }
    })
    const bytes = await page.screenshot({ type: 'png', animations: 'disabled', timeout: 6_000 })
    signal.throwIfAborted()
    if (bytes.length > 4 * MiB) throw new Error('截图过大')
    const screenshot = join(output, name + '.png')
    await freshFile(screenshot, bytes)
    if (!metrics)
      return { name, status: 'failed', message: '找不到商品标题或购买按钮，请保留测试标识', screenshot }
    const { title: box, button, visible, loaded, viewport, ...rest } = metrics
    const blockers: string[] = []
    if (denied.size || resources.size !== assetTypes.length || !loaded)
      blockers.push('页面必须使用完整的本地资源与指定字体')
    if (viewport !== width) blockers.push('页面视口宽度异常')
    if (rest.text !== title) blockers.push('标题文案被更换')
    if (!visible || rest.lines < 1) blockers.push('标题或购买按钮不可见')
    if (rest.lines > 1 && name === 'desktop') blockers.push('桌面标题需要保持一行')
    if (rest.overflowX > 0) blockers.push('标题横向溢出 ' + rest.overflowX + ' px')
    if (rest.overflowY > 0) blockers.push('标题高度不足 ' + rest.overflowY + ' px')
    if (rest.pageOverflow > 0) blockers.push('页面横向滚动 ' + rest.pageOverflow + ' px')
    if (
      box.bottom > button.top &&
      box.top < button.bottom &&
      box.right > button.left &&
      box.left < button.right
    )
      blockers.push('标题与购买按钮重叠')
    const message =
      width +
      ' × ' +
      height +
      ' · ' +
      (blockers.length
        ? blockers.join('。')
        : '标题完整显示，共 ' + rest.lines + ' 行。按钮可见，页面无横向滚动')
    return {
      name,
      status: blockers.length ? 'failed' : 'passed',
      screenshot,
      message,
      metrics: { ...rest, title: box, button, width, height, browser: browser.version() },
    }
  } finally {
    signal.removeEventListener('abort', stop)
    await context.close()
  }
}

function failure(
  name: StorefrontResult['name'],
  message: string,
  cause: StorefrontResult['cause'] = 'environment',
): StorefrontResult {
  return { name, status: 'error', message, cause }
}

export type CheckProgress = (name: string, status?: StorefrontResult['status']) => void
export async function verify(
  cwd: string,
  outputDir: string,
  progress?: CheckProgress,
  signal?: AbortSignal,
  mobileFirst = false,
): Promise<StorefrontResult[]> {
  let browser: Browser | undefined, home: string | undefined
  let reason = '无法读取商品页资源或创建证据目录'
  try {
    const root = await realDir(cwd)
    const output = await outside(outputDir, root)
    const resources = await loadResources(root)
    if (!resources.has(entry + 'index.html')) {
      return cases.map(({ name }) => ({ name, status: 'failed', message: '商品页入口 index.html 不存在' }))
    }
    home = await mkdtemp(join(tmpdir(), 'pine-browser-'))
    reason = '无法启动隔离浏览器，请运行 pnpm exec playwright install chromium 并检查系统依赖'
    signal?.throwIfAborted()
    browser = await chromium.launch({
      headless: true,
      timeout: 12_000,
      chromiumSandbox: true,
      env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home, LANG: 'en_US.UTF-8' },
      args: ['--disable-background-networking', '--disable-sync', '--no-first-run'],
    })
    const results: StorefrontResult[] = []
    for (const spec of mobileFirst ? [...cases].reverse() : cases) {
      signal?.throwIfAborted()
      progress?.(spec.name)
      const stop = new AbortController()
      const job = measure(
        browser,
        resources,
        output,
        spec,
        signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
      )
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const expired = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            stop.abort()
            reject(new Error('验证超时'))
          }, 12_000)
        })
        results.push(await Promise.race([job, expired]))
      } catch (error) {
        signal?.throwIfAborted()
        results.push(
          stop.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
            ? failure(spec.name, '浏览器验证超时。', 'timeout')
            : failure(spec.name, '浏览器验证异常，请检查页面和证据目录后重试'),
        )
      } finally {
        clearTimeout(timer)
      }
      progress?.(spec.name, results[results.length - 1].status)
    }
    return results
  } catch (error) {
    signal?.throwIfAborted()
    if (home && !browser) reason = browserLaunchFailure(error)
    return cases.map(({ name }) =>
      failure(
        name,
        reason,
        error instanceof Error && error.name === 'TimeoutError'
          ? 'timeout'
          : home && !browser
            ? 'unavailable'
            : 'environment',
      ),
    )
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (home) await rm(home, { recursive: true, force: true }).catch(() => {})
  }
}
