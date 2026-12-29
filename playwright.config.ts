// Playwright clears outputDir on startup. Keep its disposable output separate
// from the host checks and signed reports stored in the root test-results/.
import { defineConfig } from '@playwright/test'
import browser from './tests/browser/playwright.config.js'

export default defineConfig({
  ...browser,
  testDir: './tests/browser',
  outputDir: './tests/browser/test-results',
})
