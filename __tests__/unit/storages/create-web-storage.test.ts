import createWebStorage from '../../../src/utils/create-web-storage'
import { catchThrown } from '../../helpers/outcomes'

function createMemoryArea(entries: { [key: string]: string }): globalThis.Storage {
  const store = new Map(Object.entries(entries))

  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key) {
      return store.has(key) ? (store.get(key) as string) : null
    },
    key(index) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key) {
      store.delete(key)
    },
    setItem(key, value) {
      store.set(key, value)
    },
  }
}

// An area holding `entries` whose `method` refuses to write or remove `failingKey`, throwing `error`.
function createAreaFailing(
  method: 'setItem' | 'removeItem',
  failingKey: string,
  error: Error,
  entries: { [key: string]: string } = {},
): globalThis.Storage {
  const area = createMemoryArea(entries)
  const original = area[method] as (key: string, value?: string) => void

  const failing = (key: string, value?: string): void => {
    if (key === failingKey) throw error

    original(key, value)
  }

  return Object.assign(area, { [method]: failing })
}

describe('create-web-storage', function () {
  const storage = createWebStorage(localStorage)

  test('should add and remove listener', function () {
    const listener = vi.fn()

    storage.onChanged.addListener(listener)

    expect(storage.onChanged.hasListener(listener)).toBe(true)

    storage.onChanged.removeListener(listener)

    expect(storage.onChanged.hasListener(listener)).toBe(false)
  })

  // The hooks remove their listener on cleanup without asking `hasListener` first.
  test('ignores the removal of a listener that is not registered', function () {
    expect(() => storage.onChanged.removeListener(vi.fn())).not.toThrow()
  })

  test('should work correctly', function () {
    storage.set({ key1: 'foo' })

    expect(storage.get('key1')).toEqual({ key1: 'foo' })

    storage.set({ key2: 'bar', key3: 'baz' })

    expect(storage.get(['key2', 'key3'])).toEqual({
      key2: 'bar',
      key3: 'baz',
    })

    storage.remove('key1')

    expect(storage.get('key1')).toEqual({})

    storage.remove(['key2', 'key3'])

    expect(storage.get(['key2', 'key3'])).toEqual({})
  })

  // Driven through an in-memory area rather than the global, so the case does
  // not depend on the environment's own `localStorage`.
  test('should read back a stored empty string', function () {
    const emptyStringStorage = createWebStorage(createMemoryArea({ emptyKey: '' }))

    // A real area answers `null` only for an absent key, so `''` is a value the
    // caller stored. Reading it as absence drops it from the result and reports
    // a removal that never happened.
    expect(emptyStringStorage.get('emptyKey')).toEqual({ emptyKey: '' })
  })

  // A reported removal resets every hook on the entry to its initial value, and a
  // functional initial value is called to do it. Reporting one for a key that held
  // nothing mints a fresh value from an operation that removed nothing.
  test('should report a removal only for a key that held something', function () {
    const removalStorage = createWebStorage(createMemoryArea({ present: 'value', emptyKey: '' }))
    const listener = vi.fn()

    removalStorage.onChanged.addListener(listener)

    try {
      removalStorage.remove('absent')

      expect(listener).not.toHaveBeenCalled()

      removalStorage.remove('present')

      expect(listener).toHaveBeenCalledWith({ present: { oldValue: 'value', newValue: null } })

      // A stored empty string was removed, so it is reported: absence is `null`
      // alone, and a truthiness check here would drop this event.
      removalStorage.remove('emptyKey')

      expect(listener).toHaveBeenLastCalledWith({ emptyKey: { oldValue: '', newValue: null } })
    } finally {
      removalStorage.onChanged.removeListener(listener)
    }
  })

  // A storage key is whatever the caller passes. Building the result and the
  // change map by assignment would send `__proto__` to the accessor on
  // `Object.prototype`: the write reaches the area but neither the read nor the
  // listener ever sees it.
  test('should carry a __proto__ storage key through write, read and notify', function () {
    const protoStorage = createWebStorage(createMemoryArea({}))
    const listener = vi.fn()

    // Every `__proto__` below is a computed key on purpose: written as a literal
    // it would set the prototype instead, and the case would assert nothing.
    protoStorage.onChanged.addListener(listener)

    try {
      protoStorage.set({ ['__proto__']: 'written' })

      expect(listener).toHaveBeenCalledWith({ ['__proto__']: { oldValue: null, newValue: 'written' } })
      expect(protoStorage.get('__proto__')).toEqual({ ['__proto__']: 'written' })

      protoStorage.remove('__proto__')

      expect(listener).toHaveBeenLastCalledWith({ ['__proto__']: { oldValue: 'written', newValue: null } })
      expect(protoStorage.get('__proto__')).toEqual({})
    } finally {
      protoStorage.onChanged.removeListener(listener)
    }
  })

  test('should report nothing for a write of no items', function () {
    const emptyWriteStorage = createWebStorage(createMemoryArea({}))
    const listener = vi.fn()

    emptyWriteStorage.onChanged.addListener(listener)

    try {
      emptyWriteStorage.set({})

      expect(listener).not.toHaveBeenCalled()
    } finally {
      emptyWriteStorage.onChanged.removeListener(listener)
    }
  })

  // A write or removal that throws partway leaves the keys before it changed, so their listeners must hear of them.
  describe('a write or removal that throws partway', function () {
    test('should notify the changes that landed, then rethrow the write error', function () {
      const writeError = new Error('quota exceeded')
      const partialStorage = createWebStorage(createAreaFailing('setItem', 'b', writeError))
      const listener = vi.fn()

      partialStorage.onChanged.addListener(listener)

      try {
        expect(catchThrown(() => partialStorage.set({ a: '1', b: '2' }))).toBe(writeError)

        expect(listener).toHaveBeenCalledTimes(1)
        expect(listener).toHaveBeenCalledWith({ a: { oldValue: null, newValue: '1' } })
      } finally {
        partialStorage.onChanged.removeListener(listener)
      }
    })

    test('should notify the removals that landed, then rethrow the removal error', function () {
      const removalError = new Error('removal refused')
      const partialStorage = createWebStorage(createAreaFailing('removeItem', 'b', removalError, { a: '1', b: '2' }))
      const listener = vi.fn()

      partialStorage.onChanged.addListener(listener)

      try {
        expect(catchThrown(() => partialStorage.remove(['a', 'b']))).toBe(removalError)

        expect(listener).toHaveBeenCalledTimes(1)
        expect(listener).toHaveBeenCalledWith({ a: { oldValue: '1', newValue: null } })
      } finally {
        partialStorage.onChanged.removeListener(listener)
      }
    })

    // The notification failed too, so the caller gets both errors, the write's first.
    test('should throw the write error and the notification error together', function () {
      const writeError = new Error('quota exceeded')
      const listenerError = new Error('listener failed')
      const partialStorage = createWebStorage(createAreaFailing('setItem', 'b', writeError))
      const listener = vi.fn(() => {
        throw listenerError
      })

      partialStorage.onChanged.addListener(listener)

      try {
        const thrown = catchThrown(() => partialStorage.set({ a: '1', b: '2' }))

        expect(thrown).toBeInstanceOf(AggregateError)
        expect((thrown as AggregateError).errors).toEqual([writeError, listenerError])
      } finally {
        partialStorage.onChanged.removeListener(listener)
      }
    })
  })

  // Per the HTML Standard, `clear()` broadcasts a storage event whose key, oldValue
  // and newValue are all null: the browser names nothing that was removed. The
  // area is attached afterwards, because jsdom's constructor rejects a storage
  // it did not create.
  describe('a storage event from another document', function () {
    function dispatchStorageEvent(area: globalThis.Storage, init: StorageEventInit): void {
      const event = new StorageEvent('storage', init)

      Object.defineProperty(event, 'storageArea', { value: area })

      globalThis.dispatchEvent(event)
    }

    /** Returns an area that holds `key` and an adapter that has read it, so the adapter knows that key. */
    function createAdapterKnowing(key: string): {
      area: globalThis.Storage
      adapter: ReturnType<typeof createWebStorage>
    } {
      const area = createMemoryArea({ [key]: 'value' })
      const adapter = createWebStorage(area)

      adapter.get(key)

      return { area, adapter }
    }

    test('should report every key it knew held a value as removed by a clear', function () {
      const area = createMemoryArea({ first: 'one', second: 'two', untouched: 'three' })
      const clearedStorage = createWebStorage(area)
      const listener = vi.fn()

      clearedStorage.get(['first', 'second'])
      clearedStorage.onChanged.addListener(listener)

      try {
        area.clear()
        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })

        // `untouched` was never read through the adapter, so no listener of it can be showing it.
        expect(listener).toHaveBeenCalledTimes(1)
        expect(listener).toHaveBeenCalledWith({
          first: { oldValue: null, newValue: null },
          second: { oldValue: null, newValue: null },
        })
      } finally {
        clearedStorage.onChanged.removeListener(listener)
      }
    })

    // A reported removal resets every hook on the entry and calls a functional initial
    // value to do it, so a clear must not report a key that held nothing beforehand.
    test('should not report a clear for a key that held nothing', function () {
      const area = createMemoryArea({ removed: 'value' })
      const clearedStorage = createWebStorage(area)
      const listener = vi.fn()

      clearedStorage.get(['absent', 'removed'])
      clearedStorage.remove('removed')
      clearedStorage.onChanged.addListener(listener)

      try {
        area.setItem('other', 'value')
        area.clear()
        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })

        expect(listener).not.toHaveBeenCalled()
      } finally {
        clearedStorage.onChanged.removeListener(listener)
      }
    })

    // Events are queued tasks, so the area can already hold a write made after the
    // clear. That write's own keyed event follows and reports the new value.
    test('should not report a clear for a key written again since', function () {
      const area = createMemoryArea({ rewritten: 'before' })
      const clearedStorage = createWebStorage(area)
      const listener = vi.fn()

      clearedStorage.get('rewritten')
      clearedStorage.onChanged.addListener(listener)

      try {
        area.clear()
        area.setItem('rewritten', 'after')
        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })

        expect(listener).not.toHaveBeenCalled()

        dispatchStorageEvent(area, { key: 'rewritten', oldValue: null, newValue: 'after' })

        expect(listener).toHaveBeenCalledWith({ rewritten: { oldValue: null, newValue: 'after' } })
      } finally {
        clearedStorage.onChanged.removeListener(listener)
      }
    })

    // What the adapter knows comes from its own calls and from keyed events alike:
    // a key another document wrote is removed by a later clear all the same.
    test('should report a clear for a key it learned of from a keyed event', function () {
      const area = createMemoryArea({})
      const clearedStorage = createWebStorage(area)
      const listener = vi.fn()

      clearedStorage.onChanged.addListener(listener)

      try {
        area.setItem('remote', 'value')
        dispatchStorageEvent(area, { key: 'remote', oldValue: null, newValue: 'value' })
        area.clear()
        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })

        expect(listener).toHaveBeenLastCalledWith({ remote: { oldValue: null, newValue: null } })
        expect(listener).toHaveBeenCalledTimes(2)
      } finally {
        clearedStorage.onChanged.removeListener(listener)
      }
    })

    // Only a StorageEvent has a key. An Event a consumer dispatches under the same
    // type names no key and no clear, so acting on it either way reports something
    // that did not happen. The stale key makes a wrongly honoured clear observable.
    test('should ignore a storage event that carries no key at all', function () {
      const { area, adapter: keyedStorage } = createAdapterKnowing('known')
      const listener = vi.fn()

      keyedStorage.onChanged.addListener(listener)

      try {
        area.removeItem('known')
        globalThis.dispatchEvent(new Event('storage'))

        // Naming the area does not make it a clear: only a null key does.
        const addressed = new Event('storage')

        Object.defineProperty(addressed, 'storageArea', { value: area })
        globalThis.dispatchEvent(addressed)

        expect(listener).not.toHaveBeenCalled()
      } finally {
        keyedStorage.onChanged.removeListener(listener)
      }
    })

    // The HTML Standard always sets storageArea on the event of a real clear. One
    // without it cannot say which area was emptied, and `new StorageEvent('storage')`
    // with no init has a null key, so honouring it would empty every adapter's state.
    test('should act on a clear only when it names the area', function () {
      const { area, adapter: clearedStorage } = createAdapterKnowing('known')
      const listener = vi.fn()

      clearedStorage.onChanged.addListener(listener)

      try {
        area.clear()
        globalThis.dispatchEvent(new StorageEvent('storage'))

        expect(listener).not.toHaveBeenCalled()

        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })

        expect(listener).toHaveBeenCalledWith({ known: { oldValue: null, newValue: null } })
      } finally {
        clearedStorage.onChanged.removeListener(listener)
      }
    })

    test('should forget a key that get finds absent', function () {
      const { area, adapter: clearedStorage } = createAdapterKnowing('known')
      const listener = vi.fn()

      area.removeItem('known')
      clearedStorage.get('known')
      clearedStorage.onChanged.addListener(listener)

      // Repeats the try block of 'should not report a clear for a key that held nothing' above.
      // jscpd:ignore-start
      try {
        area.setItem('other', 'value')
        area.clear()
        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })

        expect(listener).not.toHaveBeenCalled()
      } finally {
        clearedStorage.onChanged.removeListener(listener)
      }
      // jscpd:ignore-end
    })

    test('should forget a key that remove finds absent', function () {
      const { area, adapter: clearedStorage } = createAdapterKnowing('known')
      const listener = vi.fn()

      area.removeItem('known')
      clearedStorage.remove('known')
      clearedStorage.onChanged.addListener(listener)

      // Repeats the try block of 'should not report a clear for a key that held nothing' above.
      // jscpd:ignore-start
      try {
        area.setItem('other', 'value')
        area.clear()
        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })

        expect(listener).not.toHaveBeenCalled()
      } finally {
        clearedStorage.onChanged.removeListener(listener)
      }
      // jscpd:ignore-end
    })

    test('should report a cleared key once, not again on a later clear', function () {
      const { area, adapter: clearedStorage } = createAdapterKnowing('known')
      const listener = vi.fn()

      clearedStorage.onChanged.addListener(listener)

      try {
        area.clear()
        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })
        area.setItem('other', 'value')
        area.clear()
        dispatchStorageEvent(area, { key: null, oldValue: null, newValue: null })

        expect(listener).toHaveBeenCalledTimes(1)
      } finally {
        clearedStorage.onChanged.removeListener(listener)
      }
    })

    // A queued event can arrive after a newer write, and that write reports itself. The area is not `localStorage`, so
    // the test fails if the check reads any area but the adapter's own.
    test('should deliver a keyed event only while the area holds its value', function () {
      const area = createMemoryArea({ remote: 'newer' })
      const remoteStorage = createWebStorage(area)
      const listener = vi.fn()

      remoteStorage.onChanged.addListener(listener)

      try {
        dispatchStorageEvent(area, { key: 'remote', oldValue: null, newValue: 'older' })
        dispatchStorageEvent(area, { key: 'remote', oldValue: 'older', newValue: null })
        dispatchStorageEvent(area, { key: 'remote', oldValue: null, newValue: 'newer' })
        area.removeItem('remote')
        dispatchStorageEvent(area, { key: 'remote', oldValue: 'newer', newValue: null })
        // A plain Event with a key set by hand has no `newValue`, and an absent `newValue` also reports a removal.
        globalThis.dispatchEvent(Object.assign(new Event('storage'), { key: 'remote', storageArea: area }))

        expect(listener.mock.calls).toEqual([
          [{ remote: { oldValue: null, newValue: 'newer' } }],
          [{ remote: { oldValue: 'newer', newValue: null } }],
          [{ remote: { oldValue: undefined, newValue: undefined } }],
        ])
      } finally {
        remoteStorage.onChanged.removeListener(listener)
      }
    })

    // Only a clear has a null key. The empty string is a key like any other, and a
    // truthiness check on it drops a real change.
    test('should report a change to the empty-string key', function () {
      const area = createMemoryArea({})
      const keyedStorage = createWebStorage(area)
      const listener = vi.fn()

      keyedStorage.onChanged.addListener(listener)

      try {
        area.setItem('', 'value')
        dispatchStorageEvent(area, { key: '', oldValue: null, newValue: 'value' })

        expect(listener).toHaveBeenCalledWith({ '': { oldValue: null, newValue: 'value' } })
      } finally {
        keyedStorage.onChanged.removeListener(listener)
      }
    })
  })

  // Given `undefined`, the adapter is inert, but it still has to satisfy
  // the Storage contract: a caller subscribing on the server must not crash.
  describe('given undefined', function () {
    const inertStorage = createWebStorage(undefined)

    test('should add and remove listener', function () {
      const listener = vi.fn()

      inertStorage.onChanged.addListener(listener)

      expect(inertStorage.onChanged.hasListener(listener)).toBe(true)

      inertStorage.onChanged.removeListener(listener)

      expect(inertStorage.onChanged.hasListener(listener)).toBe(false)
    })

    test('should discard writes and read back nothing', function () {
      inertStorage.set({ key1: 'foo' })

      expect(inertStorage.get('key1')).toEqual({})

      inertStorage.remove('key1')
    })
  })

  // `undefined` is the only inert input. Anything else broken has to fail on
  // first use, as it did before, rather than quietly drop the caller's data.
  test('should fail loudly when handed a broken storage', function () {
    const brokenStorage = createWebStorage(null as unknown as globalThis.Storage)

    expect(() => brokenStorage.get('key1')).toThrow()
  })
})
