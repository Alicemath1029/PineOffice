import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',
  projects: [
    { name: 'desktop', grepInvert: /@no-webgl/ },
    {
      name: 'mobile',
      grep: /@no-webgl/,
      use: {
        viewport: { width: 360, height: 800 },
        isMobile: true,
        hasTouch: true,
        contextOptions: { reducedMotion: 'reduce' },
        launchOptions: { args: ['--disable-webgl'] },
      },
    },
  ],
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  forbidOnly: true,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    actionTimeout: 12_000,
    navigationTimeout: 20_000,
    screenshot: 'only-on-failure',
    trace: 'off', // The initial local entry URL contains a single-use credential.
    launchOptions: {
      args: process.platform === 'darwin' ? ['--enable-gpu', '--use-angle=metal'] : [],
    },
  },
})
