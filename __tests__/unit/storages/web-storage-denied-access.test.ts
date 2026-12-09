import type { Storage } from '../../../src/@types/storage'

// A browser that denies storage access makes the getter throw, as in a sandboxed iframe. Importing the bundled
// adapter must still succeed, and the adapter must then stay inert.
describe.each([
  ['localStorage', '../../../src/storages/local-storage'],
  ['sessionStorage', '../../../src/storages/session-storage'],
])('%s adapter where the browser denies storage access', (area, modulePath) => {
  let descriptor: PropertyDescriptor

  beforeEach(() => {
    // Vitest's jsdom environment defines both areas on `globalThis`, so the saved descriptor always exists.
    descriptor = Object.getOwnPropertyDescriptor(globalThis, area) as PropertyDescriptor

    Object.defineProperty(globalThis, area, {
      configurable: true,
      get() {
        throw new DOMException(
          `Failed to read the '${area}' property from 'Window': Access is denied for this document.`,
          'SecurityError',
        )
      },
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, area, descriptor)
  })

  test('imports without throwing and stays inert', async () => {
    vi.resetModules()

    const { default: storage } = await vi.importActual<{ default: Storage }>(modulePath)

    expect(() => storage.set({ key: 'value' })).not.toThrow()
    expect(storage.get('key')).toEqual({})
  })
})
