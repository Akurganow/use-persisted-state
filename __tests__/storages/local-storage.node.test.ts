// @vitest-environment node
/**
 * SSR check. A jsdom test cannot prove anything here: under jsdom the browser
 * globals exist, so the import would be green by construction. This has to run
 * without a DOM (see .agents/rules/testing.md).
 */
describe.each([
  ['local-storage', '../../src/storages/local-storage'],
  ['session-storage', '../../src/storages/session-storage'],
])('%s adapter under Node (SSR)', (_adapter, modulePath) => {
  test('can be imported without a DOM', async () => {
    // Node 26 defines a `sessionStorage` global of its own, and `localStorage` when started with
    // `--localstorage-file`; the test removes both to check a runtime that has none.
    delete (globalThis as { localStorage?: unknown }).localStorage
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage

    await expect(vi.importActual(modulePath)).resolves.toBeDefined()
  })
})
