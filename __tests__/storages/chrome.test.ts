/* eslint-disable @typescript-eslint/ban-ts-comment */
import * as chromeStorage from '../../src/storages/chrome-storage'
import isAsyncStorage from '../../src/utils/is-async-storage'

// The adapter registers its one extension listener when it is imported, and `clearMocks` wipes the mock's
// record of that call before the first case, so the listener is taken here, between the two.
const [extensionListener] = jest.mocked(chrome.storage.onChanged.addListener).mock.calls[0]

describe('chrome-storage', function () {
  // Every hook creation inspects its storage. Answering "is this async?" by
  // calling get would put a round trip to the extension process on that path.
  test('should be recognised as async without being called', function () {
    // @ts-ignore
    chrome.storage.local.get.mockClear()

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

      test(`${type}.onChanged hears the extension's changes to its own area only, as strings or null`, function () {
        const listeners = { local: jest.fn(), sync: jest.fn(), managed: jest.fn() }

        for (const area of types) chromeStorage[area].onChanged.addListener(listeners[area])

        extensionListener({ key: { oldValue: 42, newValue: 'text' } }, type)

        const heard = Object.fromEntries(types.map(area => [area, listeners[area].mock.calls]))

        expect(heard).toEqual({
          local: [],
          sync: [],
          managed: [],
          [type]: [[{ key: { oldValue: null, newValue: 'text' } }]],
        })

        for (const area of types) chromeStorage[area].onChanged.removeListener(listeners[area])
      })

      afterEach(() => {
        chrome.storage[type].clear()
      })
    })
  }
})
