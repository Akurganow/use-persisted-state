import { defineConfig } from 'vitest/config'

// The demo's vite.config.mjs sets its root to demo/, so the suite has a config of its own instead of merging that one.
export default defineConfig({
  test: {
    environment: 'jsdom',
    // Globals keep runner imports out of every test file, and Testing Library cleans up after each test only when
    // `afterEach` is global.
    globals: true,
    include: ['__tests__/**/*.test.{ts,tsx}'],
    setupFiles: ['__tests__/helpers/webextension-storage-fake.ts'],
    // Each test starts with no recorded calls and no leftover spy, while a `vi.fn` fake keeps its implementation.
    clearMocks: true,
    restoreMocks: true,
  },
})
