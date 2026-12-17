import { definePersistedState, usePersistedState } from '../../src'
import { renderHook, act } from '@testing-library/react'
import storage from '../../src/storages/local-storage'

const entryKey = 'persisted_state_hook:dataTypes'
const definition = definePersistedState('dataTypes', storage)

function readStoredEntry(): unknown {
  const entry = localStorage.getItem(entryKey)

  return entry === null ? undefined : JSON.parse(entry)
}

describe('Data Types Persistence', () => {
  test.each<[label: string, key: string, initialValue: unknown, value: unknown]>([
    ['positive integer values', 'numberKey', 0, 42],
    ['zero value', 'zeroKey', 1, 0],
    ['true value', 'boolTrueKey', false, true],
    ['false value', 'boolFalseKey', true, false],
    // The one row where the read-back cannot tell persistence from a hook that stored nothing: an empty array is
    // also the initial value, so the entry is the whole of the evidence.
    ['empty array', 'emptyArrayKey', [], []],
    ['array with mixed types', 'mixedArrayKey', [], [1, 'string', true, { nested: 'object' }, null]],
    [
      'complex nested object',
      'complexObjectKey',
      {},
      {
        string: 'value',
        number: 42,
        boolean: true,
        array: [1, 2, 3],
        nested: { deep: { value: 'nested', array: ['a', 'b', 'c'] } },
        nullValue: null,
      },
    ],
  ])('should persist %s', (_label, key, initialValue, value) => {
    const { result: writer } = renderHook(() => usePersistedState(definition, key, initialValue))

    act(() => {
      writer.current[1](value)
    })

    // The writer, the serialized entry and a fresh reader are all asserted: the held value alone stays green with
    // the write deleted from the setter.
    expect(writer.current[0]).toEqual(value)
    expect(readStoredEntry()).toEqual({ [key]: value })

    const { result: reader } = renderHook(() => usePersistedState(definition, key, initialValue))

    expect(reader.current[0]).toEqual(value)
  })

  describe('Null values', () => {
    test('should read back null set via the setter', () => {
      const { result } = renderHook(() => usePersistedState<string | null>(definition, 'nullRoundTripKey', 'initial'))

      act(() => {
        result.current[1](null)
      })

      // The full round trip: the setter writes null into storage and the
      // read path must return it instead of falling back to the initial value.
      expect(localStorage.getItem(entryKey)).toBe(JSON.stringify({ nullRoundTripKey: null }))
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
      expect(localStorage.getItem(entryKey)).toBe(JSON.stringify({}))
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
