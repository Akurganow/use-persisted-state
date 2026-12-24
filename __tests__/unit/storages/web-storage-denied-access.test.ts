import type { Storage } from '../../../src/@types/storage'

const deniedAccess: PropertyDescriptor = {
  get() {
    throw new DOMException("Failed to read the property from 'Window': Access is denied.", 'SecurityError')
  },
}

// A browser that denies storage access makes the getter throw, as in a sandboxed iframe. An area can also be `null`, as
// in https://stackoverflow.com/questions/8701015. Importing the bundled adapter must still succeed, and the adapter
// then keeps values in memory.
describe.each([
  ['localStorage', '../../../src/storages/local-storage'],
  ['sessionStorage', '../../../src/storages/session-storage'],
])('%s adapter where the page cannot use the area', (area, modulePath) => {
  let descriptor: PropertyDescriptor

  beforeEach(() => {
    // Vitest's jsdom environment defines both areas on `globalThis`, so the saved descriptor always exists.
    descriptor = Object.getOwnPropertyDescriptor(globalThis, area) as PropertyDescriptor
  })

  afterEach(() => {
    Object.defineProperty(globalThis, area, descriptor)
  })

  test.each([
    { reason: 'its getter throws', broken: deniedAccess },
    { reason: 'it is null', broken: { value: null } },
  ])('imports without throwing and keeps values in memory when $reason', async ({ broken }) => {
    Object.defineProperty(globalThis, area, { configurable: true, ...broken })
    vi.resetModules()

    const { default: storage } = await vi.importActual<{ default: Storage }>(modulePath)

    storage.set({ key: 'value' })
    expect(storage.get('key')).toEqual({ key: 'value' })
    storage.remove('key')
    expect(storage.get('key')).toEqual({})
  })
})
