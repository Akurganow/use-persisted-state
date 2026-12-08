import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '../../../src'
import { local as storage } from '../../../src/storages/browser-storage'
import { renderHook, act, waitFor } from '@testing-library/react'
import type { AsyncStorage } from '../../../src/@types/storage'
import { flushPendingWork } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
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

describe('a plain value set while an updater waits for storage', () => {
  test('is shown and stored, as the value set last', async () => {
    // Fails if the waiting update applies at its turn while later sets apply at once: 11 shown, 7 stored.
    const { holdReads, releaseReads, readEntry, definition } = setupAsync({ a: 10 }, { ownChanges: 'unreported' })

    holdReads()

    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const writes = [
      startWrite(() => hook.result.current[1](previous => previous + 1)),
      startWrite(() => hook.result.current[1](7)),
    ]

    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 7 })
    expect(hook.result.current[0]).toBe(7)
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

describe("updaters given before the load, queued around a sibling hook's sets", () => {
  test('each start from what storage holds at their turn, so the sets apply in call order', async () => {
    const { heldRead, holdReads, releaseReads, readEntry, definition } = setupAsync(
      { a: 10 },
      { ownChanges: 'unreported' },
    )

    holdReads()

    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const sibling = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const load = heldRead(0)
    const firstUpdater = vi.fn((previous: number) => previous + 1)
    const secondUpdater = vi.fn((previous: number) => previous + 1)
    const writes = [
      startWrite(() => sibling.result.current[1](20)),
      startWrite(() => hook.result.current[1](firstUpdater)),
      startWrite(() => sibling.result.current[1](30)),
      startWrite(() => hook.result.current[1](secondUpdater)),
    ]

    // The load applies its read before any of those turns come.
    await act(async () => {
      load.release()
    })

    expect(hook.result.current[0]).toBe(10)

    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(firstUpdater).toHaveBeenCalledWith(20)
    expect(secondUpdater).toHaveBeenCalledWith(30)
    expect(readEntry()).toEqual({ a: 31 })
    expect(hook.result.current[0]).toBe(31)
  })
})

describe('an updater queued behind one that waits for storage', () => {
  test('starts from what storage holds, not from a value the earlier one failed to write', async () => {
    // The `1` holds the mount's load, so the record has taken nothing and both updaters wait.
    const { releaseReads, set, readEntry, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    set.mockRejectedValueOnce(new Error('quota exceeded'))

    let firstWrite: Promise<unknown> = Promise.resolve()
    let secondWrite: Promise<void> | void

    act(() => {
      firstWrite = Promise.resolve(hook.result.current[1](previous => previous + 1)).catch((err: unknown) => err)
      secondWrite = hook.result.current[1](previous => previous + 1)
    })

    await act(async () => {
      await firstWrite
      await secondWrite
    })

    expect(await firstWrite).toBeInstanceOf(Error)
    expect(readEntry()).toEqual({ a: 11 })
    expect(hook.result.current[0]).toBe(11)

    await act(async () => {
      releaseReads()
    })

    expect(hook.result.current[0]).toBe(11)
  })
})
