/**
 * SSR check for the web storage adapters. A jsdom test cannot prove anything here: under jsdom `window` exists, so
 * the adapter would find a storage by construction. This has to run without a DOM (see .agents/rules/testing.md).
 *
 * Node 26 defines a `sessionStorage` global of its own, and a `localStorage` that holds a store when started with
 * `--localstorage-file`. Each case defines both as fakes, to prove an adapter without a `window` stays inert instead
 * of reading these globals: one store would serve every request. A `window = {}` shim must leave it inert as well.
 */
import type { Storage } from '../../src/@types/storage'

const AREAS = ['localStorage', 'sessionStorage'] as const

function createFakeWebStorage(): globalThis.Storage {
  const items = new Map<string, string>()

  return {
    get length() {
      return items.size
    },
    clear: vi.fn(() => items.clear()),
    getItem: vi.fn((key: string) => items.get(key) ?? null),
    key: vi.fn((index: number) => [...items.keys()][index] ?? null),
    removeItem: vi.fn((key: string) => {
      items.delete(key)
    }),
    setItem: vi.fn((key: string, value: string) => {
      items.set(key, value)
    }),
  }
}

describe.each([
  ['local-storage', '../../src/storages/local-storage'],
  ['session-storage', '../../src/storages/session-storage'],
])('%s adapter under Node (SSR)', (_adapter, modulePath) => {
  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>()
  const fakes = new Map<string, globalThis.Storage>()

  beforeEach(() => {
    for (const area of AREAS) {
      savedDescriptors.set(area, Object.getOwnPropertyDescriptor(globalThis, area))

      const fake = createFakeWebStorage()
      fakes.set(area, fake)
      Object.defineProperty(globalThis, area, { configurable: true, value: fake })
    }
  })

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window

    for (const area of AREAS) {
      const descriptor = savedDescriptors.get(area)

      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[area]
      else Object.defineProperty(globalThis, area, descriptor)
    }
  })

  test('stays inert without a window, even where the storage globals exist', async () => {
    vi.resetModules()

    const { default: storage } = await vi.importActual<{ default: Storage }>(modulePath)

    expect(typeof globalThis.window).toBe('undefined')

    storage.set({ key: 'value' })

    expect(storage.get('key')).toEqual({})
    for (const area of AREAS) expect(fakes.get(area)?.setItem).not.toHaveBeenCalled()
  })

  test('stays inert with a window shim that holds no storage', async () => {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
    vi.resetModules()

    const { default: storage } = await vi.importActual<{ default: Storage }>(modulePath)

    // Repeats the steps of 'stays inert without a window, even where the storage globals exist' above.
    // jscpd:ignore-start
    storage.set({ key: 'value' })

    expect(storage.get('key')).toEqual({})
    for (const area of AREAS) expect(fakes.get(area)?.setItem).not.toHaveBeenCalled()
    // jscpd:ignore-end
  })
})
