import { defineConfig, devices } from '@playwright/test'

const PORT = 4173
const FIXTURE_CONFIG = '__tests__/e2e/fixture/vite.config.mts'
const WEB_STORAGE_PROJECT = { testIgnore: '**/chrome-storage.test.ts' }

export default defineConfig({
  testDir: '__tests__/e2e',
  testMatch: '**/*.test.ts',
  forbidOnly: !!process.env.CI,
  // A retry would hide the flakiness that repeated runs are meant to expose.
  retries: 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  projects: [
    // The `chromium` channel is the full browser, which runs headless with extensions; one install serves both
    // projects (https://playwright.dev/docs/chrome-extensions).
    { name: 'chromium', ...WEB_STORAGE_PROJECT, use: { ...devices['Desktop Chrome'], channel: 'chromium' } },
    { name: 'firefox', ...WEB_STORAGE_PROJECT, use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', ...WEB_STORAGE_PROJECT, use: { ...devices['Desktop Safari'] } },
    { name: 'chromium-extension', testMatch: '**/chrome-storage.test.ts' },
  ],
  webServer: {
    // The fixture bundles the built package, so `npm run build` comes first. A reused server could serve a build
    // from before a change, so none is reused (https://playwright.dev/docs/test-webserver).
    command: `npm run build && vite build --config ${FIXTURE_CONFIG} && vite preview --config ${FIXTURE_CONFIG} --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
