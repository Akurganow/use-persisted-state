/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  setupFilesAfterEnv: [
    'jest-localstorage-mock',
    'jest-webextension-mock',
    // Registered once here rather than imported per file, so a new component
    // test cannot silently lose its matchers by forgetting the import.
    '@testing-library/jest-dom',
  ],
  // Isolate storage mock call history without resetting their implementations.
  clearMocks: true,
  // Restores every jest.spyOn before each case, so a silenced console needs no try/finally. Since Jest 30
  // it leaves jest.fn mocks alone, which keeps the storage mocks' implementations in place.
  restoreMocks: true,
  // Avoid duplicate discovery in agent worktrees and build output.
  roots: ['<rootDir>/__tests__'],
  // Only *.test files are suites; __tests__/helpers holds shared fixtures.
  testMatch: ['**/*.test.[jt]s?(x)'],
}
