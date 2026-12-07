import { clearPersistedState, definePersistedState, usePersistedState } from '../src'
import { renderHook, act } from '@testing-library/react'
import storage from '../src/storages/local-storage'

const entryKey = 'persisted_state_hook:dataTypes'
const definition = definePersistedState('dataTypes', storage)

function readStoredEntry(): unknown {
  const entry = localStorage.__STORE__[entryKey]

  return entry === undefined ? undefined : JSON.parse(entry)
}

type PersistOutcome<T> = {
  held: T
  entry: unknown
  readBack: T
}

/**
 * Persists a value and observes the writer, serialized entry, and a fresh reader.
 *
 * Every case asserts all three: the held value alone stays green with the write
 * deleted from the setter.
 */
function persistThroughStorage<T>(key: string, initialValue: T, value: T): PersistOutcome<T> {
  const { result: writer } = renderHook(() => usePersistedState<T>(definition, key, initialValue))

  act(() => {
    writer.current[1](value)
  })

  const held = writer.current[0]
  const entry = readStoredEntry()
  const { result: reader } = renderHook(() => usePersistedState<T>(definition, key, initialValue))

  return { held, entry, readBack: reader.current[0] }
}

describe('Data Types Persistence', () => {
  beforeEach(() => {
    clearPersistedState(definition)
    localStorage.clear()
  })

  describe('Number values', () => {
    test('should persist positive integer values', () => {
      const persisted = persistThroughStorage('numberKey', 0, 42)

      expect(persisted.held).toBe(42)
      expect(persisted.entry).toEqual({ numberKey: 42 })
      expect(persisted.readBack).toBe(42)
    })

    test('should persist zero value', () => {
      const persisted = persistThroughStorage('zeroKey', 1, 0)

      expect(persisted.held).toBe(0)
      expect(persisted.entry).toEqual({ zeroKey: 0 })
      expect(persisted.readBack).toBe(0)
    })
  })

  describe('Boolean values', () => {
    test('should persist true value', () => {
      const persisted = persistThroughStorage('boolTrueKey', false, true)

      expect(persisted.held).toBe(true)
      expect(persisted.entry).toEqual({ boolTrueKey: true })
      expect(persisted.readBack).toBe(true)
    })

    test('should persist false value', () => {
      const persisted = persistThroughStorage('boolFalseKey', true, false)

      expect(persisted.held).toBe(false)
      expect(persisted.entry).toEqual({ boolFalseKey: false })
      expect(persisted.readBack).toBe(false)
    })
  })

  describe('Array values', () => {
    test('should persist empty array', () => {
      const persisted = persistThroughStorage<unknown[]>('emptyArrayKey', [], [])

      expect(persisted.held).toEqual([])
      // The one case where the read-back cannot tell persistence from a hook that
      // stored nothing: an empty array is also the initial value, so the entry is
      // the whole of the evidence.
      expect(persisted.entry).toEqual({ emptyArrayKey: [] })
      expect(persisted.readBack).toEqual([])
    })

    test('should persist array with mixed types', () => {
      const mixedArray = [1, 'string', true, { nested: 'object' }, null]
      const persisted = persistThroughStorage<unknown[]>('mixedArrayKey', [], mixedArray)

      expect(persisted.held).toEqual(mixedArray)
      expect(persisted.entry).toEqual({ mixedArrayKey: mixedArray })
      expect(persisted.readBack).toEqual(mixedArray)
    })
  })

  describe('Null values', () => {
    test('should read back null set via the setter', () => {
      const { result } = renderHook(() => usePersistedState<string | null>(definition, 'nullRoundTripKey', 'initial'))

      act(() => {
        result.current[1](null)
      })

      // The full round trip: the setter writes null into storage and the
      // read path must return it instead of falling back to the initial value.
      expect(localStorage.__STORE__[entryKey]).toBe(JSON.stringify({ nullRoundTripKey: null }))
      expect(result.current[0]).toBeNull()
    })

    test('should read back null from a freshly mounted hook', () => {
      const { result: writer } = renderHook(() =>
        usePersistedState<string | null>(definition, 'nullRemountKey', 'initial'),
      )

      act(() => {
        writer.current[1](null)
      })

      const { result: reader } = renderHook(() =>
        usePersistedState<string | null>(definition, 'nullRemountKey', 'initial'),
      )

      // The half of the round trip a page reload exercises. Staying green in the same hook
      // instance proves only that the value survived in memory; a hook that never saw the
      // write has to reach the same null, or the initial value silently resurrects.
      expect(reader.current[0]).toBeNull()
    })

    test('should apply a null written by another hook on the same key', () => {
      const { result: writer } = renderHook(() =>
        usePersistedState<string | null>(definition, 'nullSyncKey', 'initial'),
      )
      const { result: reader } = renderHook(() =>
        usePersistedState<string | null>(definition, 'nullSyncKey', 'initial'),
      )

      act(() => {
        writer.current[1](null)
      })

      // Two components sharing a key must not disagree. The change event carries the stored
      // null and the listener has to apply it; reading "stored null" as "no value" strands
      // this reader on its initial value while the writer already shows null.
      expect(reader.current[0]).toBeNull()
    })
  })

  describe('Undefined values', () => {
    test('should write an entry without the key and still hold undefined', () => {
      const { result } = renderHook(() =>
        usePersistedState<string | undefined>(definition, 'undefinedRoundTripKey', 'initial'),
      )

      act(() => {
        result.current[1](undefined)
      })

      // JSON drops an undefined member, so the entry is written without the key
      // and a later mount finds nothing to restore.
      expect(localStorage.__STORE__[entryKey]).toBe(JSON.stringify({}))
      expect(result.current[0]).toBeUndefined()
    })

    test('should drop only the written key from an entry that already held it', () => {
      // Seeded with the key: writing undefined into an entry that never held it
      // stays green even when the write keeps the old value instead of dropping it.
      localStorage.setItem(entryKey, JSON.stringify({ undefinedDropKey: 'persisted', sibling: 'kept' }))

      const { result } = renderHook(() =>
        usePersistedState<string | undefined>(definition, 'undefinedDropKey', 'initial'),
      )

      act(() => {
        result.current[1](undefined)
      })

      expect(result.current[0]).toBeUndefined()
      expect(readStoredEntry()).toEqual({ sibling: 'kept' })

      const { result: reader } = renderHook(() =>
        usePersistedState<string | undefined>(definition, 'undefinedDropKey', 'fresh initial'),
      )

      expect(reader.current[0]).toBe('fresh initial')
    })
  })

  describe('Complex Object values', () => {
    test('should persist complex nested object', () => {
      const complexObject = {
        string: 'value',
        number: 42,
        boolean: true,
        array: [1, 2, 3],
        nested: {
          deep: {
            value: 'nested',
            array: ['a', 'b', 'c'],
          },
        },
        nullValue: null,
      }
      const persisted = persistThroughStorage<Record<string, unknown>>('complexObjectKey', {}, complexObject)

      expect(persisted.held).toEqual(complexObject)
      expect(persisted.entry).toEqual({ complexObjectKey: complexObject })
      expect(persisted.readBack).toEqual(complexObject)
    })
  })

  describe('Edge Cases', () => {
    test.each([
      ['NaN', 'nanKey', NaN],
      ['Infinity', 'infinityKey', Infinity],
      ['-Infinity', 'negInfinityKey', -Infinity],
    ])('applies stored null after writing %s', (_label, key, value) => {
      const { result } = renderHook(() => usePersistedState<number | null>(definition, key, 0))

      act(() => {
        result.current[1](value)
      })

      expect(result.current[0]).toBeNull()
    })

    test('should read back a NaN written by an earlier instance as null', () => {
      const { result: writer } = renderHook(() =>
        usePersistedState<number | null>(definition, 'nanAcrossInstancesKey', 0),
      )

      act(() => {
        writer.current[1](NaN)
      })

      const { result: reader } = renderHook(() =>
        usePersistedState<number | null>(definition, 'nanAcrossInstancesKey', 0),
      )

      // The other side of the same limit: null is what JSON left in storage, so null is
      // what a later reader must see. Falling back to the initial value here would hide
      // the write and resurrect a value the user replaced.
      expect(reader.current[0]).toBeNull()
    })
  })
})
