import type * as BrowserStorage from '../../../src/storages/browser-storage'

type Area = 'local' | 'sync' | 'managed'
type Items = { [key: string]: unknown }

const areas: Area[] = ['local', 'sync', 'managed']

// The extension-storage fake's functions ignore `this`, so they cannot tell a torn-off method from a bound
// one. Chrome's `StorageArea`s can: each area is its own gin::Wrappable type, and gin rejects a call
// whose receiver is not an instance of that exact type with `TypeError: Illegal invocation`, before the
// call reaches the browser, as a WebIDL operation does. A private field is the same brand check: every
// class this factory returns has its own `#items`, so only that class's instance passes.
function createStorageAreaType(isReadOnly: boolean) {
  return class FakeStorageArea {
    readonly #items: Map<string, unknown>

    constructor(items: Items) {
      this.#items = new Map(Object.entries(items))
    }

    reset(items: Items): void {
      const own = FakeStorageArea.#itemsOf(this)
      own.clear()
      for (const [key, value] of Object.entries(items)) own.set(key, value)
    }

    static #itemsOf(receiver: unknown): Map<string, unknown> {
      if (typeof receiver !== 'object' || receiver === null || !(#items in receiver)) {
        throw new TypeError('Illegal invocation')
      }

      return (receiver as FakeStorageArea).#items
    }

    get(this: unknown, keys: string | string[]): Promise<Items> {
      const items = FakeStorageArea.#itemsOf(this)
      const requested = typeof keys === 'string' ? [keys] : keys

      return Promise.resolve(
        Object.fromEntries(requested.filter(key => items.has(key)).map(key => [key, items.get(key)])),
      )
    }

    set(this: unknown, values: Items): Promise<void> {
      const items = FakeStorageArea.#itemsOf(this)
      if (isReadOnly) return Promise.reject(new Error('This is a read-only store.'))

      for (const [key, value] of Object.entries(values)) items.set(key, value)

      return Promise.resolve()
    }

    remove(this: unknown, keys: string | string[]): Promise<void> {
      const items = FakeStorageArea.#itemsOf(this)
      if (isReadOnly) return Promise.reject(new Error('This is a read-only store.'))

      for (const key of typeof keys === 'string' ? [keys] : keys) items.delete(key)

      return Promise.resolve()
    }

    contents(): Items {
      return Object.fromEntries(FakeStorageArea.#itemsOf(this))
    }
  }
}

type FakeStorageArea = InstanceType<ReturnType<typeof createStorageAreaType>>

describe('browser-storage', function () {
  const originals = new Map<Area, unknown>()
  const fakes: Record<Area, FakeStorageArea> = {
    local: new (createStorageAreaType(false))({}),
    sync: new (createStorageAreaType(false))({}),
    managed: new (createStorageAreaType(true))({}),
  }
  let browserStorage: typeof BrowserStorage
  let extensionListener: Parameters<typeof browser.storage.onChanged.addListener>[0]

  // The adapter reads `browser.storage.<area>` once, at import, so the fakes go in first. Importing once
  // keeps the module's single `onChanged` subscription from piling up across cases.
  beforeAll(async function () {
    for (const area of areas) {
      originals.set(area, browser.storage[area])
      Object.defineProperty(browser.storage, area, { value: fakes[area], configurable: true, writable: true })
    }

    browserStorage = await vi.importActual<typeof BrowserStorage>('../../../src/storages/browser-storage')

    // The import registered the adapter's one extension listener. `clearMocks` erases the record of that call
    // before each case, so the listener is read here, before the first case.
    extensionListener = vi.mocked(browser.storage.onChanged.addListener).mock.calls[0][0]
  })

  beforeEach(function () {
    for (const area of areas) fakes[area].reset({ stored: `${area} value` })
  })

  afterAll(function () {
    for (const area of areas) {
      Object.defineProperty(browser.storage, area, { value: originals.get(area), configurable: true, writable: true })
    }
  })

  describe('the fake storage area', function () {
    test('rejects a method called without its own area as the receiver', function () {
      const { set } = fakes.local

      expect(() => set({ key: 'value' })).toThrow(new TypeError('Illegal invocation'))
      expect(() => fakes.local.set.call(fakes.sync, { key: 'value' })).toThrow(new TypeError('Illegal invocation'))
    })
  })

  for (const area of ['local', 'sync'] as const) {
    describe(area, function () {
      test('get reads its own area', async function () {
        await expect(browserStorage[area].get('stored')).resolves.toEqual({ stored: `${area} value` })
      })

      test('set writes to its own area', async function () {
        await browserStorage[area].set({ key: 'value' })

        expect(fakes[area].contents()).toEqual({ stored: `${area} value`, key: 'value' })
      })

      test('remove deletes from its own area', async function () {
        await browserStorage[area].remove('stored')

        expect(fakes[area].contents()).toEqual({})
      })

      test('leaves the other areas untouched', async function () {
        await browserStorage[area].set({ key: 'value' })
        await browserStorage[area].remove('stored')

        for (const other of areas.filter(candidate => candidate !== area)) {
          expect(fakes[other].contents()).toEqual({ stored: `${other} value` })
        }
      })
    })
  }

  // The managed area is read-only, so the browser's refusal is the result a caller must receive.
  describe('managed', function () {
    test('get reads its own area', async function () {
      await expect(browserStorage.managed.get('stored')).resolves.toEqual({ stored: 'managed value' })
    })

    test('set reports the read-only refusal as a rejection', async function () {
      await expect(browserStorage.managed.set({ key: 'value' })).rejects.toThrow('This is a read-only store.')
    })

    test('remove reports the read-only refusal as a rejection', async function () {
      await expect(browserStorage.managed.remove('stored')).rejects.toThrow('This is a read-only store.')
    })
  })

  // Extension storage holds arbitrary JSON, but this library reads and writes strings only.
  for (const area of areas) {
    describe(`${area} with items that are not strings`, function () {
      test('get returns only the items that are strings', async function () {
        fakes[area].reset({ a: 'text', b: 42 })

        await expect(browserStorage[area].get(['a', 'b'])).resolves.toEqual({ a: 'text' })
      })

      test("onChanged routes an extension change to its own area's listeners only, with non-string values as null", function () {
        const listeners = { local: vi.fn(), sync: vi.fn(), managed: vi.fn() }

        for (const other of areas) browserStorage[other].onChanged.addListener(listeners[other])

        try {
          extensionListener(
            { becameText: { oldValue: 42, newValue: 'text' }, becameNumber: { oldValue: 'text', newValue: 42 } },
            area,
          )

          expect(listeners[area].mock.calls).toEqual([
            [{ becameText: { oldValue: null, newValue: 'text' }, becameNumber: { oldValue: 'text', newValue: null } }],
          ])
          for (const other of areas.filter(candidate => candidate !== area))
            expect(listeners[other]).not.toHaveBeenCalled()
        } finally {
          for (const other of areas) browserStorage[other].onChanged.removeListener(listeners[other])
        }
      })
    })
  }
})
