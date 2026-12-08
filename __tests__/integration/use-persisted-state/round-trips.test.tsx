import { definePersistedState, usePersistedState } from '../../../src'
import storage from '../../../src/storages/local-storage'
import { useEffect } from 'react'
import { renderHook, act } from '@testing-library/react'
import { STRICT_MODES } from '../../helpers/render-harness'

// Cases on the shipped localStorage adapter share one store, so each starts from an empty one.
beforeEach(() => {
  localStorage.clear()
})

describe('storage round-trips', () => {
  const entryKey = 'persisted_state_hook:echo'
  const definition = definePersistedState('echo', storage)

  test('applies the storage event emitted by its own write', () => {
    const { result } = renderHook(() => usePersistedState<{ count: number }>(definition, 'own', { count: 0 }))
    const applied = { count: 1 }

    act(() => {
      result.current[1](applied)
    })

    expect(result.current[0]).toEqual(applied)
    expect(result.current[0]).not.toBe(applied)
  })

  test('still applies a write made by another hook on the same key', () => {
    const { result: writer } = renderHook(() => usePersistedState(definition, 'shared', 'initial'))
    const { result: reader } = renderHook(() => usePersistedState(definition, 'shared', 'initial'))

    act(() => {
      writer.current[1]('from the writer')
    })

    expect(reader.current[0]).toBe('from the writer')
  })

  test('applies a later event even when its entry matches an earlier write', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'sticky', 'initial'))

    act(() => {
      result.current[1]('first')
    })

    const earlierEntry = localStorage.getItem(entryKey) as string

    act(() => {
      storage.set({ [entryKey]: JSON.stringify({ sticky: 'second' }) })
    })

    expect(result.current[0]).toBe('second')

    act(() => {
      storage.set({ [entryKey]: earlierEntry })
    })

    expect(result.current[0]).toBe('first')
  })

  test.each(STRICT_MODES)(
    'keeps the identity of a value whose key a write left unchanged (%s)',
    (_, reactStrictMode) => {
      localStorage.setItem(entryKey, JSON.stringify({ settings: { theme: 'dark' } }))

      const effectRuns = vi.fn()
      const { result } = renderHook(
        () => {
          const [settings] = usePersistedState(definition, 'settings', { theme: 'light' })
          const [count, setCount] = usePersistedState(definition, 'count', 0)

          useEffect(() => {
            effectRuns(settings)
          }, [settings])

          return { settings, count, setCount }
        },
        { reactStrictMode },
      )
      const settingsBefore = result.current.settings
      const runsBefore = effectRuns.mock.calls.length

      act(() => {
        result.current.setCount(1)
      })
      act(() => {
        result.current.setCount(2)
      })

      expect(result.current.count).toBe(2)
      // Every write on the definition rewrites the shared entry, but this key's item in
      // it did not change. Decoding it again would wake every effect keyed on it,
      // and one that writes a sibling key would never stop.
      expect(effectRuns).toHaveBeenCalledTimes(runsBefore)
      expect(result.current.settings).toBe(settingsBefore)
    },
  )

  test('keeps the identity of a value when another tab rewrites only a sibling key', () => {
    localStorage.setItem(entryKey, JSON.stringify({ settings: { theme: 'dark' }, count: 0 }))

    const { result } = renderHook(() => usePersistedState(definition, 'settings', { theme: 'light' }))
    const settingsBefore = result.current[0]
    const newValue = JSON.stringify({ settings: { theme: 'dark' }, count: 1 })

    act(() => {
      storage.set({ [entryKey]: newValue })
    })

    expect(result.current[0]).toBe(settingsBefore)

    act(() => {
      storage.set({ [entryKey]: JSON.stringify({ settings: { theme: 'light' }, count: 1 }) })
    })

    expect(result.current[0]).toEqual({ theme: 'light' })
  })

  test('applies the stored null again after the caller sets NaN a second time', () => {
    const { result } = renderHook(() => usePersistedState<number | null>(definition, 'nan', 0))

    act(() => {
      result.current[1](Number.NaN)
    })

    expect(result.current[0]).toBeNull()

    act(() => {
      result.current[1](Number.NaN)
    })

    // The item stored is the same `null` both times, but the hook holds the NaN
    // the caller gave it, so the event has to be applied again.
    expect(result.current[0]).toBeNull()
  })
})
