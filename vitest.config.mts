import { defineConfig } from 'vitest/config'

// The demo's vite.config.mjs sets its root to demo/, so the suite has a config of its own instead of merging that one.
export default defineConfig({
  test: {
    // Globals keep runner imports out of every test file, and Testing Library cleans up after each test only when
    // `afterEach` is global.
    globals: true,
    // Each test starts with no recorded calls and no leftover spy, while a `vi.fn` fake keeps its implementation.
    clearMocks: true,
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'jsdom',
          include: ['__tests__/unit/**/*.test.{ts,tsx}'],
          setupFiles: ['__tests__/helpers/webextension-storage-fake.ts', '__tests__/helpers/reset-storage.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          environment: 'jsdom',
          include: ['__tests__/integration/**/*.test.{ts,tsx}'],
          setupFiles: ['__tests__/helpers/webextension-storage-fake.ts', '__tests__/helpers/reset-storage.ts'],
        },
      },
      {
        // These suites need a runtime without `window` or extension globals, so they run in Node with no setup file.
        extends: true,
        test: {
          name: 'functional',
          environment: 'node',
          include: ['__tests__/functional/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
})
