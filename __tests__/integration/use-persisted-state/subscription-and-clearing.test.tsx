import { clearPersistedState, createPersistedState, definePersistedState, usePersistedState } from '../../../src'
import storage from '../../../src/storages/local-storage'
import createWebStorage from '../../../src/utils/create-web-storage'
import React, { useEffect, useLayoutEffect } from 'react'
import { renderHook, render, act, screen } from '@testing-library/react'
import type { PersistedStateDefinition, UsePersistedState } from '../../../src/@types/hook'
import type { Storage as StorageAdapter, StorageChange } from '../../../src/@types/storage'
import { createChangeListeners } from '../../helpers/create-change-listeners'
import { catchThrown } from '../../helpers/outcomes'
import { renderUnderActivity } from '../../helpers/render-harness'
import { createFakeSyncStorage, setupSync } from './fixtures'

const LateReportHolder = ({ definition, itemKey }: { definition: PersistedStateDefinition; itemKey: string }) => {
  const [count] = usePersistedState(definition, itemKey, 0)

  return <span data-testid="value">{count}</span>
}

const ReportForA = ({ entryKey, itemKey }: { entryKey: string; itemKey: string }) => {
  useLayoutEffect(() => {
    if (itemKey !== 'b') return

    const oldValue = localStorage.getItem(entryKey)
    const newValue = JSON.stringify({ ...JSON.parse(oldValue ?? '{}'), a: 99 })

    localStorage.setItem(entryKey, newValue)
    globalThis.dispatchEvent(new StorageEvent('storage', { key: entryKey, oldValue, newValue }))
  }, [entryKey, itemKey])

  return null
}

const Tree = ({
  definition,
  entryKey,
  itemKey,
}: {
  definition: PersistedStateDefinition
  entryKey: string
  itemKey: string
}) => (
  <>
    <LateReportHolder definition={definition} itemKey={itemKey} />
    <ReportForA entryKey={entryKey} itemKey={itemKey} />
  </>
)

/**
 * Between the commit that changes the key and the passive effect that moves the subscription, the
 * previous key's listener is still registered and can deliver a report.
 */
describe("a report from the previous key's subscription after the key changed", () => {
  const entryKey = 'persisted_state_hook:lateReport'

  // A report about `a` must not reach `b`. With `b` stored, the hook's read as it subscribes to `b` would put
  // the stored value back over a stray report, so only the case with nothing stored for `b` shows a report
  // that leaked: a lingering listener applying it to the record committed for `b`.
  test.each([
    ['stored', { a: 1, b: 10 }, '10'],
    ['not stored', { a: 1 }, '0'],
  ])('does not replace what the new key shows (b %s)', (_, entry, shownForB) => {
    localStorage.setItem(entryKey, JSON.stringify(entry))

    const definition = definePersistedState('lateReport', storage)
    const { rerender } = render(<Tree definition={definition} entryKey={entryKey} itemKey="a" />)

    rerender(<Tree definition={definition} entryKey={entryKey} itemKey="b" />)

    // The report is about `a`, a key this hook has left; `b` keeps what it holds.
    expect(screen.getByTestId('value').textContent).toBe(shownForB)
  })
})

describe('a value another tab writes back', () => {
  const definition = definePersistedState('writtenBack', storage)
  const entryKey = 'persisted_state_hook:writtenBack'

  test('is followed back to after the hook set a different one', () => {
    localStorage.setItem(entryKey, JSON.stringify({ a: { v: 1 } }))

    const { result } = renderHook(() => usePersistedState(definition, 'a', { v: 0 }))

    expect(result.current[0]).toEqual({ v: 1 })

    act(() => {
      result.current[1]({ v: 2 })
    })

    expect(result.current[0]).toEqual({ v: 2 })

    act(() => {
      const oldValue = localStorage.getItem(entryKey)
      const newValue = JSON.stringify({ a: { v: 1 } })

      localStorage.setItem(entryKey, newValue)
      globalThis.dispatchEvent(new StorageEvent('storage', { key: entryKey, oldValue, newValue }))
    })

    // The hook mounted on exactly this item. Unless it recorded that its value has since come from
    // somewhere else, the item looks unchanged and the hook stays on the value it set.
    expect(result.current[0]).toEqual({ v: 1 })
  })
})

// The browser queues another tab's `storage` event as a task, so a newer write, in this tab or another, can land before
// that event.
describe("another tab's event that arrives after a newer write", () => {
  const definition = definePersistedState('late', storage)
  const entryKey = 'persisted_state_hook:late'

  /** Writes `entry` as another tab would, and returns the delivery of that tab's queued event. */
  function writeInAnotherTab(entry: object = { count: 5 }): () => void {
    const oldValue = localStorage.getItem(entryKey)
    const newValue = JSON.stringify(entry)

    localStorage.setItem(entryKey, newValue)

    return () => {
      globalThis.dispatchEvent(
        new StorageEvent('storage', { key: entryKey, oldValue, newValue, storageArea: localStorage }),
      )
    }
  }

  test('keeps the value a window handler set through the hook before the event reached it', () => {
    let setCount: ((count: number) => void) | undefined
    const onStorage = (event: StorageEvent): void => {
      if (event.key === entryKey) setCount?.(7)
    }

    // Added before the hook mounts, so it runs before the adapter's route.
    globalThis.addEventListener('storage', onStorage)

    try {
      const { result } = renderHook(() => usePersistedState(definition, 'count', 0))

      setCount = result.current[1]

      act(() => {
        const deliverEvent = writeInAnotherTab()

        deliverEvent()
      })

      expect(result.current[0]).toBe(7)
    } finally {
      globalThis.removeEventListener('storage', onStorage)
    }
  })

  test('leaves the hook on a value this tab set while the event was queued', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'count', 0))

    act(() => {
      const deliverEvent = writeInAnotherTab()

      result.current[1](7)
      deliverEvent()
    })

    expect(result.current[0]).toBe(7)
  })

  test("starts an updater from the other tab's value when that tab has changed another key since", () => {
    // Fails if the adapter drops the first event because the entry has changed since: the updater stores 1, and the
    // other tab's 5 is lost.
    const { result } = renderHook(() => usePersistedState(definition, 'count', 0))
    const deliverFirst = writeInAnotherTab({ count: 5 })
    const deliverSecond = writeInAnotherTab({ count: 5, other: 1 })

    act(deliverFirst)
    act(() => result.current[1](count => count + 1))
    act(deliverSecond)

    expect(JSON.parse(localStorage.getItem(entryKey) ?? '{}')).toEqual({ count: 6, other: 1 })
    expect(result.current[0]).toBe(6)
  })

  test('leaves the hook reset after this tab cleared while the event was queued', () => {
    const initialValue = vi.fn(() => 0)

    localStorage.setItem(entryKey, JSON.stringify({ count: 1 }))

    const { result } = renderHook(() => usePersistedState(definition, 'count', initialValue))

    initialValue.mockClear()

    act(() => {
      const deliverEvent = writeInAnotherTab()

      clearPersistedState(definition)
      deliverEvent()
    })

    expect(result.current[0]).toBe(0)
    expect(initialValue).toHaveBeenCalledTimes(1)
  })
})

describe('clearing', () => {
  const definition = definePersistedState('drafts', storage)

  test('restores the initialValue the hook has now, not the one it mounted with', () => {
    const { result, rerender } = renderHook(
      ({ initialValue }) => usePersistedState(definition, 'draft', initialValue),
      {
        initialProps: { initialValue: 'first' },
      },
    )

    act(() => {
      result.current[1]('edited')
    })

    rerender({ initialValue: 'second' })

    act(() => {
      clearPersistedState(definition)
    })

    // A caller whose default travels with its data — `usePersistedState(definition, 'draft',
    // props.defaultDraft)` — gets the default of the record it is showing. The
    // key-change path already reads the live initialValue, so a removal reading
    // the mount-time one makes one hook answer "what is my initial value?" two
    // different ways depending on which path asked.
    expect(result.current[0]).toBe('second')
  })

  test('leaves the hook alone when the entry holds nothing', () => {
    const initialValue = vi.fn(() => ({ draft: '' }))
    const { result } = renderHook(() => usePersistedState(definition, 'draft', initialValue))
    const shownBefore = result.current[0]
    const callsBefore = initialValue.mock.calls.length

    act(() => {
      clearPersistedState(definition)
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBefore)
    expect(result.current[0]).toBe(shownBefore)
  })

  // Both hooks sit in one component, so React subscribes them in declaration order. The throwing hook must
  // come first: a loop that stops at the first error skips only the listeners after the one that threw. The hooks of
  // one definition count as one listener, so a single hook error must arrive unwrapped.
  test('resets a sibling hook when another hook on the entry throws while resetting, and throws that error as it is', () => {
    const resetError = new Error('reset failed')
    let shouldThrow = false

    // Only the reset that the clear triggers throws.
    const initialValue = (): string => {
      if (shouldThrow) throw resetError

      return 'first'
    }

    const { result } = renderHook(() => ({
      first: usePersistedState(definition, 'draft', initialValue),
      second: usePersistedState(definition, 'draft', 'sibling'),
    }))

    act(() => {
      result.current.first[1]('stored')
    })

    expect(result.current.first[0]).toBe('stored')
    expect(result.current.second[0]).toBe('stored')

    let thrown: unknown

    shouldThrow = true

    act(() => {
      thrown = catchThrown(() => clearPersistedState(definition))
    })

    expect(thrown).toBe(resetError)
    expect(result.current.second[0]).toBe('sibling')
  })

  // The hooks of one definition count as one listener, so their errors stay grouped beside another listener's error.
  test("groups the errors of several resetting hooks into one AggregateError beside another listener's error", () => {
    const firstError = new Error('first reset failed')
    const secondError = new Error('second reset failed')
    const listenerError = new Error('listener failed')
    let shouldThrow = false
    const throwingInitialValue = (error: Error) => (): string => {
      if (shouldThrow) throw error

      return 'initial'
    }
    const failingListener = (): void => {
      if (shouldThrow) throw listenerError
    }

    storage.onChanged.addListener(failingListener)

    try {
      const { result } = renderHook(() => ({
        first: usePersistedState(definition, 'draft', throwingInitialValue(firstError)),
        second: usePersistedState(definition, 'draft', throwingInitialValue(secondError)),
      }))

      act(() => {
        result.current.first[1]('stored')
      })

      shouldThrow = true

      let thrown: unknown

      act(() => {
        thrown = catchThrown(() => clearPersistedState(definition))
      })

      expect(thrown).toBeInstanceOf(AggregateError)

      const [hookErrors, otherError] = (thrown as AggregateError).errors

      expect((thrown as AggregateError).errors).toHaveLength(2)
      expect(hookErrors).toBeInstanceOf(AggregateError)
      expect((hookErrors as AggregateError).errors).toEqual([firstError, secondError])
      expect(otherError).toBe(listenerError)
    } finally {
      storage.onChanged.removeListener(failingListener)
    }
  })
})

describe('a write or removal through the definition, on an adapter that does not report its own writes', () => {
  test("reaches a sibling hook, whose next updater starts from the sibling's write", () => {
    const { readEntry, definition } = setupSync({ a: 5 })
    const a = renderHook(() => usePersistedState<number>(definition, 'a', 0))
    const b = renderHook(() => usePersistedState<number>(definition, 'a', 0))

    act(() => {
      a.result.current[1](7)
    })
    act(() => {
      b.result.current[1](20)
    })
    act(() => {
      a.result.current[1](previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 21 })
  })

  test('resets the hook when a clear removes the entry', () => {
    const { definition } = setupSync({ a: 5 })
    const { result } = renderHook(() => usePersistedState<number>(definition, 'a', 0))

    act(() => {
      clearPersistedState(definition)
    })

    expect(result.current[0]).toBe(0)
  })

  test('resets the hook when the clear of a deprecated factory removes the entry', () => {
    // Fails if the factory's clear builds an internal definition of its own, whose feed reaches no hook.
    const { fakeStorage } = setupSync({ a: 5 })
    const [useValue, clear] = createPersistedState('fixture', fakeStorage)
    const { result } = renderHook(() => useValue('a', 0))

    act(() => clear())

    expect(result.current[0]).toBe(0)
  })

  test('throws what a hook throws while resetting, after the removal, and still resets its sibling', () => {
    const resetError = new Error('reset failed')
    let shouldThrow = false
    const initialValue = (): number => {
      if (shouldThrow) throw resetError

      return 0
    }
    const { entryKey, stored, definition } = setupSync({ a: 5 })
    const { result } = renderHook(() => ({
      first: usePersistedState(definition, 'a', initialValue),
      second: usePersistedState(definition, 'a', -1),
    }))

    shouldThrow = true

    let thrown: unknown

    act(() => {
      thrown = catchThrown(() => clearPersistedState(definition))
    })

    expect(thrown).toBe(resetError)
    expect(stored[entryKey]).toBeUndefined()
    expect(result.current.second[0]).toBe(-1)
  })

  test('removes the entry without reading it once a set has reached the hooks', () => {
    const { get, entryKey, stored, definition } = setupSync()
    const { result } = renderHook(() => usePersistedState<number>(definition, 'a', 0))

    act(() => {
      result.current[1](7)
    })

    get.mockClear()

    act(() => {
      clearPersistedState(definition)
    })

    expect(get).not.toHaveBeenCalled()
    expect(stored[entryKey]).toBeUndefined()
    expect(result.current[0]).toBe(0)
  })

  test('leaves the hook alone on a second clear, after the first one reset it', () => {
    const { definition } = setupSync({ a: 5 })
    const initialValue = vi.fn(() => 0)
    const { result } = renderHook(() => usePersistedState(definition, 'a', initialValue))

    act(() => {
      clearPersistedState(definition)
    })

    expect(result.current[0]).toBe(0)

    const callsBefore = initialValue.mock.calls.length

    act(() => {
      clearPersistedState(definition)
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBefore)
  })

  test('leaves the hook alone on a second clear, after the first one threw while resetting it', () => {
    const resetError = new Error('reset failed')
    let shouldThrow = false
    const initialValue = vi.fn((): number => {
      if (shouldThrow) throw resetError

      return 0
    })
    const { definition } = setupSync()
    const { result } = renderHook(() => usePersistedState(definition, 'a', initialValue))

    act(() => {
      result.current[1](7)
    })

    shouldThrow = true

    let thrown: unknown

    act(() => {
      thrown = catchThrown(() => clearPersistedState(definition))
    })

    expect(thrown).toBe(resetError)

    const callsBefore = initialValue.mock.calls.length

    act(() => {
      thrown = catchThrown(() => clearPersistedState(definition))
    })

    expect(thrown).toBeUndefined()
    expect(initialValue).toHaveBeenCalledTimes(callsBefore)
  })

  // While no hook listened, the definition heard nothing, so it no longer knows what a new hook shows.
  test('does not reset a new hook on an absent entry after the hooks that received a value left', () => {
    const { entryKey, stored, definition } = setupSync()
    const first = renderHook(() => usePersistedState<number>(definition, 'a', 0))

    act(() => {
      first.result.current[1](7)
    })

    first.unmount()
    delete stored[entryKey]

    const initialValue = vi.fn(() => 0)

    renderHook(() => usePersistedState<number>(definition, 'a', initialValue))

    const callsBefore = initialValue.mock.calls.length

    act(() => {
      clearPersistedState(definition)
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBefore)
  })

  // The definition hears nothing of a write the backend does not report, so a clear after a removal reads the entry.
  test('resets a hook that read an unreported write on mount, after the hooks received a removal', () => {
    const { entryKey, stored, definition } = setupSync({ a: 5 })

    renderHook(() => usePersistedState<number>(definition, 'a', 0))

    act(() => {
      clearPersistedState(definition)
    })

    stored[entryKey] = JSON.stringify({ a: 9 })

    const { result } = renderHook(() => usePersistedState<number>(definition, 'a', 0))

    expect(result.current[0]).toBe(9)

    act(() => {
      clearPersistedState(definition)
    })

    expect(result.current[0]).toBe(0)
  })

  test('resets the hooks that a set reached, on a storage that keeps nothing', () => {
    const definition = definePersistedState('inert', createWebStorage(undefined))
    const { result } = renderHook(() => ({
      writer: usePersistedState<number>(definition, 'a', 0),
      sibling: usePersistedState<number>(definition, 'a', 0),
    }))

    act(() => {
      result.current.writer[1](7)
    })

    expect(result.current.sibling[0]).toBe(7)

    act(() => {
      clearPersistedState(definition)
    })

    expect(result.current.writer[0]).toBe(0)
    expect(result.current.sibling[0]).toBe(0)
  })
})

type Setters = Record<string, UsePersistedState<number>[1]>
type ChildProps = { definition: PersistedStateDefinition; setters: Setters; label: string }

const ValueHolder = ({ definition, setters, label }: ChildProps) => {
  const [value, setValue] = usePersistedState(definition, 'a', 0)

  setters[label] = setValue

  return <span data-testid={label}>{value}</span>
}

/** Stores 10 through its own hook, then gives the existing child's setter an updater, both in its mount effect. */
const TenThenAdder = ({ definition, setters }: ChildProps) => {
  const [, setOwn] = usePersistedState(definition, 'a', 0)

  useEffect(() => {
    setOwn(10)
    setters.existing(previous => previous + 1)
  }, [setOwn, setters])

  return null
}

/** On every render, creates the definition that its children share. The added child renders above the existing one. */
const SharingParent = ({
  adapter,
  setters,
  Added,
}: {
  adapter: StorageAdapter
  setters: Setters
  Added?: React.ComponentType<ChildProps>
}) => {
  const definition = definePersistedState('fixture', adapter)

  return (
    <>
      {Added && <Added definition={definition} setters={setters} label="added" />}
      <ValueHolder definition={definition} setters={setters} label="existing" />
    </>
  )
}

const useFreshDefinition = (): UsePersistedState<number> =>
  usePersistedState(definePersistedState('fixture', storage), 'a', 0)
const useFreshFactory = (): UsePersistedState<number> => {
  const [useFromFactory] = createPersistedState('fixture', storage)

  return useFromFactory('a', 0)
}

describe('a hook whose definition is created during render', () => {
  // Fails if the hook takes the internal definition of the latest render. It then subscribes again on every render, and
  // an effect that depends on the setter runs again after every render.
  test.each([
    ['definePersistedState', useFreshDefinition],
    ['createPersistedState', useFreshFactory],
  ])('gets the same setter on every render, with %s', (_, useFresh) => {
    const { result, rerender } = renderHook(useFresh)
    const [, firstSetter] = result.current

    rerender()

    expect(result.current[1]).toBe(firstSetter)
  })

  test('starts an updater from what a new sibling stored in the commit that moved the subscription', () => {
    // The added child uses the definition first, so the existing hook moves to its internal definition. Fails if the
    // existing hook counts as listening during the move: it misses the 10, and storage holds 2.
    const entryKey = 'persisted_state_hook:fixture'
    const setters: Setters = {}

    localStorage.setItem(entryKey, JSON.stringify({ a: 1 }))

    const { rerender } = render(<SharingParent adapter={storage} setters={setters} />)

    rerender(<SharingParent adapter={storage} setters={setters} Added={TenThenAdder} />)

    expect(JSON.parse(localStorage.getItem(entryKey) ?? '{}')).toEqual({ a: 11 })
  })

  test('stays in step with a sibling that renders before it, on an adapter that does not report', () => {
    // Fails if either hook writes or listens through an internal definition that the other does not use.
    const { fakeStorage } = setupSync()
    const setters: Setters = {}
    const { rerender } = render(<SharingParent adapter={fakeStorage} setters={setters} />)

    rerender(<SharingParent adapter={fakeStorage} setters={setters} Added={ValueHolder} />)
    act(() => setters.added(7))

    expect(screen.getByTestId('existing').textContent).toBe('7')

    act(() => setters.existing(8))

    expect(screen.getByTestId('added').textContent).toBe('8')
  })

  test('resets on a clear through the definition of a later render, on an adapter that does not report', () => {
    // Fails if the later definition has a feed of its own that the hook does not listen to.
    const { fakeStorage } = setupSync({ a: 5 })
    const { result, rerender } = renderHook(() => {
      const latest = definePersistedState('fixture', fakeStorage)

      return { latest, value: usePersistedState(latest, 'a', 0)[0] }
    })

    rerender()
    act(() => clearPersistedState(result.current.latest))

    expect(result.current.value).toBe(0)
  })
})

describe("a clear's late report after a set that failed without writing", () => {
  test('is dropped as the echo of the removal, so the hook keeps its reset value', () => {
    // Fails if a synchronous write clears the awaited echo when it starts: the late report resets the hook again, and
    // the initial value factory runs once more.
    const entryKey = 'persisted_state_hook:late-removal'
    const stored: { [key: string]: string } = { [entryKey]: '{"draft":"saved"}' }
    const { listeners, onChanged } = createChangeListeners()
    const set = vi.fn((items: { [key: string]: string }) => {
      Object.assign(stored, items)
    })
    // Reports nothing during its calls. The case hands out the removal's report itself, late.
    const definition = definePersistedState('late-removal', {
      get: keys => {
        const result: { [key: string]: string } = {}

        for (const key of Array.isArray(keys) ? keys : [keys]) if (key in stored) result[key] = stored[key]

        return result
      },
      set,
      remove: keys => {
        for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key]
      },
      onChanged,
    })
    const initialValue = vi.fn(() => ({ draft: '' }))
    const { result } = renderHook(() => usePersistedState(definition, 'draft', initialValue))

    act(() => {
      clearPersistedState(definition)
    })

    const reset = result.current[0]
    const factoryCalls = initialValue.mock.calls.length

    set.mockImplementationOnce(() => {
      throw new Error('set failed')
    })
    act(() => {
      expect(catchThrown(() => result.current[1]({ draft: 'unsaved' }))).toBeInstanceOf(Error)
    })
    act(() => {
      for (const listener of [...listeners]) listener({ [entryKey]: { oldValue: '{"draft":"saved"}' } })
    })

    expect(initialValue).toHaveBeenCalledTimes(factoryCalls)
    expect(result.current[0]).toBe(reset)
  })
})

test('a storage that reports a set before it stores it leaves the hook on the set', () => {
  const { listeners, onChanged } = createChangeListeners()
  const { fakeStorage, set, stored } = createFakeSyncStorage({ 'persisted_state_hook:early-report': '{"a":5}' })
  const definition = definePersistedState('early-report', { ...fakeStorage, onChanged })
  const { result } = renderHook(() => usePersistedState(definition, 'a', 0))

  set.mockImplementationOnce(items => {
    for (const [key, newValue] of Object.entries(items))
      for (const listener of listeners) listener({ [key]: { newValue } })

    Object.assign(stored, items)
  })
  act(() => result.current[1](6))

  expect(result.current[0]).toBe(6)
})

describe('a report that is older than what the storage holds', () => {
  test.each([
    ['a value', { reported: '{"a":5,"b":5}', shown: { a: 6, b: 5 } }],
    ['a removal', { reported: undefined, shown: { a: 6, b: 0 } }],
  ])('leaves the hook on its newer set, when it is of %s', (_name, { reported, shown }) => {
    const entryKey = 'persisted_state_hook:late-report'
    const { listeners, onChanged } = createChangeListeners()
    // This storage reports nothing itself. The case hands out the report.
    const { fakeStorage, stored } = createFakeSyncStorage({ [entryKey]: '{"a":5,"b":5}' })
    const definition = definePersistedState('late-report', { ...fakeStorage, onChanged })
    const hookA = renderHook(() => usePersistedState(definition, 'a', 0))
    const hookB = renderHook(() => usePersistedState(definition, 'b', 0))

    // Another writer removed the entry, or stored it again, just before the set.
    if (reported === undefined) delete stored[entryKey]

    act(() => hookA.result.current[1](6))
    act(() => {
      for (const listener of listeners) listener({ [entryKey]: { newValue: reported } })
    })

    expect({ a: hookA.result.current[0], b: hookB.result.current[0] }).toEqual(shown)
  })

  test.each([
    ['a value and then undefined', [5, undefined]],
    ['undefined, a value and undefined again', [undefined, 6, undefined]],
  ])('keeps undefined, when a storage listener sets %s', (_name, values) => {
    const definition = definePersistedState('late-undefined', storage)
    const { result } = renderHook(() => usePersistedState<number | undefined>(definition, 'a', 0))
    const setAll = (): void => {
      storage.onChanged.removeListener(setAll)
      for (const value of values) result.current[1](value)
    }

    storage.onChanged.addListener(setAll)
    onTestFinished(() => storage.onChanged.removeListener(setAll))

    act(() => result.current[1](7))

    expect(localStorage.getItem('persisted_state_hook:late-undefined')).toBe('{}')
    expect(result.current[0]).toBeUndefined()
  })
})

// Each definition's feed listens to the whole storage, so it must pass over another entry's change.
describe('a change to another entry of the same storage', () => {
  test("leaves the hook alone and does not fail the other definition's write", () => {
    const first = definePersistedState('feed_first', storage)
    const second = definePersistedState('feed_second', storage)
    const firstHook = renderHook(() => usePersistedState(first, 'k', 'initial'))
    const secondHook = renderHook(() => usePersistedState(second, 'k', 'initial'))

    act(() => {
      secondHook.result.current[1]('second')
    })

    expect(firstHook.result.current[0]).toBe('initial')
    expect(secondHook.result.current[0]).toBe('second')
  })
})

describe('a clear in another tab', () => {
  const definition = definePersistedState('cross_tab', storage)

  // The HTML Standard broadcasts `clear()` with a null key, oldValue and newValue.
  function dispatchClearEvent(): void {
    globalThis.dispatchEvent(
      new StorageEvent('storage', { key: null, oldValue: null, newValue: null, storageArea: localStorage }),
    )
  }

  function dispatchClearFromAnotherTab(): void {
    localStorage.clear()
    dispatchClearEvent()
  }

  test('resets the hook to its initial value', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'draft', 'initial'))

    act(() => {
      result.current[1]('edited')
    })

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(result.current[0]).toBe('initial')
  })

  // StrictMode runs the effect's cleanup and setup again after the mount read, and a
  // key change reads in render before the effect resubscribes. Either way the last
  // listener leaves for a moment, so what the adapter knows must outlive that.
  // Seeded rather than written through the hook: a write would teach the adapter the
  // key again after the effect's second setup, and hide a loss at the first cleanup.
  test('resets a hook under StrictMode, whose effect unsubscribes and subscribes again', () => {
    localStorage.setItem('persisted_state_hook:cross_tab', JSON.stringify({ draft: 'stored' }))

    const { result } = renderHook(() => usePersistedState(definition, 'draft', 'initial'), { reactStrictMode: true })

    expect(result.current[0]).toBe('stored')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(result.current[0]).toBe('initial')
  })

  test('resets a hook after its key changed', () => {
    localStorage.setItem('persisted_state_hook:cross_tab', JSON.stringify({ second: 'stored' }))

    const { result, rerender } = renderHook(({ itemKey }) => usePersistedState(definition, itemKey, 'initial'), {
      initialProps: { itemKey: 'first' },
    })

    rerender({ itemKey: 'second' })

    expect(result.current[0]).toBe('stored')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(result.current[0]).toBe('initial')
  })

  // The event is a queued task, so code here can find the entry absent before the event arrives.
  test.each([
    {
      reader: 'another hook of the definition mounts',
      read: () => void renderHook(() => usePersistedState(definition, 'other', 'initial')),
    },
    { reader: 'this tab clears too', read: () => act(() => clearPersistedState(definition)) },
  ])('resets the hook when $reader before the event', ({ read }) => {
    localStorage.setItem('persisted_state_hook:cross_tab', JSON.stringify({ draft: 'stored' }))

    const { result } = renderHook(() => usePersistedState(definition, 'draft', 'initial'))

    localStorage.clear()
    read()
    act(dispatchClearEvent)

    expect(result.current[0]).toBe('initial')

    act(() => {
      result.current[1](draft => `${draft}!`)
    })

    expect(localStorage.getItem('persisted_state_hook:cross_tab')).toBe(JSON.stringify({ draft: 'initial!' }))
  })

  // The hook finds the entry without its key when it subscribes, and nothing was removed.
  test('leaves a hook on its initial value alone when it mounts beside a key of another hook', () => {
    const initialValue = vi.fn(() => ({ draft: 'initial' }))

    localStorage.setItem('persisted_state_hook:cross_tab', JSON.stringify({ other: 1 }))
    renderHook(() => usePersistedState(definition, 'draft', initialValue))

    expect(initialValue).toHaveBeenCalledTimes(1)
  })

  test('leaves a hook alone when its entry held nothing', () => {
    const initialValue = vi.fn(() => 'initial')
    // The adapter remembers the entry the tests above wrote, so this one needs an entry of its own.
    const untouched = definePersistedState('cross_tab_untouched', storage)

    renderHook(() => usePersistedState(untouched, 'draft', initialValue))

    const callsBeforeClear = initialValue.mock.calls.length

    localStorage.setItem('another_library', 'value')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBeforeClear)
  })
})

const rewrittenDefinition = definePersistedState('rewritten', storage)
const useUser = () => usePersistedState<string | undefined>(rewrittenDefinition, 'user', 'guest')

type SetUser = ReturnType<typeof useUser>[1]

/** Hands its setter to `box`, so the test can call it while the tree is hidden. */
const UserView = ({ box }: { box: { setUser: SetUser } }) => {
  const [user, setUser] = useUser()

  box.setUser = setUser

  return <span data-testid="value">{String(user)}</span>
}

describe('an entry that changed before the hook learned of it', () => {
  const entryKey = 'persisted_state_hook:rewritten'
  const entryWithoutUser = JSON.stringify({ theme: 'dark' })

  function removeAndRewrite(): void {
    localStorage.removeItem(entryKey)
    localStorage.setItem(entryKey, entryWithoutUser)
  }

  beforeEach(() => {
    localStorage.setItem(entryKey, JSON.stringify({ user: 'ann' }))
  })

  // `key: null` is the event of `localStorage.clear()`.
  test.each([
    { event: 'removal', key: entryKey },
    { event: 'clear', key: null },
  ])('resets the hook when the $event event arrives after the new entry', ({ key }) => {
    const { result } = renderHook(useUser)

    act(() => {
      removeAndRewrite()
      globalThis.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }))
    })

    expect(result.current[0]).toBe('guest')

    act(() => {
      result.current[1](user => `${user}!`)
    })

    expect(JSON.parse(localStorage.getItem(entryKey) as string)).toEqual({ theme: 'dark', user: 'guest!' })
  })

  test('keeps a value this tab wrote after the removal and before its event', () => {
    const { result } = renderHook(useUser)

    act(() => {
      localStorage.removeItem(entryKey)
      result.current[1]('bob')
      globalThis.dispatchEvent(new StorageEvent('storage', { key: entryKey, storageArea: localStorage }))
    })

    expect(result.current[0]).toBe('bob')
  })

  test.each<{ outcome: string; whileHidden: (setUser: SetUser) => void; shown: string }>([
    { outcome: 'resets a value read from storage', whileHidden: removeAndRewrite, shown: 'guest' },
    {
      outcome: 'resets a value set before the removal',
      whileHidden: setUser => {
        setUser('bob')
        removeAndRewrite()
      },
      shown: 'guest',
    },
    {
      outcome: 'keeps a value set after the removal',
      whileHidden: setUser => {
        removeAndRewrite()
        setUser('bob')
      },
      shown: 'bob',
    },
    // JSON omits `undefined`, so the entry lacks the key though nothing removed it.
    { outcome: 'keeps a set `undefined`', whileHidden: setUser => setUser(undefined), shown: 'undefined' },
    {
      outcome: 'keeps its value when the entry does not parse',
      whileHidden: () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        localStorage.setItem(entryKey, '{broken')
      },
      shown: 'ann',
    },
  ])('$outcome, once <Activity> shows the hook again', ({ whileHidden, shown }) => {
    const box: { setUser: SetUser } = { setUser: () => undefined }
    const rerenderIn = renderUnderActivity(() => <UserView box={box} />, 'visible')

    rerenderIn('hidden')
    act(() => whileHidden(box.setUser))
    rerenderIn('visible')

    expect(screen.getByTestId('value').textContent).toBe(shown)
  })

  test.each([
    { origin: 'read from storage', isSet: false },
    { origin: 'set in a layout effect', isSet: true },
  ])('resets a value $origin when the removal falls between the render and the subscription', ({ isSet }) => {
    const { result } = renderHook(() => {
      const state = useUser()

      // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, before the hook subscribes.
      useLayoutEffect(() => {
        if (isSet) state[1]('bob')

        removeAndRewrite()
      }, [])

      return state
    })

    expect(result.current[0]).toBe('guest')
  })
})

describe('a listener that writes while a change is delivered', () => {
  const definition = definePersistedState('writer', storage)
  const entryKey = 'persisted_state_hook:writer'
  const replacement = JSON.stringify({ a: 'replacement' })

  // The adapter is a module-level singleton, so `finally` removes the writer even when the render or the trigger
  // throws. The writer's own rewrite never matches `shouldRewrite`, so it writes once.
  function renderAfterWriter(
    shouldRewrite: (change: StorageChange) => boolean,
    trigger: () => void,
  ): { shown: string; stored: string | null } {
    const writer = (changes: { [key: string]: StorageChange }): void => {
      const change = changes[entryKey]

      if (!change || !shouldRewrite(change)) return

      storage.set({ [entryKey]: replacement })
    }

    storage.onChanged.addListener(writer)

    try {
      // The hook mounts after the writer, yet the notifier reaches the hook first. The writer's change waits in the
      // queue and reaches the hook after the hook has taken the delivered change.
      const { result } = renderHook(() => usePersistedState(definition, 'a', 'initial'))

      act(trigger)

      return { shown: result.current[0], stored: localStorage.getItem(entryKey) }
    } finally {
      storage.onChanged.removeListener(writer)
    }
  }

  test("delivers the writer's queued replacement to a hook, when the change is a removal", () => {
    localStorage.setItem(entryKey, JSON.stringify({ a: 'stored' }))

    const { shown, stored } = renderAfterWriter(
      change => change.newValue === null,
      () => storage.remove(entryKey),
    )

    expect(stored).toBe(replacement)
    expect(shown).toBe('replacement')
  })

  test("delivers the writer's queued replacement to a hook, when the change is an update", () => {
    const updated = JSON.stringify({ a: 'updated' })

    localStorage.setItem(entryKey, JSON.stringify({ a: 'stored' }))

    const { shown, stored } = renderAfterWriter(
      change => change.newValue === updated,
      () => storage.set({ [entryKey]: updated }),
    )

    expect(stored).toBe(replacement)
    expect(shown).toBe('replacement')
  })

  test('starts the updater of a listener subscribed before the hook from the change being delivered', () => {
    const countEntryKey = 'persisted_state_hook:writerCount'
    const countDefinition = definePersistedState('writerCount', storage)
    const fiveEntry = JSON.stringify({ count: 5 })
    let setCount: (update: (previous: number) => number) => void = () => undefined
    const incrementOnFive = (changes: { [key: string]: StorageChange }): void => {
      if (changes[countEntryKey]?.newValue === fiveEntry) setCount(previous => previous + 1)
    }

    localStorage.setItem(countEntryKey, JSON.stringify({ count: 1 }))
    storage.onChanged.addListener(incrementOnFive)

    try {
      const { result } = renderHook(() => {
        const state = usePersistedState(countDefinition, 'count', 0)

        setCount = state[1]

        return state
      })

      expect(result.current[0]).toBe(1)

      act(() => storage.set({ [countEntryKey]: fiveEntry }))

      expect(localStorage.getItem(countEntryKey)).toBe(JSON.stringify({ count: 6 }))
      expect(result.current[0]).toBe(6)
    } finally {
      storage.onChanged.removeListener(incrementOnFive)
    }
  })

  test("makes a clear inside the listener throw what the definition's hooks throw while they reset", () => {
    const clearEntryKey = 'persisted_state_hook:writerClear'
    const clearDefinition = definePersistedState('writerClear', storage)
    const resetError = new Error('reset failed')
    let shouldThrow = false
    const initialValue = (): number => {
      if (shouldThrow) throw resetError

      return 0
    }
    let clearError: unknown
    const clearOnWrite = (changes: { [key: string]: StorageChange }): void => {
      const isRemoval = changes[clearEntryKey]?.newValue === undefined || changes[clearEntryKey]?.newValue === null

      if (isRemoval) return

      shouldThrow = true
      clearError = catchThrown(() => clearPersistedState(clearDefinition))
    }

    storage.onChanged.addListener(clearOnWrite)

    try {
      const { result } = renderHook(() => usePersistedState(clearDefinition, 'count', initialValue))
      let setError: unknown

      act(() => {
        setError = catchThrown(() => result.current[1](1))
      })

      // The definition hands the removal to its hooks at once, so the clear throws the reset error. The listener
      // catches it, so the set that started the delivery throws nothing.
      expect(clearError).toBe(resetError)
      expect(setError).toBeUndefined()
      expect(localStorage.getItem(clearEntryKey)).toBeNull()
    } finally {
      storage.onChanged.removeListener(clearOnWrite)
    }
  })
})
