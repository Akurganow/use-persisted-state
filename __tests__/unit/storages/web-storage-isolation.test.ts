import localStorageAdapter from '../../../src/storages/local-storage'
import sessionStorageAdapter from '../../../src/storages/session-storage'
import createWebStorage from '../../../src/utils/create-web-storage'

// Omitting `area` dispatches the unlabelled event a consumer gets when synthesizing one by hand.
function dispatchStorageEvent(key: string | null, area?: globalThis.Storage): void {
  const init = key === null ? { key } : { key, newValue: 'value', oldValue: null }

  globalThis.dispatchEvent(new StorageEvent('storage', { ...init, storageArea: area }))
}

describe('web storage adapter isolation', () => {
  test('a write through the sessionStorage adapter does not notify localStorage listeners', () => {
    const listener = vi.fn()

    localStorageAdapter.onChanged.addListener(listener)

    try {
      sessionStorageAdapter.set({ isolation_probe: 'value' })

      expect(listener).not.toHaveBeenCalled()

      // Paired with the negative assertion above, which on its own would also
      // hold if the localStorage adapter notified nobody at all.
      localStorageAdapter.set({ isolation_probe: 'value' })

      expect(listener).toHaveBeenCalledTimes(1)
    } finally {
      localStorageAdapter.onChanged.removeListener(listener)
    }
  })

  describe('native storage events', () => {
    test('an event addressed to one area reaches only that adapter', () => {
      const localListener = vi.fn()
      const sessionListener = vi.fn()

      localStorageAdapter.onChanged.addListener(localListener)
      sessionStorageAdapter.onChanged.addListener(sessionListener)

      try {
        dispatchStorageEvent('cross_tab_probe', localStorage)

        expect(localListener).toHaveBeenCalledTimes(1)
        expect(sessionListener).not.toHaveBeenCalled()
      } finally {
        localStorageAdapter.onChanged.removeListener(localListener)
        sessionStorageAdapter.onChanged.removeListener(sessionListener)
      }
    })

    // Another document can clear one area and then remove a key from the other, and
    // the area already reflects both when the clear's event arrives. Acting on the
    // clear in the untouched adapter would report that removal twice.
    // Adapters of their own: the shared ones remember keys from earlier cases that
    // the setup file removed behind their backs, and they would report those too.
    test('a clear of one area reports nothing to the adapter of the other', () => {
      const localAdapter = createWebStorage(localStorage)
      const sessionAdapter = createWebStorage(sessionStorage)
      const localListener = vi.fn()
      const sessionListener = vi.fn()

      localStorage.setItem('cross_tab_probe', 'value')
      sessionStorage.setItem('cross_tab_probe', 'value')
      localAdapter.get('cross_tab_probe')
      sessionAdapter.get('cross_tab_probe')
      localAdapter.onChanged.addListener(localListener)
      sessionAdapter.onChanged.addListener(sessionListener)

      try {
        sessionStorage.clear()
        localStorage.removeItem('cross_tab_probe')
        dispatchStorageEvent(null, sessionStorage)

        expect(localListener).not.toHaveBeenCalled()
        expect(sessionListener).toHaveBeenCalledWith({ cross_tab_probe: { oldValue: null, newValue: null } })
      } finally {
        localAdapter.onChanged.removeListener(localListener)
        sessionAdapter.onChanged.removeListener(sessionListener)
      }
    })

    // Consumers synthesize this event to test cross-tab sync under jsdom, and to
    // notify the writing tab in production. Dropping it would break them silently.
    test('an event that names no area still reaches the adapter', () => {
      const listener = vi.fn()

      localStorageAdapter.onChanged.addListener(listener)

      try {
        dispatchStorageEvent('cross_tab_probe')

        expect(listener).toHaveBeenCalledTimes(1)
      } finally {
        localStorageAdapter.onChanged.removeListener(listener)
      }
    })
  })
})
