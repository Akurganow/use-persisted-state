import { createExtensionStorages, toStorageChanges, toStoredItems } from '../../../src/utils/extension-storage'

describe('extension-storage', function () {
  // Both browsers also report `session` changes, an area this library does not track. Dispatching one would throw.
  test('ignores changes from an area it does not track', function () {
    const area = { get: vi.fn(), set: vi.fn(), remove: vi.fn() }
    const addListener = vi.fn()
    const adapters = createExtensionStorages({ local: area, sync: area, managed: area, onChanged: { addListener } })
    const listener = vi.fn()

    for (const adapter of Object.values(adapters)) adapter.onChanged.addListener(listener)

    const [[reportChange]] = addListener.mock.calls

    expect(() => reportChange({ key: { oldValue: null, newValue: 'value' } }, 'session')).not.toThrow()
    expect(listener).not.toHaveBeenCalled()
  })

  describe('value narrowing', function () {
    test('keeps strings and drops everything else', function () {
      expect(toStoredItems({ a: 'kept', b: 42, c: { nested: true }, d: null })).toEqual({ a: 'kept' })
    })

    test('reports non-string change values as absent', function () {
      expect(
        toStorageChanges({ key: { oldValue: 42, newValue: 'text' }, other: { oldValue: 'text', newValue: 42 } }),
      ).toEqual({
        key: { oldValue: null, newValue: 'text' },
        other: { oldValue: 'text', newValue: null },
      })
    })

    // The backend supplies these keys, so `__proto__` can arrive. Built by
    // assignment it would reach the accessor on `Object.prototype` and the key
    // would vanish. Written as computed keys below, or the literals would set a
    // prototype and assert nothing.
    test('carries a __proto__ key through both narrowings', function () {
      expect(toStoredItems({ ['__proto__']: 'kept', other: 'kept too' })).toEqual({
        ['__proto__']: 'kept',
        other: 'kept too',
      })

      expect(toStorageChanges({ ['__proto__']: { oldValue: 'was', newValue: 'is' } })).toEqual({
        ['__proto__']: { oldValue: 'was', newValue: 'is' },
      })
    })
  })
})
