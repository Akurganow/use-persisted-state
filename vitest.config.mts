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
          setupFiles: ['__tests__/helpers/webextension-storage-fake.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          environment: 'jsdom',
          include: ['__tests__/integration/**/*.test.{ts,tsx}'],
          setupFiles: ['__tests__/helpers/webextension-storage-fake.ts'],
        },
      },
      {
        // These suites have to run without a DOM, so a Node environment is what they prove against.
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
