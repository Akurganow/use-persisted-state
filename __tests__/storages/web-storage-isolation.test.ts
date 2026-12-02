import localStorageAdapter from '../../src/storages/local-storage'
import sessionStorageAdapter from '../../src/storages/session-storage'

// jsdom's StorageEvent constructor rejects the storage of jest-localstorage-mock
// ('member storageArea is not of type Storage'), so the area is attached to the
// finished event instead. Omitting it produces the unlabelled event a consumer
// gets when synthesizing one by hand.
function dispatchStorageEvent(key: string | null, area?: globalThis.Storage): void {
  const event = new StorageEvent('storage', key === null ? { key } : { key, newValue: 'value', oldValue: null })

  if (area) Object.defineProperty(event, 'storageArea', { value: area })

  globalThis.dispatchEvent(event)
}

describe('web storage adapter isolation', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  test('a write through the sessionStorage adapter does not notify localStorage listeners', () => {
    const listener = jest.fn()

    localStorageAdapter.onChanged.addListener(listener)
    sessionStorageAdapter.set({ isolation_probe: 'value' })

    expect(listener).not.toHaveBeenCalled()

    // Paired with the negative assertion above, which on its own would also
    // hold if the localStorage adapter notified nobody at all.
    localStorageAdapter.set({ isolation_probe: 'value' })

    expect(listener).toHaveBeenCalledTimes(1)

    localStorageAdapter.onChanged.removeListener(listener)
  })

  describe('native storage events', () => {
    test('an event addressed to one area reaches only that adapter', () => {
      const localListener = jest.fn()
      const sessionListener = jest.fn()

      localStorageAdapter.onChanged.addListener(localListener)
      sessionStorageAdapter.onChanged.addListener(sessionListener)

      dispatchStorageEvent('cross_tab_probe', localStorage)

      localStorageAdapter.onChanged.removeListener(localListener)
      sessionStorageAdapter.onChanged.removeListener(sessionListener)

      expect(localListener).toHaveBeenCalledTimes(1)
      expect(sessionListener).not.toHaveBeenCalled()
    })

    // Another document can clear one area and then remove a key from the other, and
    // the area already reflects both when the clear's event arrives. Acting on the
    // clear in the untouched adapter would report that removal twice.
    test('a clear of one area reports nothing to the adapter of the other', () => {
      const localListener = jest.fn()
      const sessionListener = jest.fn()

      localStorage.setItem('cross_tab_probe', 'value')
      sessionStorage.setItem('cross_tab_probe', 'value')
      localStorageAdapter.get('cross_tab_probe')
      sessionStorageAdapter.get('cross_tab_probe')
      localStorageAdapter.onChanged.addListener(localListener)
      sessionStorageAdapter.onChanged.addListener(sessionListener)

      sessionStorage.clear()
      localStorage.removeItem('cross_tab_probe')
      dispatchStorageEvent(null, sessionStorage)

      localStorageAdapter.onChanged.removeListener(localListener)
      sessionStorageAdapter.onChanged.removeListener(sessionListener)

      expect(localListener).not.toHaveBeenCalled()
      // Contained rather than exact: the adapters are module singletons, and an earlier
      // case's key, cleared directly by beforeEach without an event, is reported too.
      expect(sessionListener).toHaveBeenCalledWith(
        expect.objectContaining({ cross_tab_probe: { oldValue: null, newValue: null } }),
      )
    })

    // Consumers synthesize this event to test cross-tab sync under jsdom, and to
    // notify the writing tab in production. Dropping it would break them silently.
    test('an event that names no area still reaches the adapter', () => {
      const listener = jest.fn()

      localStorageAdapter.onChanged.addListener(listener)

      dispatchStorageEvent('cross_tab_probe')

      localStorageAdapter.onChanged.removeListener(listener)

      expect(listener).toHaveBeenCalledTimes(1)
    })
  })
})
