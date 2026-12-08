import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '../../../src'
import { local as storage } from '../../../src/storages/browser-storage'
import { renderHook, act, waitFor } from '@testing-library/react'
import type { AsyncStorage } from '../../../src/@types/storage'
import { flushPendingWork } from '../../helpers/render-harness'
import { setupAsync, visit } from './fixtures'

describe('hook defined correctly', () => {
  const definition = definePersistedState('test', storage)

  // Awaited, or the removal settles inside the next test and fires a change
  // event at whatever listener that test has registered by then.
  beforeEach(async () => {
    await clearPersistedState(definition)
    localStorage.clear()
  })

  test('localstorage called correctly', async () => {
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'foo', 'bar'))
    const expected = JSON.stringify({ foo: 'baz' })

    act(() => {
      result.current[1]('baz')
    })

    await waitFor(() =>
      expect(browser.storage.local.set).toHaveBeenLastCalledWith({ 'persisted_state_hook:test': expected }),
    )
  })
})

describe('functional updates', () => {
  test('persists every functional update queued in one batch', async () => {
    const { readEntry, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'count', 0))

    await act(async () => {
      const first = result.current[1](previous => previous + 1)
      const second = result.current[1](previous => previous + 1)

      await Promise.all([first, second])
    })

    expect(result.current[0]).toBe(2)
    expect(readEntry()).toEqual({ count: 2 })
  })
})

describe('setter identity', () => {
  test('survives a write made through it', async () => {
    const { definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'written', 'initial'))
    const setterBeforeWrite = result.current[1]

    await act(async () => {
      await result.current[1]('written value')
    })

    // The write has to have happened, or the identity below holds for the wrong
    // reason.
    expect(result.current[0]).toBe('written value')

    // Resolving updates against the state instead of the ref would put it in the
    // dependencies, and every write would hand consumers a new setter.
    expect(result.current[1]).toBe(setterBeforeWrite)
  })
})

describe('concurrent writers on one factory', () => {
  const entryKey = 'persisted_state_hook:concurrent'

  // An in-memory AsyncStorage supplied through the same extension point consumers use. Its
  // promises resolve immediately: no artificial delay is needed, because awaiting at all is
  // enough to let a second writer read before the first one has written.
  function createMemoryStorage() {
    const entries = new Map<string, string>()

    const memoryStorage: AsyncStorage = {
      get: async keys => {
        const key = Array.isArray(keys) ? keys[0] : keys
        const value = entries.get(key)

        return value === undefined ? {} : { [key]: value }
      },
      set: async items => {
        for (const [key, value] of Object.entries(items)) entries.set(key, value)
      },
      remove: async keys => {
        for (const key of Array.isArray(keys) ? keys : [keys]) entries.delete(key)
      },
      onChanged: {
        addListener: () => undefined,
        removeListener: () => undefined,
        hasListener: () => false,
      },
    }

    return { storage: memoryStorage, readEntry: () => entries.get(entryKey) }
  }

  test('should keep both keys when two hooks write at the same time', async () => {
    const memory = createMemoryStorage()
    const definition = definePersistedState('concurrent', memory.storage)

    const alpha = renderHook(() => useAsyncPersistedState<string>(definition, 'alpha', 'initial'))
    const beta = renderHook(() => useAsyncPersistedState<string>(definition, 'beta', 'initial'))

    await act(async () => {
      // Started together on purpose: the setter reads the entry, awaits, then writes it back
      // whole, so a second writer entering that window carries a snapshot taken before the
      // first one landed.
      await Promise.all([alpha.result.current[1]('one'), beta.result.current[1]('two')])
    })

    // Both keys belong to the same entry and neither writer knows about the other. How the
    // overlap is avoided is open; that no committed write disappears is not.
    expect(JSON.parse(memory.readEntry() ?? '{}')).toEqual({ alpha: 'one', beta: 'two' })
  })
})

describe('a function held as the value', () => {
  test('stays the shown value once a load finds nothing stored', async () => {
    const { definition } = setupAsync(undefined, { ownChanges: 'unreported' })
    const hook = renderHook(() => useAsyncPersistedState<unknown>(definition, 'f', () => () => 7))

    await flushPendingWork()

    expect(typeof hook.result.current[0]).toBe('function')
  })

  test.each([
    ['waits for the load', 'functionWaiting'],
    ['is given to a setter kept for a key the hook has left', 'functionKept'],
  ])('is the base of an updater that %s, not called', async (_, scenario) => {
    const { readEntry, definition } = setupAsync(undefined, { ownChanges: 'unreported' })
    const hook = renderHook(({ itemKey }) => useAsyncPersistedState<unknown>(definition, itemKey, () => () => 7), {
      initialProps: { itemKey: 'f' },
    })
    const setter = hook.result.current[1]

    if (scenario === 'functionKept') {
      await flushPendingWork()
      await visit(hook, 'g')
    }

    await act(async () => {
      await setter((previous: unknown) => typeof previous)
    })

    expect(readEntry()).toEqual({ f: 'function' })
  })
})
