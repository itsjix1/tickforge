import { defineConfig } from '@playwright/test';

/**
 * Uses the installed Microsoft Edge, so that no browser has to be downloaded. On other
 * systems, and if `BROWSER_CHANNEL` is empty, it is the Chromium of Playwright.
 */
const channel = process.env.BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : '');

export default defineConfig({
  testDir: 'e2e',
  outputDir: '../../.tmp/playwright',
  reporter: 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 2,
  forbidOnly: true,
  use: {
    ...(channel !== '' && { channel }),
    locale: 'en-GB',
    viewport: { width: 1440, height: 900 },
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'tests', testMatch: '*.test.ts' },
    { name: 'screenshots', testMatch: 'screenshots.ts' },
    { name: 'presentation', testMatch: 'presentation.ts' },
  ],
});
