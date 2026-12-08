import { clearPersistedState, definePersistedState, usePersistedState } from '../../../src'
import storage from '../../../src/storages/local-storage'
import sessionStorageAdapter from '../../../src/storages/session-storage'
import React, { useLayoutEffect } from 'react'
import { renderHook, render, act, screen } from '@testing-library/react'
import type { PersistedStateDefinition } from '../../../src/@types/hook'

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
})

describe('a clear in another tab', () => {
  const definition = definePersistedState('cross_tab', storage)

  // The HTML Standard broadcasts `clear()` with a null key, oldValue and newValue.
  // jsdom rejects the mock storage as a constructor argument, so the area is attached afterwards.
  function dispatchClearFromAnotherTab(): void {
    localStorage.clear()

    const event = new StorageEvent('storage', { key: null, oldValue: null, newValue: null })

    Object.defineProperty(event, 'storageArea', { value: localStorage })

    globalThis.dispatchEvent(event)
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

  // Nobody listened while another tab removed the entry, so no event told the
  // adapter. A hook reads its entry on mount, before it subscribes, and that read
  // is what corrects the adapter.
  test('leaves alone a hook whose entry was removed while nothing listened', () => {
    const { result, unmount } = renderHook(() => usePersistedState(definition, 'draft', 'initial'))

    act(() => {
      result.current[1]('edited')
    })

    unmount()
    localStorage.removeItem('persisted_state_hook:cross_tab')

    const initialValue = vi.fn(() => 'initial')

    renderHook(() => usePersistedState(definition, 'draft', initialValue))

    const callsBeforeClear = initialValue.mock.calls.length

    localStorage.setItem('another_library', 'value')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBeforeClear)
  })

  test('leaves a hook alone when its entry held nothing', () => {
    const initialValue = vi.fn(() => 'initial')

    renderHook(() => usePersistedState(definition, 'untouched', initialValue))

    const callsBeforeClear = initialValue.mock.calls.length

    localStorage.setItem('another_library', 'value')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBeforeClear)
  })
})

describe('a change from another tab after another hook unmounts', () => {
  const leaving = definePersistedState('leaving', storage)
  const staying = definePersistedState('staying', storage)
  const onSession = definePersistedState('onSession', sessionStorageAdapter)

  // The event is dispatched by the area it came from, as a browser does, so a route that listens to another area
  // ignores it. jsdom rejects the mock storage as a constructor argument, so the area is attached afterwards.
  function dispatchFromAnotherTab(area: globalThis.Storage, entryKey: string, newValue: string): void {
    const event = new StorageEvent('storage', { key: entryKey, oldValue: null, newValue })

    Object.defineProperty(event, 'storageArea', { value: area })

    globalThis.dispatchEvent(event)
  }

  test('still reaches a hook on the same adapter', () => {
    const gone = renderHook(() => usePersistedState(leaving, 'count', 0))
    const { result } = renderHook(() => usePersistedState(staying, 'count', 0))

    gone.unmount()

    act(() => {
      dispatchFromAnotherTab(localStorage, 'persisted_state_hook:staying', JSON.stringify({ count: 5 }))
    })

    expect(result.current[0]).toBe(5)
  })

  // The adapters share one DOM subscription, which only the last adapter to leave may release.
  test('still reaches a hook on another adapter', () => {
    const gone = renderHook(() => usePersistedState(leaving, 'count', 0))
    const { result } = renderHook(() => usePersistedState(onSession, 'count', 0))

    gone.unmount()

    act(() => {
      dispatchFromAnotherTab(sessionStorage, 'persisted_state_hook:onSession', JSON.stringify({ count: 5 }))
    })

    expect(result.current[0]).toBe(5)
  })
})
