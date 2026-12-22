import * as chromeStorage from '../../../src/storages/chrome-storage'
import isAsyncStorage from '../../../src/utils/is-async-storage'

// Runs before the imports above. Chrome before 148 has no `browser` global, so the adapter must import and work without
// it.
vi.hoisted(() => Reflect.deleteProperty(globalThis, 'browser'))

// The adapter registers its one extension listener when it is imported. `clearMocks` erases the record of
// that call before each case, so the listener is read once, before the first case.
const [extensionListener] = vi.mocked(chrome.storage.onChanged.addListener).mock.calls[0]

describe('chrome-storage, where no `browser` global exists', function () {
  // Every hook creation inspects its storage. Answering "is this async?" by
  // calling get would put a round trip to the extension process on that path.
  test('should be recognised as async without being called', function () {
    expect(isAsyncStorage(chromeStorage.local)).toBe(true)
    expect(chrome.storage.local.get).not.toHaveBeenCalled()
  })

  const types: ('local' | 'sync' | 'managed')[] = ['local', 'sync', 'managed']
  for (const type of types) {
    describe(type, function () {
      const storage = chromeStorage[type]
      const storageMethods: ('get' | 'set' | 'remove')[] = ['get', 'set', 'remove']
      const storageMethodsTestParams = {
        get: 'key',
        set: { key: 'value' },
        remove: 'key',
      }

      for (const method of storageMethods) {
        const storageMethod = storage[method]

        // Passing a callback is what opts out of chrome's promise form, and the
        // two cannot be combined, so the argument list is the contract: a
        // second argument here would mean failures stop being rejections.
        test(`${type}.${method}`, function () {
          // @ts-ignore
          storageMethod(storageMethodsTestParams[method])

          expect(chrome.storage[type][method]).toHaveBeenCalledTimes(1)
          expect(chrome.storage[type][method]).toHaveBeenCalledWith(storageMethodsTestParams[method])
        })
      }

      // Extension storage holds arbitrary JSON, but this library reads and writes strings only.
      test(`${type}.get returns only the items that are strings`, async function () {
        await chrome.storage[type].set({ a: 'text', b: 42 })

        await expect(storage.get(['a', 'b'])).resolves.toEqual({ a: 'text' })
      })

      test(`${type}.onChanged routes an extension change to its own area's listeners only, with non-string values as null`, function () {
        const listeners = { local: vi.fn(), sync: vi.fn(), managed: vi.fn() }

        for (const area of types) chromeStorage[area].onChanged.addListener(listeners[area])

        try {
          extensionListener({ key: { oldValue: 42, newValue: 'text' } }, type)

          expect(listeners[type].mock.calls).toEqual([[{ key: { oldValue: null, newValue: 'text' } }]])
          for (const other of types.filter(area => area !== type)) expect(listeners[other]).not.toHaveBeenCalled()
        } finally {
          for (const area of types) chromeStorage[area].onChanged.removeListener(listeners[area])
        }
      })
    })
  }
})
