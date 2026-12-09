import { defineConfig, devices } from '@playwright/test'

const PORT = 4173
const APP_CONFIG = '__tests__/e2e/app/vite.config.mts'
const WEB_STORAGE_PROJECT = { testIgnore: 'extension/**' }
// The `chromium` channel is the full browser, which runs headless with extensions. Without it, the web chromium project
// would need the headless shell, which CI's `--no-shell` install lacks (https://playwright.dev/docs/chrome-extensions).
const FULL_CHROMIUM = { ...devices['Desktop Chrome'], channel: 'chromium' } as const

export default defineConfig({
  testDir: '__tests__/e2e',
  forbidOnly: !!process.env.CI,
  // Retries stay off so a flaky test fails the run on its first failure.
  retries: 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  // CI runs each job's projects with `--project='<browser>*'`, so a project's name starts with the browser it needs.
  projects: [
    { name: 'chromium', ...WEB_STORAGE_PROJECT, use: FULL_CHROMIUM },
    { name: 'firefox', ...WEB_STORAGE_PROJECT, use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', ...WEB_STORAGE_PROJECT, use: { ...devices['Desktop Safari'] } },
    { name: 'chromium-extension', testMatch: 'extension/**/*.test.ts', use: FULL_CHROMIUM },
  ],
  webServer: {
    // The app bundles the built package, so `npm run build` comes first. A reused server could serve a build
    // from before a change, so none is reused (https://playwright.dev/docs/test-webserver).
    command: `npm run build && vite build --config ${APP_CONFIG} && vite preview --config ${APP_CONFIG} --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
