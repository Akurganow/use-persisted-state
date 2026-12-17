import { renderHook, act } from '@testing-library/react'
import useStorageHandler from '../../src/utils/use-storage-handler'
import type { StorageChange, StorageChangeEvent, StorageChangeListener } from '../../src/@types/storage'
import { INITIAL_SOURCE, type ValueSource } from '../../src/utils/get-persisted-value'
import parsePersistedEntry from '../../src/utils/parse-persisted-entry'
import type { MockInstance } from 'vitest'

const storageKey = 'persisted_state_hook:test'
const itemKey = 'foo'

function createSpyChanges() {
  const listeners = new Set<StorageChangeListener>()
  const addListener = vi.fn((listener: StorageChangeListener) => {
    listeners.add(listener)
  })
  const removeListener = vi.fn((listener: StorageChangeListener) => {
    listeners.delete(listener)
  })
  const changes: StorageChangeEvent = {
    addListener,
    removeListener,
    hasListener: listener => listeners.has(listener),
  }
  const fire = (fired: { [key: string]: StorageChange }): void => {
    for (const listener of [...listeners]) {
      listener(fired)
    }
  }

  return { options: { parseEntry: parsePersistedEntry, changes }, addListener, removeListener, fire }
}

describe('use-storage-handler', () => {
  // Every case starts on a hook still showing its initial value. One object per case, since the
  // subscription depends on its identity.
  let valueSource: { current: ValueSource }

  beforeEach(() => {
    valueSource = { current: INITIAL_SOURCE }
  })

  test('keeps one subscription when initialValue is a new object on every render', () => {
    const { options, addListener, removeListener } = createSpyChanges()
    const applyValue = vi.fn()

    const { rerender } = renderHook(
      ({ initialValue }) =>
        useStorageHandler<{ count: number }>(
          itemKey,
          storageKey,
          applyValue,
          initialValue,
          valueSource,
          undefined,
          options,
        ),
      { initialProps: { initialValue: { count: 0 } } },
    )

    rerender({ initialValue: { count: 0 } })
    rerender({ initialValue: { count: 0 } })

    expect(addListener).toHaveBeenCalledTimes(1)
    expect(removeListener).not.toHaveBeenCalled()
  })

  test('evaluates the functional initial value from the latest render only when the entry is removed', () => {
    const { options, fire } = createSpyChanges()
    const applyValue = vi.fn()
    const firstInitialValue = vi.fn(() => 'first')
    const latestInitialValue = vi.fn(() => 'second')

    const { rerender } = renderHook(
      ({ initialValue }) =>
        useStorageHandler<string>(itemKey, storageKey, applyValue, initialValue, valueSource, undefined, options),
      { initialProps: { initialValue: firstInitialValue } },
    )

    rerender({ initialValue: latestInitialValue })

    expect(latestInitialValue).not.toHaveBeenCalled()
    expect(firstInitialValue).not.toHaveBeenCalled()

    act(() => {
      fire({ [storageKey]: { oldValue: JSON.stringify({ [itemKey]: 'stored' }), newValue: null } })
    })

    expect(firstInitialValue).not.toHaveBeenCalled()
    expect(latestInitialValue).toHaveBeenCalledTimes(1)
    expect(applyValue).toHaveBeenCalledTimes(1)
    expect(applyValue).toHaveBeenCalledWith('second', INITIAL_SOURCE)
  })

  describe('removal events', () => {
    test.each([
      ['an omitted new value', { oldValue: JSON.stringify({ [itemKey]: 'stored' }) }],
      ['an omitted old value', { newValue: null }],
      ['an equal old value', { oldValue: JSON.stringify({ [itemKey]: 'initial' }), newValue: null }],
      ['unreadable old bytes', { oldValue: 'not json', newValue: null }],
    ] satisfies [string, StorageChange][])('restores the initial value for %s', (_name, change) => {
      const { options, fire } = createSpyChanges()
      const applyValue = vi.fn()

      renderHook(() =>
        useStorageHandler<string>(itemKey, storageKey, applyValue, () => 'initial', valueSource, undefined, options),
      )

      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

      act(() => {
        fire({ [storageKey]: change })
      })

      expect(applyValue).toHaveBeenCalledWith('initial', INITIAL_SOURCE)
      expect(consoleError).not.toHaveBeenCalled()
    })
  })

  test('applies a stored null instead of reading it as no value', () => {
    const { options, fire } = createSpyChanges()
    const applyValue = vi.fn()

    renderHook(() =>
      useStorageHandler<string | null>(itemKey, storageKey, applyValue, 'initial', valueSource, undefined, options),
    )

    act(() => {
      fire({ [storageKey]: { oldValue: null, newValue: JSON.stringify({ [itemKey]: null }) } })
    })

    expect(applyValue).toHaveBeenCalledWith(null, expect.anything())
  })

  // Neither case yields a value for the key, and the hook holds its state in
  // both. What separates them is the diagnostic: a parse failure is a defect the
  // consumer should hear about, an entry carrying only other keys is routine.
  describe('entries that yield no value for the key', () => {
    let consoleError: MockInstance

    beforeEach(() => {
      consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    })

    test('reports an entry that will not parse', () => {
      const { options, fire } = createSpyChanges()
      const applyValue = vi.fn()

      renderHook(() =>
        useStorageHandler<string>(itemKey, storageKey, applyValue, 'initial', valueSource, undefined, options),
      )

      act(() => {
        fire({ [storageKey]: { oldValue: null, newValue: 'not json' } })
      })

      expect(consoleError).toHaveBeenCalled()
      expect(applyValue).not.toHaveBeenCalled()
    })

    test('reports a non-object JSON entry', () => {
      const { options, fire } = createSpyChanges()
      const applyValue = vi.fn()

      renderHook(() =>
        useStorageHandler<string>(itemKey, storageKey, applyValue, 'initial', valueSource, undefined, options),
      )

      act(() => {
        fire({ [storageKey]: { oldValue: null, newValue: '5' } })
      })

      expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(TypeError))
      expect(applyValue).not.toHaveBeenCalled()
    })

    test('says nothing about an entry that simply does not carry the key', () => {
      const { options, fire } = createSpyChanges()
      const applyValue = vi.fn()

      renderHook(() =>
        useStorageHandler<string>(itemKey, storageKey, applyValue, 'initial', valueSource, undefined, options),
      )

      act(() => {
        fire({ [storageKey]: { oldValue: null, newValue: JSON.stringify({ other: 'value' }) } })
      })

      expect(consoleError).not.toHaveBeenCalled()
      expect(applyValue).not.toHaveBeenCalled()
    })
  })

  test('treats only an own constructor property as stored', () => {
    const { options, fire } = createSpyChanges()
    const applyValue = vi.fn()

    renderHook(() =>
      useStorageHandler('constructor', storageKey, applyValue, 'initial', valueSource, undefined, options),
    )

    act(() => {
      fire({ [storageKey]: { oldValue: null, newValue: '{}' } })
    })
    expect(applyValue).not.toHaveBeenCalled()

    act(() => {
      fire({ [storageKey]: { oldValue: '{}', newValue: JSON.stringify({ constructor: 'stored' }) } })
    })
    expect(applyValue).toHaveBeenCalledWith('stored', expect.anything())
  })

  // `constructor` is an inherited data property and survives being assigned over,
  // so only `__proto__` catches an entry copied by assignment on this path. The
  // loss is silent: an update from another tab never reaches the hook.
  test('applies an own __proto__ property from a change event', () => {
    const { options, fire } = createSpyChanges()
    const applyValue = vi.fn()

    renderHook(() => useStorageHandler('__proto__', storageKey, applyValue, 'initial', valueSource, undefined, options))

    act(() => {
      fire({ [storageKey]: { oldValue: '{}', newValue: '{"__proto__":"stored"}' } })
    })
    expect(applyValue).toHaveBeenCalledWith('stored', expect.anything())
  })

  test('follows the key the hook is rendering for after it changes', () => {
    const { options, fire } = createSpyChanges()
    const applyValue = vi.fn()

    const { rerender } = renderHook(
      ({ renderedKey }) =>
        useStorageHandler<string>(renderedKey, storageKey, applyValue, 'initial', valueSource, undefined, options),
      { initialProps: { renderedKey: 'first' } },
    )

    rerender({ renderedKey: 'second' })

    act(() => {
      fire({ [storageKey]: { oldValue: null, newValue: JSON.stringify({ first: 'FIRST', second: 'SECOND' }) } })
    })

    // A listener left subscribed for the key the hook mounted with reads the wrong property out
    // of every entry that arrives afterwards, and hands the caller another key's value.
    expect(applyValue).toHaveBeenCalledWith('SECOND', expect.anything())
    expect(applyValue).not.toHaveBeenCalledWith('FIRST', expect.anything())
  })

  test('ignores a change reported for another factory entry', () => {
    const { options, fire } = createSpyChanges()
    const applyValue = vi.fn()

    renderHook(() =>
      useStorageHandler<string>(itemKey, storageKey, applyValue, 'initial', valueSource, undefined, options),
    )

    // Factories share a backend, and its listeners hear about every key in it. An entry of
    // another factory can hold this hook's item key and mean something entirely different.
    act(() => {
      fire({
        'persisted_state_hook:elsewhere': { oldValue: null, newValue: JSON.stringify({ [itemKey]: 'not ours' }) },
      })
    })

    expect(applyValue).not.toHaveBeenCalled()
  })

  test('removes its listener on unmount', () => {
    const { options, removeListener } = createSpyChanges()
    const applyValue = vi.fn()

    const { unmount } = renderHook(() =>
      useStorageHandler<string>(itemKey, storageKey, applyValue, 'initial', valueSource, undefined, options),
    )

    unmount()

    expect(removeListener).toHaveBeenCalledTimes(1)
  })
})
