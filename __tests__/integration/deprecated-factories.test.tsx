import React from 'react'
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react'

import createDefaultPersistedState, { createAsyncPersistedState, createPersistedState } from '../../src'
import type { AsyncStorage, Storage, StorageChangeListener } from '../../src'

import storage from '../../src/storages/local-storage'
import { local as asyncStorage } from '../../src/storages/browser-storage'
import { countRenders, createCountingStorage, LOOP_GUARD, settle } from '../helpers/render-loop'

const [useDeprecatedSyncState, clearSync] = createDefaultPersistedState('test', storage)
const [useDeprecatedAsyncState, clearAsync] = createDefaultPersistedState('test', asyncStorage)

interface CountProps {
  initialValue: number
  testId: string
}

const Counter = ({ initialValue, testId }: CountProps) => {
  const [count] = useDeprecatedSyncState('count', initialValue)

  return <span data-testid={testId}>{count}</span>
}
const IncrementButton = ({ initialValue, testId }: CountProps) => {
  const [, setCount] = useDeprecatedSyncState('count', initialValue)

  return (
    <button type="button" onClick={() => setCount(prev => prev + 1)} data-testid={testId}>
      Test Button
    </button>
  )
}
const SetButton = ({ initialValue, testId, value }: CountProps & { value: number }) => {
  const [, setCount] = useDeprecatedSyncState('count', initialValue)

  return (
    <button type="button" onClick={() => setCount(value)} data-testid={testId}>
      Test Button
    </button>
  )
}
const ClearButton = ({ testId }: { testId: string }) => (
  <button type="button" onClick={() => clearSync()} data-testid={testId}>
    Clear Button
  </button>
)

describe('Integration Tests', () => {
  test('should create async hook if provided async storage', async function () {
    const { result } = renderHook(() => useDeprecatedAsyncState('foo', 'bar'))
    const [, setValue] = result.current

    await act(() => expect(setValue('baz')).resolves.toBeUndefined())

    await act(() => expect(clearAsync()).resolves.toBeUndefined())
  })

  test('should remove the entry of an async storage on clear', async () => {
    const { result } = renderHook(() => useDeprecatedAsyncState('foo', 'bar'))

    await act(() => result.current[1]('baz'))
    await act(() => clearAsync())

    expect(await asyncStorage.get('persisted_state_hook:test')).toEqual({})
  })

  test('Component should rerender from change to local storage', () => {
    const initialValue = 0
    const testComponentId = 'test_count_component'
    const testButtonId = 'test_count_button'

    const testButton = render(<IncrementButton initialValue={initialValue} testId={testButtonId} />)
    const testComponent = render(<Counter initialValue={initialValue} testId={testComponentId} />)

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue))

    act(() => fireEvent.click(testButton.getByTestId(testButtonId)))

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue + 1))
  })

  test('Component should render with persisted state', () => {
    const initialValue = 0
    const testComponentId = 'test_count_component'
    const testButtonId = 'test_count_button'

    const testButton = render(<IncrementButton initialValue={initialValue} testId={testButtonId} />)

    act(() => fireEvent.click(testButton.getByTestId(testButtonId)))

    const testComponent = render(<Counter initialValue={initialValue} testId={testComponentId} />)

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue + 1))
  })

  test('Should clear persisted state', () => {
    const initialValue = 0
    const testComponentId = 'test_count_component'
    const testButtonId = 'test_count_button'
    const clearButtonId = 'test_clear_button'

    const testButton = render(<IncrementButton initialValue={initialValue} testId={testButtonId} />)
    const clearButton = render(<ClearButton testId={clearButtonId} />)
    const testComponent = render(<Counter initialValue={initialValue} testId={testComponentId} />)

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue))

    act(() => fireEvent.click(testButton.getByTestId(testButtonId)))

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue + 1))

    act(() => fireEvent.click(clearButton.getByTestId(clearButtonId)))

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue))
  })

  test('Should change state when set initial value', () => {
    const initialValue = 0
    const testComponentId = 'test_count_component'
    const testButtonId = 'test_count_button'
    const testInitialButtonId = 'test_count_initial_button'

    const testButton = render(<SetButton initialValue={initialValue} testId={testButtonId} value={initialValue + 1} />)
    const testInitialButton = render(
      <SetButton initialValue={initialValue} testId={testInitialButtonId} value={initialValue} />,
    )
    const testComponent = render(<Counter initialValue={initialValue} testId={testComponentId} />)

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue))

    act(() => fireEvent.click(testButton.getByTestId(testButtonId)))

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue + 1))

    act(() => fireEvent.click(testInitialButton.getByTestId(testInitialButtonId)))

    expect(testComponent.getByTestId(testComponentId).textContent).toBe(String(initialValue))
  })
})

describe('an asynchronous hook whose definition is created during render', () => {
  test('createAsyncPersistedState called in the component body loads once and settles', async () => {
    const { storage: countingStorage, reads } = createCountingStorage()
    const renders = countRenders()
    const { result } = renderHook(() => {
      renders.render()
      const [useBodyState] = createAsyncPersistedState('x', countingStorage)

      return useBodyState('k', { a: 0 })
    })

    await waitFor(() => expect(result.current[0]).toEqual({ a: 1 }))
    await settle()

    expect(renders.count()).toBe(2)
    expect(reads()).toBe(1)
  })
})

describe('a deprecated factory called with a storage built during render', () => {
  const entry = 'persisted_state_hook:x'
  const noListeners = { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false }

  // A new object on every call, which holds `{ k: 5 }`. `get` is declared `async` in the asynchronous one.
  const buildSyncStorage = (): Storage => ({
    get: () => ({ [entry]: JSON.stringify({ k: 5 }) }),
    set: () => undefined,
    remove: () => undefined,
    onChanged: noListeners,
  })
  const buildAsyncStorage = (): AsyncStorage => ({
    get: async () => ({ [entry]: JSON.stringify({ k: 5 }) }),
    set: async () => undefined,
    remove: async () => undefined,
    onChanged: noListeners,
  })

  test.each([
    {
      label: 'createPersistedState',
      useBodyState: (): number => {
        const [useState] = createPersistedState('x', buildSyncStorage())

        return useState('k', 0)[0]
      },
    },
    {
      label: 'createAsyncPersistedState',
      useBodyState: (): number => {
        const [useState] = createAsyncPersistedState('x', buildAsyncStorage())

        return useState('k', 0)[0]
      },
    },
  ])('$label settles after a rerender and shows the stored value', async ({ useBodyState }) => {
    const renders = countRenders()
    const { result, rerender } = renderHook(() => {
      renders.render()

      return useBodyState()
    })

    rerender()

    await waitFor(() => expect(result.current).toBe(5))
    await settle()

    expect(renders.count()).toBeLessThan(LOOP_GUARD)
  })
})

describe('a deprecated factory called during render with a new name', () => {
  const firstEntry = 'persisted_state_hook:first'
  const secondEntry = 'persisted_state_hook:second'
  const storeBothEntries = (): { [entry: string]: string } => ({
    [firstEntry]: JSON.stringify({ k: 'first stored' }),
    [secondEntry]: JSON.stringify({ k: 'second stored' }),
  })

  test('createPersistedState shows the entry of the new name in every render with that name', () => {
    const stored = storeBothEntries()
    const syncStorage: Storage = {
      get: () => ({ ...stored }),
      set: () => undefined,
      remove: () => undefined,
      onChanged: { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false },
    }
    const shownWithSecondName: string[] = []
    const { rerender } = renderHook(
      ({ name }) => {
        const [useBodyState] = createPersistedState(name, syncStorage)
        const [value] = useBodyState('k', 'initial')

        if (name === 'second') shownWithSecondName.push(value)
      },
      { initialProps: { name: 'first' } },
    )

    rerender({ name: 'second' })

    expect(new Set(shownWithSecondName)).toEqual(new Set(['second stored']))
  })

  test('createAsyncPersistedState makes its hook show and follow the entry of the new name', async () => {
    const stored = storeBothEntries()
    const listeners = new Set<StorageChangeListener>()
    const asyncReportingStorage: AsyncStorage = {
      get: async () => ({ ...stored }),
      set: async () => undefined,
      remove: async () => undefined,
      onChanged: {
        addListener: listener => {
          listeners.add(listener)
        },
        removeListener: listener => {
          listeners.delete(listener)
        },
        hasListener: listener => listeners.has(listener),
      },
    }
    // Reports the write, as a backend reports a write of another context.
    const writeOutside = (entry: string, value: string): void => {
      const oldValue = stored[entry]

      stored[entry] = JSON.stringify({ k: value })
      for (const listener of [...listeners]) listener({ [entry]: { oldValue, newValue: stored[entry] } })
    }
    const { result, rerender } = renderHook(
      ({ name }) => {
        const [useBodyState] = createAsyncPersistedState(name, asyncReportingStorage)

        return useBodyState('k', 'initial')[0]
      },
      { initialProps: { name: 'first' } },
    )

    await waitFor(() => expect(result.current).toBe('first stored'))

    rerender({ name: 'second' })

    await waitFor(() => expect(result.current).toBe('second stored'))

    act(() => writeOutside(firstEntry, 'first changed'))
    await settle()

    expect(result.current).toBe('second stored')

    act(() => writeOutside(secondEntry, 'second changed'))

    await waitFor(() => expect(result.current).toBe('second changed'))
  })
})

describe('createPersistedState given an asynchronous storage', () => {
  test('makes its hook throw a TypeError naming createAsyncPersistedState at the first read, and writes nothing', () => {
    const set = vi.spyOn(asyncStorage, 'set')
    const remove = vi.spyOn(asyncStorage, 'remove')
    const get = vi.spyOn(asyncStorage, 'get')
    const [useRejectedState] = createPersistedState('rejected', asyncStorage as never)

    // The named factory does not detect, so creating it reads nothing.
    expect(get).not.toHaveBeenCalled()
    expect(() => renderHook(() => useRejectedState('count', 0))).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('createAsyncPersistedState') }),
    )
    expect(set).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  test('claims a rejection of the promise its storage returned', () => {
    const rejection = Promise.reject(new Error('backend unavailable'))
    const then = vi.spyOn(rejection, 'then')
    const rejectingStorage = {
      get: () => rejection,
      set: () => undefined,
      remove: () => undefined,
      onChanged: { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false },
    }
    const [useRejectingState] = createPersistedState('rejecting', rejectingStorage as never)

    expect(() => renderHook(() => useRejectingState('count', 0))).toThrow(TypeError)
    expect(then).toHaveBeenCalledWith(undefined, expect.any(Function))
  })

  test('makes clear throw a TypeError before it removes anything when get returns a promise', () => {
    const remove = vi.fn()
    const asynchronousStorage = {
      get: () => Promise.resolve({}),
      set: () => undefined,
      remove,
      onChanged: { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false },
    }
    const [, clear] = createPersistedState('reading', asynchronousStorage as never)

    expect(clear).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('createAsyncPersistedState') }),
    )
    expect(remove).not.toHaveBeenCalled()
  })

  test('makes clear throw a TypeError and claims a rejection of the promise remove returned', () => {
    const rejection = Promise.reject(new Error('backend unavailable'))
    const then = vi.spyOn(rejection, 'then')
    const removingStorage = {
      get: () => ({}),
      set: () => undefined,
      remove: () => rejection,
      onChanged: { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false },
    }
    const [, clear] = createPersistedState('removing', removingStorage as never)

    expect(clear).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('createAsyncPersistedState') }),
    )
    expect(then).toHaveBeenCalledWith(undefined, expect.any(Function))
  })
})
