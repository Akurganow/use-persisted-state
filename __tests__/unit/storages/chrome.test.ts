import * as chromeStorage from '../../../src/storages/chrome-storage'
import isAsyncStorage from '../../../src/utils/is-async-storage'

// Runs before the imports above. Chrome before 148 has no `browser` global, so the adapter must import and work without
// it.
vi.hoisted(() => Reflect.deleteProperty(globalThis, 'browser'))

describe('chrome-storage, where no `browser` global exists', function () {
  // Every hook creation inspects its storage. Answering "is this async?" by
  // calling get would put a round trip to the extension process on that path.
  test('should be recognised as async without being called', function () {
    expect(isAsyncStorage(chromeStorage.local)).toBe(true)
    expect(chrome.storage.local.get).not.toHaveBeenCalled()
  })

  for (const area of ['local', 'sync', 'managed'] as const) {
    // A callback would select the callback form, whose failures do not reject.
    test(`${area} calls its own area without a callback`, async function () {
      const storage = chromeStorage[area]

      await storage.get('key')
      await storage.set({ key: 'value' })
      await storage.remove('key')

      for (const method of ['get', 'set', 'remove'] as const) {
        expect(vi.mocked(chrome.storage[area][method]).mock.calls).toEqual([[expect.anything()]])
      }
    })
  }
})
