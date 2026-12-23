import type { StorageChange } from '../../../src/@types/storage'
import localStorageAdapter from '../../../src/storages/local-storage'
import sessionStorageAdapter from '../../../src/storages/session-storage'
import createWebStorage from '../../../src/utils/create-web-storage'

// Omitting `area` dispatches the unlabelled event a consumer gets when synthesizing one by hand.
function dispatchStorageEvent(key: string | null, area?: globalThis.Storage): void {
  if (key === null) {
    globalThis.dispatchEvent(new StorageEvent('storage', { key, storageArea: area }))

    return
  }

  // An event without an area reaches only the adapters whose area holds its value. Both areas hold this one, so only the
  // event's area decides which adapters it reaches.
  localStorage.setItem(key, 'value')
  sessionStorage.setItem(key, 'value')

  globalThis.dispatchEvent(new StorageEvent('storage', { key, newValue: 'value', oldValue: null, storageArea: area }))
}

describe('web storage adapter isolation', () => {
  test('a write through the sessionStorage adapter does not notify localStorage listeners', () => {
    const listener = vi.fn()

    localStorageAdapter.onChanged.addListener(listener)
    sessionStorageAdapter.set({ isolation_probe: 'value' })

    const callsAfterSessionWrite = listener.mock.calls.length

    localStorageAdapter.set({ isolation_probe: 'value' })
    localStorageAdapter.onChanged.removeListener(listener)

    expect(callsAfterSessionWrite).toBe(0)
    // Paired with the check above, which on its own would also hold if the localStorage adapter notified nobody
    // at all.
    expect(listener).toHaveBeenCalledTimes(1)
  })

  describe('native storage events', () => {
    test('an event addressed to one area reaches only that adapter', () => {
      const localListener = vi.fn()
      const sessionListener = vi.fn()

      localStorageAdapter.onChanged.addListener(localListener)
      sessionStorageAdapter.onChanged.addListener(sessionListener)

      dispatchStorageEvent('cross_tab_probe', localStorage)

      localStorageAdapter.onChanged.removeListener(localListener)
      sessionStorageAdapter.onChanged.removeListener(sessionListener)

      expect(localListener).toHaveBeenCalledTimes(1)
      expect(sessionListener).not.toHaveBeenCalled()
    })

    test('an event that names no area does not reach an adapter whose area holds another value', () => {
      // Fails if that adapter reports what its area holds, because nothing changed there.
      const localListener = vi.fn()
      const sessionListener = vi.fn()

      localStorage.setItem('cross_tab_probe', 'local value')
      sessionStorage.setItem('cross_tab_probe', 'value')
      localStorageAdapter.onChanged.addListener(localListener)
      sessionStorageAdapter.onChanged.addListener(sessionListener)

      globalThis.dispatchEvent(new StorageEvent('storage', { key: 'cross_tab_probe', newValue: 'value' }))

      localStorageAdapter.onChanged.removeListener(localListener)
      sessionStorageAdapter.onChanged.removeListener(sessionListener)

      expect(localListener).not.toHaveBeenCalled()
      expect(sessionListener).toHaveBeenCalledTimes(1)
    })

    // Another document can clear one area and then remove a key from the other, and
    // the area already reflects both when the clear's event arrives. Acting on the
    // clear in the untouched adapter would report that removal twice.
    // Adapters of their own: the shared ones remember keys from earlier cases that
    // `__tests__/helpers/reset-storage.ts` cleared behind their backs, and they would report those too.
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

      sessionStorage.clear()
      localStorage.removeItem('cross_tab_probe')
      dispatchStorageEvent(null, sessionStorage)

      localAdapter.onChanged.removeListener(localListener)
      sessionAdapter.onChanged.removeListener(sessionListener)

      expect(localListener).not.toHaveBeenCalled()
      expect(sessionListener).toHaveBeenCalledWith({ cross_tab_probe: { oldValue: null, newValue: null } })
    })

    test('an event still reaches a listener after another listener of the same adapter leaves', () => {
      const leaving = vi.fn()
      const staying = vi.fn()

      localStorageAdapter.onChanged.addListener(leaving)
      localStorageAdapter.onChanged.addListener(staying)
      localStorageAdapter.onChanged.removeListener(leaving)

      dispatchStorageEvent('cross_tab_probe', localStorage)

      localStorageAdapter.onChanged.removeListener(staying)

      expect(staying).toHaveBeenCalledTimes(1)
    })

    // The adapters share one DOM subscription, so only the last adapter to lose its listeners may release it.
    test('an event still reaches an adapter after the last listener of another adapter leaves', () => {
      const localListener = vi.fn()
      const sessionListener = vi.fn()

      localStorageAdapter.onChanged.addListener(localListener)
      sessionStorageAdapter.onChanged.addListener(sessionListener)
      localStorageAdapter.onChanged.removeListener(localListener)

      dispatchStorageEvent('cross_tab_probe', sessionStorage)

      sessionStorageAdapter.onChanged.removeListener(sessionListener)

      expect(sessionListener).toHaveBeenCalledTimes(1)
    })

    // The router runs as a DOM listener, so a route's error reaches the window's `error` event. Cancelling it keeps
    // jsdom from logging the error as uncaught.
    describe('an adapter whose listener throws', () => {
      const routeErrors: unknown[] = []
      const recordRouteError = (event: ErrorEvent): void => {
        event.preventDefault()
        routeErrors.push(event.error)
      }

      beforeEach(() => {
        routeErrors.length = 0
        globalThis.addEventListener('error', recordRouteError)
      })

      afterEach(() => {
        globalThis.removeEventListener('error', recordRouteError)
      })

      test('does not keep a keyed event from the adapters after it', () => {
        const listenerError = new Error('listener failed')
        const throwingListener = vi.fn(() => {
          throw listenerError
        })
        const sessionListener = vi.fn()

        localStorageAdapter.onChanged.addListener(throwingListener)
        sessionStorageAdapter.onChanged.addListener(sessionListener)

        dispatchStorageEvent('cross_tab_probe')

        localStorageAdapter.onChanged.removeListener(throwingListener)
        sessionStorageAdapter.onChanged.removeListener(sessionListener)

        expect(sessionListener).toHaveBeenCalledTimes(1)
        expect(routeErrors).toEqual([listenerError])
      })

      // Adapters of their own: the shared ones remember keys that the storage reset cleared behind their backs.
      test('does not keep a clear from the adapters after it', () => {
        const listenerError = new Error('listener failed')
        const first = createWebStorage(localStorage)
        const second = createWebStorage(localStorage)
        const throwingListener = vi.fn(() => {
          throw listenerError
        })
        const secondListener = vi.fn()

        first.set({ clear_probe: 'value' })
        second.get('clear_probe')
        first.onChanged.addListener(throwingListener)
        second.onChanged.addListener(secondListener)

        localStorage.clear()
        dispatchStorageEvent(null, localStorage)

        first.onChanged.removeListener(throwingListener)
        second.onChanged.removeListener(secondListener)

        expect(secondListener).toHaveBeenCalledWith({ clear_probe: { oldValue: null, newValue: null } })
        expect(routeErrors).toEqual([listenerError])
      })

      test('still gets what the area holds after a late removal, read after the removal is delivered', () => {
        const listenerError = new Error('listener failed')
        const adapter = createWebStorage(localStorage)
        const listener = vi.fn((changes: { [key: string]: StorageChange }) => {
          if (changes.late_probe.newValue) return

          localStorage.setItem('late_probe', 'latest')

          throw listenerError
        })

        localStorage.setItem('late_probe', 'rewritten')
        adapter.onChanged.addListener(listener)

        globalThis.dispatchEvent(new StorageEvent('storage', { key: 'late_probe', storageArea: localStorage }))

        adapter.onChanged.removeListener(listener)

        expect(listener).toHaveBeenCalledTimes(2)
        expect(listener).toHaveBeenLastCalledWith({ late_probe: { oldValue: null, newValue: 'latest' } })
        expect(routeErrors).toEqual([listenerError])
      })
    })

    test('a write that a listener makes on the removal of an absent key is reported once', () => {
      const adapter = createWebStorage(localStorage)
      const listener = vi.fn((changes: { [key: string]: StorageChange }) => {
        if (!changes.default_probe.newValue) adapter.set({ default_probe: 'default' })
      })

      adapter.onChanged.addListener(listener)
      globalThis.dispatchEvent(new StorageEvent('storage', { key: 'default_probe', storageArea: localStorage }))
      adapter.onChanged.removeListener(listener)

      expect(listener).toHaveBeenCalledTimes(2)
    })

    test('a removal that names no area is not reported for an area that still holds the key', () => {
      const listener = vi.fn()

      sessionStorage.setItem('cross_tab_probe', 'value')
      sessionStorageAdapter.onChanged.addListener(listener)
      globalThis.dispatchEvent(new StorageEvent('storage', { key: 'cross_tab_probe' }))
      sessionStorageAdapter.onChanged.removeListener(listener)

      expect(listener).not.toHaveBeenCalled()
    })

    // Consumers synthesize this event to test cross-tab sync under jsdom, and to
    // notify the writing tab in production. Dropping it would break them silently.
    test('an event that names no area still reaches the adapter', () => {
      const listener = vi.fn()

      localStorageAdapter.onChanged.addListener(listener)

      dispatchStorageEvent('cross_tab_probe')

      localStorageAdapter.onChanged.removeListener(listener)

      expect(listener).toHaveBeenCalledTimes(1)
    })
  })
})
