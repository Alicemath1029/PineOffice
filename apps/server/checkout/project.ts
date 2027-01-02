import { verifyEngineering } from './engineering.js'
import { browserLaunchFailure } from './browser.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright'
import {
  projectRequirements,
  pageCase,
  projectSchema,
  defaultProject,
  viewports,
  type ProjectConfig,
  type ProjectPage,
} from '../../../packages/shared/project.js'
import type { Store } from '../store/index.js'
import { defaultIsolation, type IsolationPolicy } from '../../../packages/shared/isolation.js'
import type { Result } from '../domain/evidence.js'
import type { CheckProgress } from './verify.js'
import { MiB, outside, realDir, freshFile } from './io.js'
import { projectAssets, type Assets, buildInContainer } from './project-container.js'

export { projectSql } from '../store/project-schema.js'

export function projectConfig(store: Store, w: string, rootId: string): ProjectConfig {
  if (store.version < 4) return defaultProject()
  const row = store.one<{ version: number; settings: string }>(
    'SELECT version,settings FROM project_config WHERE workspace_id=? AND root_id=?',
    w,
    rootId,
  )
  return row ? projectSchema.parse({ ...JSON.parse(row.settings), version: row.version }) : defaultProject()
}

export const previewOrigin = 'https://page.pine.invalid'
const csp = [
  "default-src 'none'",
  "base-uri 'none'",
  "script-src 'none'",
  "object-src 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "worker-src 'none'",
].join('; ')

function pageURL(path: string) {
  return (
    previewOrigin +
    '/' +
    path
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/')
  )
}

// Never allow page input to become a filesystem path. Chromium only sees the bounded,
// preloaded map. Scripts require per-repository opt-in. Workers and external resources remain blocked.
async function measure(
  browser: Browser,
  assets: Assets,
  output: string,
  spec: ProjectPage,
  index: number,
  device: (typeof viewports)[number],
  renderScripts: boolean,
): Promise<Result> {
  const { width, height } = device
  const name = pageCase(index, device.name)
  let path = spec.route.slice(1)
  if (!path || path.endsWith('/') || !assets.has(path)) path = path.replace(/\/?$/, '/') + 'index.html'
  path = path.replace(/^\//, '')
  const entry = assets.get(path)
  if (!entry?.type.startsWith('text/html'))
    return {
      name,
      status: 'failed',
      message: spec.route + ' · 未找到可用的 HTML 入口，请核对静态目录和页面路由。',
    }
  const origin = pageURL(path)
  const context = await browser.newContext({
    javaScriptEnabled: renderScripts,
    serviceWorkers: 'block',
    offline: true,
    acceptDownloads: false,
    viewport: { width, height },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    colorScheme: 'light',
    isMobile: device.name === 'mobile',
  })
  let expired = false
  const timeout = setTimeout(() => {
    expired = true
    void context.close().catch(() => {})
  }, 12500)
  try {
    context.setDefaultTimeout(6000)
    if (renderScripts) {
      await context.routeWebSocket('**/*', (socket) => socket.close())
      await context.addInitScript(() => {
        for (const key of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) {
          Object.defineProperty(window, key, { value: undefined, configurable: false })
        }
      })
    }
    let scriptError = false
    let blocked = false,
      count = 0
    await context.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url())
      let key = ''
      try {
        key = decodeURIComponent(url.pathname.slice(1))
      } catch {
        /* malformed URL */
      }
      const file = assets.get(key)
      const kind = req.resourceType()
      const allowed =
        kind === 'document'
          ? req.url() === origin && count === 0 && file === entry
          : kind === 'script'
            ? renderScripts && file?.type.startsWith('text/javascript')
            : kind === 'stylesheet'
              ? file?.type.startsWith('text/css')
              : kind === 'image'
                ? file?.type.startsWith('image/')
                : kind === 'font' && file?.type.startsWith('font/')
      count++
      if (req.method() !== 'GET' || url.origin !== previewOrigin || !file || !allowed || count > 450) {
        blocked = true
        await route.abort('blockedbyclient').catch(() => {})
        return
      }
      await route
        .fulfill({
          contentType: file.type,
          body: file.bytes,
          headers: {
            'content-security-policy': renderScripts
              ? csp.replace("script-src 'none'", "script-src 'self' 'unsafe-inline'") +
                '; sandbox allow-same-origin allow-scripts'
              : csp,
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            'cache-control': 'no-store',
            'x-dns-prefetch-control': 'off',
          },
        })
        .catch(() => {})
    })
    const page = await context.newPage()
    if (renderScripts) {
      page.on('pageerror', () => {
        scriptError = true
      })
      context.on('page', (other) => {
        if (other !== page) void other.close().catch(() => {})
      })
    }
    await page.goto(origin, { waitUntil: 'load' })
    if (renderScripts) {
      const ready = await page
        .waitForFunction(
          ({ selector, text }) => {
            const element = document.querySelector(selector)
            if (!element?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false
            const value = element instanceof HTMLElement ? element.innerText : element.textContent || ''
            return value.replace(/\s+/g, ' ').includes(text.replace(/\s+/g, ' '))
          },
          { selector: spec.selector, text: spec.text },
          { timeout: 2500 },
        )
        .catch(() => null)
      await ready?.dispose()
    }
    const metrics = await page.evaluate(
      async ({ selector, text }) => {
        await document.fonts.ready
        let el: Element | null
        try {
          el = document.querySelector(selector)
        } catch {
          return null
        }
        const box = el?.getBoundingClientRect()
        const visible =
          !!el &&
          !!box &&
          el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
          box.width > 0 &&
          box.height > 0
        const actual = el instanceof HTMLElement ? el.innerText : el?.textContent || ''
        const contains = actual.replace(/\s+/g, ' ').includes(text.replace(/\s+/g, ' '))
        return {
          visible,
          contains,
          pageOverflow: Math.max(
            0,
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
          elementOverflow: el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0,
          missingImages: [...document.images].filter(
            (img) => img.loading !== 'lazy' && (!img.complete || !img.naturalWidth),
          ).length,
        }
      },
      { selector: spec.selector, text: spec.text },
    )
    const bytes = await page.screenshot({ type: 'png', animations: 'disabled' })
    if (bytes.length > 5 * MiB || page.url() !== origin) throw new Error()
    const screenshot = join(output, name + '.png')
    await freshFile(screenshot, bytes)
    const problems: string[] = []
    if (!metrics) problems.push('选择器格式无效')
    else {
      if (!metrics.visible) problems.push('未找到可见的目标元素')
      if (spec.text && !metrics.contains) problems.push('元素未包含指定文案')
      if (spec.noOverflow && metrics.pageOverflow > 0)
        problems.push('页面水平溢出 ' + metrics.pageOverflow + ' px')
      if (spec.noOverflow && metrics.elementOverflow > 0)
        problems.push('目标元素水平溢出 ' + metrics.elementOverflow + ' px')
      if (metrics.missingImages) problems.push('有 ' + metrics.missingImages + ' 张图片未加载')
    }
    if (scriptError) problems.push('页面脚本运行出错')
    if (blocked) problems.push('存在缺失或受限的页面资源')
    return {
      name,
      screenshot,
      status: problems.length ? 'failed' : 'passed',
      message:
        width +
        ' × ' +
        height +
        ' · ' +
        spec.route +
        ' · ' +
        (problems.join('。') ||
          '已显示 ' +
            spec.selector +
            (spec.text ? '，文案符合要求' : '') +
            (spec.noOverflow ? '，无水平溢出' : '')),
      metrics: { ...metrics, width, height, route: spec.route, browser: browser.version() },
    }
  } catch (error) {
    if (expired || (error instanceof Error && error.name === 'TimeoutError'))
      return { name, status: 'error', cause: 'timeout', message: spec.route + ' · 浏览器验证超时。' }
    throw error
  } finally {
    clearTimeout(timeout)
    await context.close().catch(() => {})
  }
}

export async function verifyProject(
  cwd: string,
  outputDir: string,
  config: ProjectConfig,
  isolation: IsolationPolicy = defaultIsolation(),
  progress?: CheckProgress,
  signal?: AbortSignal,
  mobileFirst = false,
): Promise<Result[]> {
  const c = projectSchema.parse(config),
    names = projectRequirements(c)
  if (!names.length) return []
  const results: Result[] = []
  const failure = (message: string, cause: Result['cause'] = 'environment') =>
    names.map(
      (name) => results.find((r) => r.name === name) ?? { name, status: 'error' as const, message, cause },
    )
  let home: string | undefined, browser: Browser | undefined
  const abort = () => {
    void browser?.close().catch(() => {})
  }
  let reason = '无法读取所选目录，检查链接、静态目录和资源大小。'
  try {
    const root = await realDir(cwd),
      output = await outside(outputDir, root)
    if (c.engineering) {
      reason = '无法在固定容器中完成工程验证。'
      return await verifyEngineering(root, c.engineering, isolation, progress, signal, output)
    }
    let assets: Assets
    if (c.build || c.test || isolation.requireContainer) {
      progress?.('container')
      const job = await buildInContainer(root, c, isolation, undefined, signal)
      signal?.throwIfAborted()
      results.push(...job.results)
      for (const item of job.results) progress?.(item.name, item.status)
      if (!c.pages.length) return results
      if (c.build && !results.some((r) => r.name === 'build' && r.status === 'passed'))
        return failure('构建未完成，无法核对页面。')
      if (job.assetError) return failure(job.assetError, job.results.find((r) => r.cause)?.cause)
      assets = job.assets
    } else assets = await projectAssets(root, c.directory, !!c.renderScripts)
    reason = '浏览器启动失败，请检查 Playwright Chromium。'
    home = await mkdtemp(join(tmpdir(), 'pine-verify-'))
    signal?.throwIfAborted()
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      timeout: 12000,
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
      args: [
        '--disable-background-networking',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-sync',
        '--no-first-run',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disable-preconnect',
        '--disable-component-update',
      ],
    })
    signal?.addEventListener('abort', abort, { once: true })
    for (const [index, spec] of c.pages.entries())
      for (const device of mobileFirst ? [...viewports].reverse() : viewports) {
        signal?.throwIfAborted()
        const name = pageCase(index, device.name)
        progress?.(name)
        try {
          results.push(await measure(browser, assets, output, spec, index, device, !!c.renderScripts))
        } catch {
          results.push({
            name,
            status: 'error',
            message: spec.route + ' · 浏览器检查失败，请检查超时、跳转或截图目录。',
          })
        }
        progress?.(name, results[results.length - 1].status)
      }
    return results
  } catch (error) {
    signal?.throwIfAborted()
    if (home && !browser) reason = browserLaunchFailure(error)
    return failure(
      reason,
      error instanceof Error && error.name === 'TimeoutError'
        ? 'timeout'
        : home && !browser
          ? 'unavailable'
          : 'environment',
    )
  } finally {
    signal?.removeEventListener('abort', abort)
    await browser?.close().catch(() => {})
    if (home) await rm(home, { recursive: true, force: true }).catch(() => {})
  }
}
