import { createAsyncPersistedState } from '../src'
import { local as storage } from '../src/storages/browser-storage'
import React, {
  Profiler,
  type ReactNode,
  Suspense,
  memo,
  startTransition,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react'
import { createRoot } from 'react-dom/client'
import { renderHook, cleanup, act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AsyncStorage, StorageChange, StorageChangeListener } from '../src/@types/storage'
import type { UsePersistedState } from '../src/@types/hook'

const [usePersistedState, clear] = createAsyncPersistedState('test', storage)

type DeferredResolve = () => void

/**
 * An `AsyncStorage` backed by a plain object, so the async hook can be driven
 * without depending on how the extension mock schedules its promises.
 * `deferredReads` holds back that many leading `get` calls until `releaseReads`
 * is called, which is how a slow backend is reproduced. Deferring only the
 * leading reads keeps the setter's own read fast, so a late load cannot be
 * masked by the change event the setter's write emits. `stored` is the backing
 * object itself, so a case can read what actually reached storage.
 *
 * `ownChanges` says how the fake reports the changes its own `set` and `remove`
 * make. `'immediate'` reports them inside the call. `'queued'` holds every report,
 * its own and `writeExternally`'s alike, until `deliverChanges` hands them out in
 * the order they happened, which is how an extension backend can deliver them
 * after the write has already settled. `'unreported'` never reports them, as a
 * backend that announces only other writers' changes does. `writeExternally`
 * stands for another tab writing the same backend. `holdWrites` keeps every
 * later `set` from landing until `releaseWrites`, so a case can act while one of
 * the hook's own writes is still pending. `holdReads` holds back every later
 * `get` as well, and `releaseReads(count)` lets the oldest held reads settle a
 * few at a time; `releaseReads()` stops holding and lets all of them settle.
 * `releaseRead(index)` settles one held read out of order, and
 * `pendingReadCount` says how many are held.
 */
function createFakeAsyncStorage(
  entries: { [key: string]: string } = {},
  deferredReads = 0,
  ownChanges: 'immediate' | 'queued' | 'unreported' = 'immediate',
) {
  const stored: { [key: string]: string } = { ...entries }
  const listeners = new Set<StorageChangeListener>()
  const pendingReads: DeferredResolve[] = []
  const queuedChanges: { [key: string]: StorageChange }[] = []
  const heldWrites: DeferredResolve[] = []
  let isHoldingWrites = false
  let isHoldingReads = false
  let readCount = 0

  const dispatch = (changes: { [key: string]: StorageChange }): void => {
    for (const listener of [...listeners]) {
      listener(changes)
    }
  }
  const report = (changes: { [key: string]: StorageChange }): void => {
    if (ownChanges === 'queued') {
      queuedChanges.push(changes)

      return
    }

    dispatch(changes)
  }
  const fire = (changes: { [key: string]: StorageChange }): void => {
    if (ownChanges === 'unreported') return

    report(changes)
  }
  const applyItems = (items: { [key: string]: string }): { [key: string]: StorageChange } => {
    const changes: { [key: string]: StorageChange } = {}

    for (const [key, value] of Object.entries(items)) {
      changes[key] = { oldValue: stored[key] ?? null, newValue: value }
      stored[key] = value
    }

    return changes
  }
  const toKeyList = (keys: string | string[]): string[] => (Array.isArray(keys) ? keys : [keys])
  const get = jest.fn(async (keys: string | string[]) => {
    const result: { [key: string]: string } = {}

    for (const key of toKeyList(keys)) {
      if (key in stored) result[key] = stored[key]
    }

    readCount += 1

    // A slow backend settles with what it read when the call was made, not with
    // whatever the storage holds by the time the promise resolves.
    if (readCount <= deferredReads || isHoldingReads) {
      await new Promise<void>(resolve => {
        pendingReads.push(resolve)
      })
    }

    return result
  })
  const set = jest.fn(async (items: { [key: string]: string }) => {
    if (isHoldingWrites) {
      await new Promise<void>(resolve => {
        heldWrites.push(resolve)
      })
    }

    fire(applyItems(items))
  })
  const remove = jest.fn(async (keys: string | string[]) => {
    const changes: { [key: string]: StorageChange } = {}

    for (const key of toKeyList(keys)) {
      // As the bundled adapters do: a key that held nothing is not reported removed.
      if (!(key in stored)) continue

      changes[key] = { oldValue: stored[key], newValue: null }
      delete stored[key]
    }

    if (Object.keys(changes).length > 0) fire(changes)
  })
  const asyncStorage: AsyncStorage = {
    get,
    set,
    remove,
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
  const releaseReads = (count?: number): void => {
    if (count === undefined) isHoldingReads = false

    for (const release of pendingReads.splice(0, count ?? pendingReads.length)) release()
  }

  const writeExternally = (items: { [key: string]: string }): void => {
    report(applyItems(items))
  }
  const deliverChanges = (count = queuedChanges.length): void => {
    for (const changes of queuedChanges.splice(0, count)) {
      dispatch(changes)
    }
  }

  return {
    asyncStorage,
    get,
    set,
    remove,
    releaseReads,
    stored,
    writeExternally,
    deliverChanges,
    holdReads: () => {
      isHoldingReads = true
    },
    holdWrites: () => {
      isHoldingWrites = true
    },
    releaseWrites: () => {
      isHoldingWrites = false

      for (const release of heldWrites.splice(0)) release()
    },
    listenerCount: () => listeners.size,
    pendingReadCount: () => pendingReads.length,
    releaseRead: (index = 0): void => {
      const [release] = pendingReads.splice(index, 1)

      if (!release) throw new Error(`no held read at ${index}`)

      release()
    },
  }
}

/**
 * Lets the promise callbacks already queued run inside `act`, and the updates they make render. A read
 * the hook asks for starts behind the factory's write queue, a few microtasks after it is asked for.
 */
const flushPendingWork = (): Promise<void> => act(async () => {})

describe('hook defined correctly', () => {
  // Awaited, or the removal settles inside the next test and fires a change
  // event at whatever listener that test has registered by then.
  beforeEach(async () => {
    cleanup()
    await clear()
    localStorage.clear()
  })

  test('is callable', async () => {
    const { result } = renderHook(() => usePersistedState('foo', 'bar'))

    expect(usePersistedState).toBeDefined()
    expect(clear).toBeDefined()
    expect(result.current).toBeDefined()

    // The mount effect reads storage asynchronously. Without draining it first, a
    // write awaited inside that effect would land after the assertion below and
    // pass unseen.
    await act(async () => {})

    expect(browser.storage.local.set).not.toHaveBeenCalled()

    await act(async () => {
      await result.current[1]('baz')
    })

    // Keeps the negative assertion above honest: a dead write path would satisfy
    // it exactly as well as rendering-writes-nothing does.
    expect(browser.storage.local.set).toHaveBeenCalledTimes(1)
  })

  test('localstorage called correctly', async () => {
    const { result } = renderHook(() => usePersistedState('foo', 'bar'))
    const expected = JSON.stringify({ foo: 'baz' })

    act(() => {
      result.current[1]('baz')
    })

    await waitFor(() =>
      expect(browser.storage.local.set).toHaveBeenLastCalledWith({ 'persisted_state_hook:test': expected }),
    )
  })
})

describe('reference initial values', () => {
  test('does not re-render endlessly when initialValue is an inline object and a value is already persisted', async () => {
    const { asyncStorage, get } = createFakeAsyncStorage({
      'persisted_state_hook:loop': JSON.stringify({ inlineObject: { count: 1 } }),
    })
    const [useLoopPersistedState] = createAsyncPersistedState('loop', asyncStorage)

    // With the defect present the load effect re-runs on every render, so the
    // run is capped by an explicit render budget instead of hanging jest.
    const renderBudget = 60
    let renders = 0

    const { result } = renderHook(() => {
      renders += 1

      if (renders > renderBudget) {
        throw new Error(`exceeded render budget of ${renderBudget}: infinite render loop`)
      }

      return useLoopPersistedState('inlineObject', { count: 0 })
    })

    await waitFor(() => expect(result.current[0]).toEqual({ count: 1 }))

    expect(get).toHaveBeenCalledTimes(1)
  })
})

describe('functional updates', () => {
  test('persists every functional update queued in one batch', async () => {
    const { asyncStorage, stored } = createFakeAsyncStorage()
    const [useCountPersistedState] = createAsyncPersistedState('updates', asyncStorage)
    const { result } = renderHook(() => useCountPersistedState('count', 0))

    await act(async () => {
      const first = result.current[1](previous => previous + 1)
      const second = result.current[1](previous => previous + 1)

      await Promise.all([first, second])
    })

    expect(result.current[0]).toBe(2)
    expect(JSON.parse(stored['persisted_state_hook:updates'])).toEqual({ count: 2 })
  })
})

describe('mount order', () => {
  test('subscribes before it reads, leaving no interval a write can fall into', async () => {
    const { asyncStorage } = createFakeAsyncStorage()
    const order: string[] = []
    const tracedStorage: AsyncStorage = {
      ...asyncStorage,
      get: keys => {
        order.push('read')

        return asyncStorage.get(keys)
      },
      onChanged: {
        ...asyncStorage.onChanged,
        addListener: listener => {
          order.push('addListener')
          asyncStorage.onChanged.addListener(listener)
        },
      },
    }
    const [useTracedPersistedState] = createAsyncPersistedState('order', tracedStorage)

    await act(async () => {
      renderHook(() => useTracedPersistedState('foo', 'initial'))
    })

    // Reading first leaves the interval between the read and the subscription:
    // a write landing there is in neither, and is lost. Reading last removes it,
    // because the read covers everything before the subscription began.
    expect(order).toEqual(['addListener', 'read'])
  })
})

describe('changing key', () => {
  test('keeps the committed key initial value while a new key render is suspended', async () => {
    const { asyncStorage, releaseReads } = createFakeAsyncStorage(
      { 'persisted_state_hook:suspendedKey': JSON.stringify({ unrelated: 'persisted' }) },
      1,
    )
    const [useKeyedPersistedState] = createAsyncPersistedState('suspendedKey', asyncStorage)
    let isSecondRenderPending = true
    let releaseSecondRender: DeferredResolve = () => undefined
    const secondRenderPending = new Promise<void>(resolve => {
      releaseSecondRender = () => {
        isSecondRenderPending = false
        resolve()
      }
    })
    const KeyedState = ({ itemKey, initialValue }: { itemKey: string; initialValue: string }) => {
      const [value] = useKeyedPersistedState(itemKey, initialValue)

      if (itemKey === 'second' && isSecondRenderPending) throw secondRenderPending

      return <div role="status">{`${itemKey}:${value}`}</div>
    }
    const { rerender } = render(
      <Suspense fallback="loading">
        <KeyedState itemKey="first" initialValue="initial-first" />
      </Suspense>,
    )

    expect(screen.getByRole('status').textContent).toBe('first:initial-first')

    act(() => {
      startTransition(() => {
        rerender(
          <Suspense fallback="loading">
            <KeyedState itemKey="second" initialValue="initial-second" />
          </Suspense>,
        )
      })
    })

    expect(screen.getByRole('status').textContent).toBe('first:initial-first')

    try {
      await act(async () => {
        releaseReads()
      })

      expect(screen.getByRole('status').textContent).toBe('first:initial-first')

      await act(async () => {
        await asyncStorage.remove('persisted_state_hook:suspendedKey')
      })

      expect(screen.getByRole('status').textContent).toBe('first:initial-first')
    } finally {
      await act(async () => {
        releaseSecondRender()
      })
    }
  })

  test('ignores a load left in flight by the previous key', async () => {
    const { asyncStorage, get, releaseReads } = createFakeAsyncStorage(
      { 'persisted_state_hook:keys': JSON.stringify({ first: 'value-first', second: 'value-second' }) },
      2,
    )
    const [useKeyedPersistedState] = createAsyncPersistedState('keys', asyncStorage)

    const { result, rerender } = renderHook(({ itemKey }) => useKeyedPersistedState(itemKey, 'initial'), {
      initialProps: { itemKey: 'first' },
    })

    // A load reads behind the factory's queued writes, so its `get` starts a microtask after the effect.
    await act(async () => {})

    rerender({ itemKey: 'second' })

    await act(async () => {})

    expect(get).toHaveBeenCalledTimes(2)

    // Both loads are in flight and the one started for the abandoned key settles
    // first, which is the order that lets a stale read win.
    await act(async () => {
      releaseReads()
    })

    expect(result.current[0]).toBe('value-second')
  })

  test('loads the new key after the previous one has already applied a value', async () => {
    const { asyncStorage } = createFakeAsyncStorage({
      'persisted_state_hook:appliedKeys': JSON.stringify({ first: 'value-first', second: 'value-second' }),
    })
    const [useKeyedPersistedState] = createAsyncPersistedState('appliedKeys', asyncStorage)

    const { result, rerender } = renderHook(({ itemKey }) => useKeyedPersistedState(itemKey, 'initial'), {
      initialProps: { itemKey: 'first' },
    })

    await act(async () => {})

    // The load for the first key has applied, which is the state the second load has to be able
    // to overrule. The flag that stops a late load reverting a value the caller set belongs to
    // the key it was raised for; carried across, it shuts the new key's load out for good and the
    // hook shows the previous key's value under the new key.
    expect(result.current[0]).toBe('value-first')

    rerender({ itemKey: 'second' })

    await act(async () => {})

    expect(result.current[0]).toBe('value-second')
  })

  test('uses the new key initial value when no value is persisted', async () => {
    const { asyncStorage } = createFakeAsyncStorage({
      'persisted_state_hook:keyInitialValues': JSON.stringify({ first: 'persisted-first' }),
    })
    const [useKeyedPersistedState] = createAsyncPersistedState('keyInitialValues', asyncStorage)
    const { result, rerender } = renderHook(
      ({ itemKey, initialValue }) => useKeyedPersistedState(itemKey, initialValue),
      {
        initialProps: { itemKey: 'first', initialValue: 'initial-first' },
      },
    )

    await waitFor(() => expect(result.current[0]).toBe('persisted-first'))

    rerender({ itemKey: 'second', initialValue: 'initial-second' })

    await waitFor(() => expect(result.current[0]).toBe('initial-second'))
  })
})

describe('setter identity', () => {
  test('survives a write made through it', async () => {
    const { asyncStorage } = createFakeAsyncStorage()
    const [useIdentityPersistedState] = createAsyncPersistedState('identity', asyncStorage)
    const { result } = renderHook(() => useIdentityPersistedState('written', 'initial'))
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

describe('pending loads', () => {
  test('does not overwrite a value set before the initial load resolved', async () => {
    const { asyncStorage, releaseReads } = createFakeAsyncStorage(
      { 'persisted_state_hook:slow': JSON.stringify({ foo: 'persisted' }) },
      1,
    )
    const [useSlowPersistedState] = createAsyncPersistedState('slow', asyncStorage)
    const { result } = renderHook(() => useSlowPersistedState('foo', 'initial'))

    await act(async () => {
      result.current[1]('set by the user')
    })

    await act(async () => {
      releaseReads()
    })

    expect(result.current[0]).toBe('set by the user')
  })

  test('starts an updater called before the initial load resolved from what storage holds', async () => {
    // Fails if the updater starts from `initialValue` at once: 1 shown and stored instead of 6.
    const { asyncStorage, releaseReads, stored } = createFakeAsyncStorage(
      { 'persisted_state_hook:slowUpdater': JSON.stringify({ count: 5 }) },
      1,
    )
    const [useSlowPersistedState] = createAsyncPersistedState('slowUpdater', asyncStorage)
    const { result } = renderHook(() => useSlowPersistedState('count', 0))
    let write: Promise<void> | void

    act(() => {
      write = result.current[1](previous => previous + 1)
    })

    expect(result.current[0]).toBe(0)

    await act(async () => {
      releaseReads()
      await write
    })

    expect(result.current[0]).toBe(6)
    expect(JSON.parse(stored['persisted_state_hook:slowUpdater'])).toEqual({ count: 6 })
  })
})

describe('a backend that fails the read', () => {
  let consoleError: jest.SpyInstance

  beforeEach(() => {
    cleanup()
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleError.mockRestore()
  })

  test('reports the failure and mounts on the initial value', async () => {
    const failingStorage: AsyncStorage = {
      get: jest.fn(() => Promise.reject(new Error('storage unavailable'))),
      set: jest.fn(async () => undefined),
      remove: jest.fn(async () => undefined),
      onChanged: {
        addListener: () => undefined,
        removeListener: () => undefined,
        hasListener: () => false,
      },
    }
    const [useFailingPersistedState] = createAsyncPersistedState('failing', failingStorage)
    const { result } = renderHook(() => useFailingPersistedState('foo', 'initial'))

    await act(async () => {})

    // An extension backend rejects on a quota error or an invalidated context.
    // Left unclaimed the rejection terminates the process on Node 15+, and the
    // sync path reports its failures rather than dropping them. Asserting the
    // library's own message keeps React's logging from satisfying this.
    expect(consoleError).toHaveBeenCalledWith("use-persisted-state: Can't read value from storage", expect.any(Error))
    expect(result.current[0]).toBe('initial')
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
    const [useConcurrentState] = createAsyncPersistedState('concurrent', memory.storage)

    const alpha = renderHook(() => useConcurrentState<string>('alpha', 'initial'))
    const beta = renderHook(() => useConcurrentState<string>('beta', 'initial'))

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

describe('storage round-trips', () => {
  test('applies the storage event emitted by its own write', async () => {
    const { asyncStorage } = createFakeAsyncStorage()
    const [useOwnState] = createAsyncPersistedState('own', asyncStorage)
    const { result } = renderHook(() => useOwnState<{ count: number }>('own', { count: 0 }))
    const applied = { count: 1 }

    await act(async () => {
      await result.current[1](applied)
    })

    expect(result.current[0]).toEqual(applied)
    expect(result.current[0]).not.toBe(applied)
  })

  test.each([
    ['without StrictMode', false],
    ['under StrictMode', true],
  ])('keeps the identity of a loaded value whose key a write left unchanged (%s)', async (_, reactStrictMode) => {
    const { asyncStorage } = createFakeAsyncStorage({
      'persisted_state_hook:siblings': JSON.stringify({ settings: { theme: 'dark' } }),
    })
    const [useSiblingState] = createAsyncPersistedState('siblings', asyncStorage)
    const effectRuns = jest.fn()
    const { result } = renderHook(
      () => {
        const [settings] = useSiblingState('settings', { theme: 'light' })
        const [count, setCount] = useSiblingState('count', 0)

        React.useEffect(() => {
          effectRuns(settings)
        }, [settings])

        return { settings, count, setCount }
      },
      { reactStrictMode },
    )

    await waitFor(() => expect(result.current.settings).toEqual({ theme: 'dark' }))

    const settingsBefore = result.current.settings
    const runsBefore = effectRuns.mock.calls.length

    await act(async () => {
      await result.current.setCount(1)
    })
    await act(async () => {
      await result.current.setCount(2)
    })

    expect(result.current.count).toBe(2)
    expect(effectRuns).toHaveBeenCalledTimes(runsBefore)
    expect(result.current.settings).toBe(settingsBefore)
  })

  test('applies the stored null again after the caller sets NaN a second time', async () => {
    const { asyncStorage } = createFakeAsyncStorage()
    const [useNaNState] = createAsyncPersistedState('nan', asyncStorage)
    const { result } = renderHook(() => useNaNState<number | null>('nan', 0))

    await act(async () => {
      await result.current[1](Number.NaN)
    })

    expect(result.current[0]).toBeNull()

    await act(async () => {
      await result.current[1](Number.NaN)
    })

    expect(result.current[0]).toBeNull()
  })

  test('rewrites the entry without the key when a setter receives undefined', async () => {
    const entryKey = 'persisted_state_hook:undefinedAsync'
    // Seeded with the target key, so a setter that never persists leaves
    // 'persisted' behind for the fresh reader instead of its initial value.
    const { asyncStorage, stored } = createFakeAsyncStorage({
      [entryKey]: JSON.stringify({ target: 'persisted', sibling: 'kept' }),
    })
    const [useUndefinedState] = createAsyncPersistedState('undefinedAsync', asyncStorage)
    const { result } = renderHook(() => useUndefinedState<string | undefined>('target', 'initial'))

    await act(async () => {})

    await act(async () => {
      await result.current[1](undefined)
    })

    expect(result.current[0]).toBeUndefined()
    expect(JSON.parse(stored[entryKey])).toEqual({ sibling: 'kept' })

    const { result: reader } = renderHook(() => useUndefinedState<string | undefined>('target', 'fresh initial'))

    await act(async () => {})

    expect(reader.current[0]).toBe('fresh initial')
  })
})

describe('write failures', () => {
  const entryKey = 'persisted_state_hook:writeFailuresAsync'

  beforeEach(() => {
    cleanup()
  })

  test.each([
    ['an empty shared entry', '', SyntaxError],
    ['an unreadable entry', '{"alpha":"one"', SyntaxError],
    ['a non-object entry', 'null', TypeError],
  ])('rejects for %s, preserves its bytes, and recovers the queue', async (_name, persistedEntry, ErrorType) => {
    const { asyncStorage, set, stored } = createFakeAsyncStorage({ [entryKey]: persistedEntry })
    const [useWriteFailureState] = createAsyncPersistedState('writeFailuresAsync', asyncStorage)
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const { result } = renderHook(() => useWriteFailureState('gamma', 'initial'))
      let rejection: unknown

      await act(async () => {})
      consoleError.mockClear()

      await act(async () => {
        try {
          await result.current[1]('requested')
        } catch (error) {
          rejection = error
        }
      })

      expect(rejection).toBeInstanceOf(ErrorType)
      expect(result.current[0]).toBe('requested')
      expect(stored[entryKey]).toBe(persistedEntry)
      expect(set).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()

      stored[entryKey] = '{"alpha":"one"}'

      await act(async () => {
        await result.current[1]('accepted')
      })

      expect(stored[entryKey]).toBe('{"alpha":"one","gamma":"accepted"}')
    } finally {
      consoleError.mockRestore()
    }
  })

  test('rejects on serialization failure, preserves the entry, and recovers the queue', async () => {
    const persistedEntry = '{"alpha":"one"}'
    const { asyncStorage, set, stored } = createFakeAsyncStorage({ [entryKey]: persistedEntry })
    const [useWriteFailureState] = createAsyncPersistedState('writeFailuresAsync', asyncStorage)
    const { result } = renderHook(() => useWriteFailureState<object>('gamma', {}))
    const circular: { self?: unknown } = {}
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    let rejection: unknown

    try {
      circular.self = circular
      await act(async () => {})

      await act(async () => {
        try {
          await result.current[1](circular)
        } catch (error) {
          rejection = error
        }
      })

      expect(rejection).toBeInstanceOf(TypeError)
      expect(result.current[0]).toBe(circular)
      expect(stored[entryKey]).toBe(persistedEntry)
      expect(set).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()

      await act(async () => {
        await result.current[1]({ accepted: true })
      })

      expect(stored[entryKey]).toBe('{"alpha":"one","gamma":{"accepted":true}}')
    } finally {
      consoleError.mockRestore()
    }
  })

  test('propagates a write-time backend get failure and recovers the queue', async () => {
    const failure = new Error('get failed')
    const { asyncStorage, get, set, stored } = createFakeAsyncStorage()
    const [useWriteFailureState] = createAsyncPersistedState('writeFailuresAsync', asyncStorage)
    const { result } = renderHook(() => useWriteFailureState('gamma', 'initial'))

    await act(async () => {})
    get.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1]('requested')).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe('requested')
    expect(set).not.toHaveBeenCalled()

    await act(async () => {
      await result.current[1]('accepted')
    })

    expect(stored[entryKey]).toBe('{"gamma":"accepted"}')
  })

  test('propagates a backend set failure and recovers the queue', async () => {
    const failure = new Error('set failed')
    const { asyncStorage, set, stored } = createFakeAsyncStorage()
    const [useWriteFailureState] = createAsyncPersistedState('writeFailuresAsync', asyncStorage)
    const { result } = renderHook(() => useWriteFailureState('gamma', 'initial'))

    await act(async () => {})
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1]('requested')).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe('requested')
    expect(stored[entryKey]).toBeUndefined()

    await act(async () => {
      await result.current[1]('accepted')
    })

    expect(stored[entryKey]).toBe('{"gamma":"accepted"}')
  })

  test('propagates a backend remove failure and recovers the queue', async () => {
    const failure = new Error('remove failed')
    const persistedEntry = '{"gamma":"kept"}'
    const { asyncStorage, remove, stored } = createFakeAsyncStorage({ [entryKey]: persistedEntry })
    const [, clearFailedEntry] = createAsyncPersistedState('writeFailuresAsync', asyncStorage)

    remove.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(clearFailedEntry()).rejects.toBe(failure)
    })

    expect(stored[entryKey]).toBe(persistedEntry)

    await act(async () => {
      await clearFailedEntry()
    })

    expect(stored[entryKey]).toBeUndefined()
  })
})

describe('clearing', () => {
  const entryKey = 'persisted_state_hook:cleared'

  test('is not undone by a write already on its way to storage', async () => {
    const { asyncStorage, stored } = createFakeAsyncStorage()
    const [useDraftState, clearDrafts] = createAsyncPersistedState('cleared', asyncStorage)
    const { result } = renderHook(() => useDraftState<string>('draft', 'initial'))

    await act(async () => {
      // Requested while a write is still in flight, which is what the button doing it competes
      // with in practice. Outside the chain the removal runs first and the write lands after it,
      // putting back what was asked to be gone - and "clear this data" is the one request that
      // must not half happen.
      const write = result.current[1]('typed just before')
      const cleared = clearDrafts()

      await Promise.all([write, cleared])
    })

    expect(stored[entryKey]).toBeUndefined()
  })
})

describe('a key change before the new key has loaded', () => {
  const entryKey = 'persisted_state_hook:rekeyed'

  test.each([
    ['without StrictMode', false],
    ['under StrictMode', true],
  ])('shows and updates the new key from its own initial value (%s)', async (_, reactStrictMode) => {
    // Holds back every load: StrictMode runs the mount load twice, and the key change adds one more.
    const loads = reactStrictMode ? 3 : 2
    const { asyncStorage, get, releaseReads, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 10 }) },
      loads,
    )
    const [useRekeyedState] = createAsyncPersistedState('rekeyed', asyncStorage)
    const { result, rerender } = renderHook(({ itemKey }) => useRekeyedState<number>(itemKey, 0), {
      initialProps: { itemKey: 'a' },
      reactStrictMode,
    })

    await act(async () => {})
    await act(async () => {
      releaseReads()
    })

    expect(result.current[0]).toBe(10)

    rerender({ itemKey: 'b' })

    // Nothing is known about `b` yet except its initial value.
    expect(result.current[0]).toBe(0)

    await act(async () => {})

    expect(get).toHaveBeenCalledTimes(loads)

    // The load for `b` is held back while the updater runs.
    await act(async () => {
      await result.current[1](previous => previous + 1)
    })

    expect(result.current[0]).toBe(1)
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 10, b: 1 })

    await act(async () => {
      releaseReads()
    })

    expect(result.current[0]).toBe(1)
  })

  test('falls back to the new key initial value when its load fails', async () => {
    const { asyncStorage, get } = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 10 }) })
    const [useRekeyedState] = createAsyncPersistedState('rekeyed', asyncStorage)
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const { result, rerender } = renderHook(({ itemKey }) => useRekeyedState<number>(itemKey, 0), {
        initialProps: { itemKey: 'a' },
      })

      await act(async () => {})

      expect(result.current[0]).toBe(10)

      get.mockRejectedValueOnce(new Error('storage unavailable'))
      rerender({ itemKey: 'b' })

      await act(async () => {})

      expect(consoleError).toHaveBeenCalledWith("use-persisted-state: Can't read value from storage", expect.any(Error))
      expect(result.current[0]).toBe(0)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('keeps a setter returned for the previous key from changing what the new key shows', async () => {
    // Unreported, so no report of the write can put the right value back afterwards and hide the defect.
    const { asyncStorage, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 10, b: 20 }) },
      0,
      'unreported',
    )
    const [useRekeyedState] = createAsyncPersistedState('rekeyed', asyncStorage)
    const rendered: number[] = []
    const { result, rerender } = renderHook(
      ({ itemKey }) => {
        const state = useRekeyedState<number>(itemKey, 0)

        rendered.push(state[0])

        return state
      },
      { initialProps: { itemKey: 'a' } },
    )

    await act(async () => {})

    const setPreviousKey = result.current[1]

    rerender({ itemKey: 'b' })

    await act(async () => {})

    expect(result.current[0]).toBe(20)

    rendered.length = 0

    await act(async () => {
      await setPreviousKey(11)
    })

    // The setter still writes the key it was handed out for; `b` is what this hook shows now, and it
    // does not even flash another value on the way.
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 11, b: 20 })
    expect(result.current[0]).toBe(20)
    expect(rendered.filter(value => value !== 20)).toEqual([])
  })
})

describe('a value set in the commit that starts the load', () => {
  const entryKey = 'persisted_state_hook:sameCommit'

  test.each([
    ['an adapter that reports its own writes', 'immediate', false],
    ['an adapter that reports its own writes, under StrictMode', 'immediate', true],
    ['an adapter that does not report its own writes', 'unreported', false],
    ['an adapter that does not report its own writes, under StrictMode', 'unreported', true],
  ] as const)('survives the load (%s)', async (_, ownChanges, reactStrictMode) => {
    const { asyncStorage, stored } = createFakeAsyncStorage({}, 0, ownChanges)
    const [useSameCommitState] = createAsyncPersistedState('sameCommit', asyncStorage)
    const Child = ({ onMount }: { onMount: (value: number) => unknown }) => {
      // Child effects run before the parent's, so this set lands ahead of the parent's load.
      React.useEffect(() => {
        void onMount(42)
      }, [onMount])

      return null
    }
    const Parent = () => {
      const [value, setValue] = useSameCommitState<number>('k', 0)

      return (
        <>
          <div role="status">{value}</div>
          <Child onMount={setValue} />
        </>
      )
    }

    render(<Parent />, { reactStrictMode })

    await act(async () => {})

    expect(JSON.parse(stored[entryKey])).toEqual({ k: 42 })
    expect(screen.getByRole('status').textContent).toBe('42')
  })
})

describe('changes a backend reports after the write that caused them', () => {
  const entryKey = 'persisted_state_hook:echoes'

  test.each([
    ['without StrictMode', false],
    ['under StrictMode', true],
  ])('does not roll back to an echo a newer write has superseded (%s)', async (_, reactStrictMode) => {
    const { asyncStorage, stored, deliverChanges } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<number>('c', 0), { reactStrictMode })

    await act(async () => {})

    await act(async () => {
      await Promise.all([result.current[1](c => c + 1), result.current[1](c => c + 1)])
    })

    // Both writes have settled; their reports arrive now, one at a time and in order.
    await act(async () => {
      deliverChanges(1)
    })

    expect(result.current[0]).toBe(2)

    await act(async () => {
      await result.current[1](c => c + 1)
    })

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe(3)
    expect(JSON.parse(stored[entryKey])).toEqual({ c: 3 })
  })

  test('does not apply a report that a write made while it was being checked has overtaken', async () => {
    const { asyncStorage, stored, deliverChanges } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<number>('c', 0))

    await act(async () => {})

    await act(async () => {
      await result.current[1](1)
    })

    await act(async () => {
      // Storage still holds what this report describes when it is checked, but the write below is newer.
      deliverChanges()
      await result.current[1](2)
    })

    expect(result.current[0]).toBe(2)

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe(2)
    expect(JSON.parse(stored[entryKey])).toEqual({ c: 2 })
  })

  test('does not reset to a removal that its own later write has replaced', async () => {
    const { asyncStorage, stored, deliverChanges } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState, clearEchoes] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<string>('c', 'initial'))

    await act(async () => {})

    await act(async () => {
      await result.current[1]('before clear')
      await clearEchoes()
      await result.current[1]('after clear')
    })

    await act(async () => {
      deliverChanges(2)
    })

    expect(result.current[0]).toBe('after clear')

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe('after clear')
    expect(JSON.parse(stored[entryKey])).toEqual({ c: 'after clear' })
  })

  test('does not take a value from a report whose entry has since been removed', async () => {
    const { asyncStorage, deliverChanges, writeExternally, remove } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<string>('c', 'initial'))

    await act(async () => {})

    writeExternally({ [entryKey]: JSON.stringify({ c: 'from a tab' }) })

    await act(async () => {
      await remove(entryKey)
      deliverChanges(1)
    })

    expect(result.current[0]).toBe('initial')

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe('initial')
  })

  test('resets on a removal that storage still reflects', async () => {
    const { asyncStorage, deliverChanges } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState, clearEchoes] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<string>('c', 'initial'))

    await act(async () => {})

    await act(async () => {
      await result.current[1]('set')
      await clearEchoes()
    })

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe('initial')
  })

  test('keeps a checked report over the older snapshot of a mount load still in flight', async () => {
    // The mount load's read is held; the check of the report below reads, and settles, first.
    const { asyncStorage, get, releaseReads, writeExternally } = createFakeAsyncStorage({}, 1, 'unreported')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<string>('c', 'initial'))

    await act(async () => {})

    expect(get).toHaveBeenCalledTimes(1)

    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ c: 'from a tab' }) })
    })

    expect(get).toHaveBeenCalledTimes(2)
    expect(result.current[0]).toBe('from a tab')

    // The load read storage before the tab wrote, so applying it now would step back.
    await act(async () => {
      releaseReads()
    })

    expect(result.current[0]).toBe('from a tab')
  })

  test('checks a report only once its own pending write has landed', async () => {
    const { asyncStorage, set, stored, deliverChanges, holdWrites, releaseWrites } = createFakeAsyncStorage(
      {},
      0,
      'queued',
    )
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<number>('c', 0))

    await act(async () => {})

    await act(async () => {
      await result.current[1](1)
    })

    holdWrites()

    let pendingWrite: void | Promise<void>

    await act(async () => {
      pendingWrite = result.current[1](2)
    })

    // The second write is in `set` and has not landed, so storage still holds 1.
    expect(set).toHaveBeenCalledTimes(2)
    expect(JSON.parse(stored[entryKey])).toEqual({ c: 1 })

    // Storage holds what the report of the first write describes, and no write follows it; only
    // reading behind the pending write shows that the report is already superseded.
    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe(2)

    await act(async () => {
      releaseWrites()
      await pendingWrite
    })

    expect(result.current[0]).toBe(2)

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe(2)
    expect(JSON.parse(stored[entryKey])).toEqual({ c: 2 })
  })

  test('keeps its value and reports the failure when checking a report cannot read', async () => {
    const { asyncStorage, get, writeExternally } = createFakeAsyncStorage()
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<number>('c', 0))
    const failure = new Error('storage unavailable')
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      await act(async () => {})

      get.mockRejectedValueOnce(failure)

      await act(async () => {
        writeExternally({ [entryKey]: JSON.stringify({ c: 7 }) })
      })

      // Applying the change unchecked could step back past a newer write, so it waits for the next
      // report instead; the failure is not swallowed.
      expect(consoleError).toHaveBeenCalledWith("use-persisted-state: Can't read value from storage", failure)
      expect(result.current[0]).toBe(0)

      await act(async () => {
        writeExternally({ [entryKey]: JSON.stringify({ c: 8 }) })
      })

      expect(result.current[0]).toBe(8)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('decodes its item once when two reports that leave it unchanged are checked together', async () => {
    const { asyncStorage, get, holdReads, releaseReads, writeExternally } = createFakeAsyncStorage({}, 0, 'unreported')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const effectRuns = jest.fn()
    const { result } = renderHook(() => {
      const state = useEchoState<{ n: number }>('c', { n: 0 })

      React.useEffect(() => {
        effectRuns(state[0])
      }, [state[0]])

      return state
    })

    await act(async () => {})

    // Unreported, so the hook keeps holding the value it set rather than one decoded from storage,
    // and the listener lets every report through to the check.
    await act(async () => {
      await result.current[1]({ n: 1 })
    })

    const readsBefore = get.mock.calls.length

    holdReads()

    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ c: { n: 1 }, other: 'first' }) })
      writeExternally({ [entryKey]: JSON.stringify({ c: { n: 1 }, other: 'second' }) })
    })

    // Both reports are being checked before either has applied.
    expect(get).toHaveBeenCalledTimes(readsBefore + 2)

    await act(async () => {
      releaseReads(1)
    })

    const decoded = result.current[0]
    const runsAfterFirst = effectRuns.mock.calls.length

    expect(decoded).toEqual({ n: 1 })

    await act(async () => {
      releaseReads(1)
    })

    expect(result.current[0]).toBe(decoded)
    expect(effectRuns).toHaveBeenCalledTimes(runsAfterFirst)
  })

  test('does not apply a report when the entry it reads back cannot be parsed', async () => {
    const { asyncStorage, deliverChanges, writeExternally } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<number>('c', 0))
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      await act(async () => {})

      writeExternally({ [entryKey]: JSON.stringify({ c: 5 }) })
      writeExternally({ [entryKey]: '{"c":' })

      await act(async () => {
        deliverChanges(1)
      })

      expect(result.current[0]).toBe(0)

      await act(async () => {
        deliverChanges()
      })

      // The unparsable entry is reported when its own change arrives, and leaves the hook alone.
      expect(consoleError).toHaveBeenCalledWith(
        "use-persisted-state: Can't parse value from storage",
        expect.any(SyntaxError),
      )
      expect(result.current[0]).toBe(0)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('applies the report of its latest write, as the backend stored it', async () => {
    const { asyncStorage, deliverChanges } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<number | null>('c', 0))

    await act(async () => {})

    await act(async () => {
      await result.current[1](1)
      await result.current[1](Number.NaN)
    })

    expect(result.current[0]).toBeNaN()

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBeNull()
  })

  test('takes another tab write that lands after its own', async () => {
    const { asyncStorage, stored, deliverChanges, writeExternally } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<number>('c', 0))

    await act(async () => {})

    await act(async () => {
      await result.current[1](1)
      await result.current[1](2)
    })

    writeExternally({ [entryKey]: JSON.stringify({ c: 100 }) })

    await act(async () => {
      deliverChanges(1)
    })

    // Storage has moved past the first write, so its report must not take the hook back to it.
    expect(result.current[0]).toBe(2)

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe(100)
    expect(JSON.parse(stored[entryKey])).toEqual({ c: 100 })
  })

  test('keeps its own write over another tab write that its write replaced', async () => {
    const { asyncStorage, stored, deliverChanges, writeExternally } = createFakeAsyncStorage({}, 0, 'queued')
    const [useEchoState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useEchoState<number>('c', 0))

    await act(async () => {})

    await act(async () => {
      await result.current[1](1)
    })

    writeExternally({ [entryKey]: JSON.stringify({ c: 100, other: 'tab' }) })

    await act(async () => {
      await result.current[1](2)
    })

    await act(async () => {
      deliverChanges(2)
    })

    expect(result.current[0]).toBe(2)

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe(2)
    expect(JSON.parse(stored[entryKey])).toEqual({ c: 2, other: 'tab' })
  })

  test('takes another tab write equal to an earlier value of its own on an adapter that does not report its writes', async () => {
    const { asyncStorage, writeExternally } = createFakeAsyncStorage({}, 0, 'unreported')
    const [useToggleState] = createAsyncPersistedState('echoes', asyncStorage)
    const { result } = renderHook(() => useToggleState<boolean>('on', false))

    await act(async () => {})

    await act(async () => {
      await result.current[1](true)
      await result.current[1](false)
    })

    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ on: true }) })
    })

    expect(result.current[0]).toBe(true)
  })
})

describe('a hook hidden by Activity', () => {
  test('reads the entry again when it is shown, having missed changes while hidden', async () => {
    const entryKey = 'persisted_state_hook:activity'
    const { asyncStorage, listenerCount, writeExternally } = createFakeAsyncStorage({
      [entryKey]: JSON.stringify({ k: 'before' }),
    })
    const [useActivityState] = createAsyncPersistedState('activity', asyncStorage)
    const Shown = () => {
      const [value] = useActivityState('k', 'initial')

      return <div role="status">{value}</div>
    }
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <Shown />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await act(async () => {})

    expect(screen.getByRole('status', { hidden: true }).textContent).toBe('before')

    rerender(tree('hidden'))

    await act(async () => {})

    // Hidden, the hook keeps its state but has no subscription, so this change reaches nobody.
    expect(listenerCount()).toBe(0)

    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })

    rerender(tree('visible'))

    await act(async () => {})

    expect(screen.getByRole('status').textContent).toBe('while hidden')
  })

  test('keeps a report of the value it holds over the load it starts when shown again', async () => {
    // Fails if a report of the item the hook holds is skipped while its load is in flight: nothing newer
    // than the load would be counted, and the load would show the X it read while storage holds Y.
    const entryKey = 'persisted_state_hook:activityLoad'
    const { asyncStorage, holdReads, pendingReadCount, releaseReads, stored, writeExternally } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ k: 'Y' }) },
      0,
      'unreported',
    )
    const [useActivityState] = createAsyncPersistedState('activityLoad', asyncStorage)
    const Shown = () => {
      const [value] = useActivityState('k', 'initial')

      return <div role="status">{value}</div>
    }
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <Shown />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await act(async () => {})

    expect(screen.getByRole('status', { hidden: true }).textContent).toBe('Y')

    rerender(tree('hidden'))

    await act(async () => {})

    // Hidden, the hook has no subscription, so this change reaches nobody.
    writeExternally({ [entryKey]: JSON.stringify({ k: 'X' }) })

    holdReads()
    rerender(tree('visible'))

    await act(async () => {})

    // The load of the visit shown again is held, having read X.
    expect(pendingReadCount()).toBe(1)

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 'Y' }) })
    })

    await act(async () => {
      releaseReads()
    })
    await act(async () => {})

    expect(screen.getByRole('status').textContent).toBe('Y')
    expect(JSON.parse(stored[entryKey])).toEqual({ k: 'Y' })
  })
})

describe('a hook shown again while its earlier load is still in flight', () => {
  test('ignores the earlier load in favour of the one started when it was shown', async () => {
    const entryKey = 'persisted_state_hook:activityLoads'
    const { asyncStorage, get, releaseReads, writeExternally } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ k: 'before' }) },
      2,
    )
    const [useActivityState] = createAsyncPersistedState('activityLoads', asyncStorage)
    const Shown = () => {
      const [value] = useActivityState('k', 'initial')

      return <div role="status">{value}</div>
    }
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <Shown />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await act(async () => {})

    rerender(tree('hidden'))

    await act(async () => {})

    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })

    rerender(tree('visible'))

    await act(async () => {})

    // Both loads are held: the first read what storage held before it was hidden, and it settles first.
    expect(get).toHaveBeenCalledTimes(2)

    await act(async () => {
      releaseReads()
    })

    expect(screen.getByRole('status').textContent).toBe('while hidden')
  })
})

describe('subscription lifecycle', () => {
  test.each([
    ['without StrictMode', false],
    ['under StrictMode', true],
  ])('holds one listener per hook and removes it on key change and unmount (%s)', async (_, reactStrictMode) => {
    const { asyncStorage, listenerCount, writeExternally } = createFakeAsyncStorage()
    const [useListenedState] = createAsyncPersistedState('listened', asyncStorage)
    const { result, rerender, unmount } = renderHook(({ itemKey }) => useListenedState<string>(itemKey, 'initial'), {
      initialProps: { itemKey: 'first' },
      reactStrictMode,
    })

    await act(async () => {})

    expect(listenerCount()).toBe(1)

    rerender({ itemKey: 'second' })

    await act(async () => {})

    expect(listenerCount()).toBe(1)

    // The listener that is left is the one for the new key.
    await act(async () => {
      writeExternally({ 'persisted_state_hook:listened': JSON.stringify({ first: 'one', second: 'two' }) })
    })

    expect(result.current[0]).toBe('two')

    unmount()

    expect(listenerCount()).toBe(0)
  })
})

/**
 * A component that suspends by throwing `gate` until it settles. React 18 and 19 both support a thrown
 * promise; `use()` exists only in 19, and the transition cases have to run on both.
 */
function createSuspender(gate: Promise<unknown>): () => null {
  let isSettled = false
  const markSettled = (): void => {
    isSettled = true
  }

  gate.then(markSettled, markSettled)

  return function Suspender(): null {
    if (!isSettled) throw gate

    return null
  }
}

/**
 * Mounts `Consumer` on `alpha` under a parent whose transition to `beta` a never-settling promise holds
 * back: React renders `beta`, throws that render away and keeps `alpha` committed.
 */
function renderWithHeldBackKeyChange(Consumer: (props: { itemKey: string }) => ReactNode) {
  const Suspender = createSuspender(new Promise<never>(() => undefined))
  let setItemKey: (itemKey: string) => void = () => undefined
  // Counts the renders that reach the suspender; each suspends, as the gate never settles.
  let suspendedRenders = 0
  const CountedSuspender = () => {
    suspendedRenders += 1

    return <Suspender />
  }
  const Parent = () => {
    const [itemKey, setKey] = useState('alpha')

    setItemKey = setKey

    return (
      <Suspense fallback={<span data-testid="fallback" />}>
        <Consumer itemKey={itemKey} />
        {itemKey === 'beta' && <CountedSuspender />}
      </Suspense>
    )
  }

  render(<Parent />)

  return {
    holdBackKeyChange: async (): Promise<void> => {
      await act(async () => {
        startTransition(() => setItemKey('beta'))
      })

      // The transition has to have rendered `beta` and been held back, or nothing after this is about a
      // render React discarded.
      expect(suspendedRenders).toBeGreaterThan(0)
      expect(screen.queryByTestId('fallback')).toBeNull()
    },
  }
}

describe('a write while a key change is held back', () => {
  const entryKey = 'persisted_state_hook:heldBack'

  beforeEach(() => {
    cleanup()
  })

  test('is shown, with the setter and the subscription kept', async () => {
    // Unreported, so no report of the write can re-render the hook and show a value the write did not.
    const { asyncStorage, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ alpha: 5, beta: 50 }) },
      0,
      'unreported',
    )
    const [useHeldBackState] = createAsyncPersistedState('heldBack', asyncStorage)
    const addListener = jest.spyOn(asyncStorage.onChanged, 'addListener')
    let committedSetter: UsePersistedState<number>[1] = async () => undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useHeldBackState<number>(itemKey, 0)

      if (itemKey === 'alpha') committedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('5')

    const setterBeforeTransition = committedSetter

    await holdBackKeyChange()

    const subscriptionsBeforeWrite = addListener.mock.calls.length

    await act(async () => {
      await setterBeforeTransition(previous => previous + 1)
    })

    // React computes a `useState` update ahead of render against the state the last render left, which
    // the discarded `beta` render wrote; a guard evaluated there drops the write for `alpha`.
    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 6, beta: 50 })
    expect(screen.getByTestId('value')).toHaveTextContent('6')
    expect(committedSetter).toBe(setterBeforeTransition)
    expect(addListener.mock.calls.length).toBe(subscriptionsBeforeWrite)
  })
})

describe('a setter that escaped a render React discarded', () => {
  const entryKey = 'persisted_state_hook:escaped'

  beforeEach(() => {
    cleanup()
  })

  test('writes its own key but does not change what the committed key shows', async () => {
    // A consumer that keeps the setter of a held-back `beta` render can call it while `alpha` is shown. It
    // is taken for a pending visit (#992), so its value reaches the reducer, which drops it for any key but
    // the one it holds.
    const { asyncStorage, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ alpha: 5, beta: 50 }) },
      0,
      'unreported',
    )
    const [useEscapedState] = createAsyncPersistedState('escaped', asyncStorage)
    const shownForAlpha: number[] = []
    let escapedSetter: UsePersistedState<number>[1] | undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useEscapedState<number>(itemKey, 0)

      if (itemKey === 'beta') escapedSetter = setCount
      else shownForAlpha.push(count)

      return <span data-testid="value">{count}</span>
    })

    await flushPendingWork()
    await holdBackKeyChange()

    expect(escapedSetter).toBeDefined()

    shownForAlpha.length = 0

    await act(async () => {
      await escapedSetter?.(99)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 5, beta: 99 })
    expect(screen.getByTestId('value')).toHaveTextContent('5')
    expect(shownForAlpha.filter(value => value !== 5)).toEqual([])
  })

  test('starts each updater from what storage holds, though an earlier updater of its own has landed', async () => {
    // Its record never runs, so an updater's turn leaves nothing on it to start from. Fails if that turn
    // takes the value as the record's base: the second updater would start from the 51 the first wrote, not
    // from the 100 another writer stored since, and store 52.
    const { asyncStorage, stored, writeExternally } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ alpha: 5, beta: 50 }) },
      0,
      'unreported',
    )
    const [useEscapedState] = createAsyncPersistedState('escaped', asyncStorage)
    let escapedSetter: UsePersistedState<number>[1] | undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useEscapedState<number>(itemKey, 0)

      if (itemKey === 'beta') escapedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    await flushPendingWork()
    await holdBackKeyChange()

    await act(async () => {
      await escapedSetter?.(previous => previous + 1)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 5, beta: 51 })

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ alpha: 5, beta: 100 }) })
    })

    await act(async () => {
      await escapedSetter?.(previous => previous + 1)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 5, beta: 101 })
    expect(screen.getByTestId('value')).toHaveTextContent('5')
  })

  test('of a mount React discarded, starts its updater from what the real mount has set since', async () => {
    // The first mount of the consumer is held back and thrown away; its setter escapes, and its updater's
    // turn comes on a record that never runs. The consumer then mounts for real and sets 7. Fails if that
    // turn took the value as the record's base: the escaped setter's next updater would start from its own
    // 51 and store 52 over the 7.
    const { asyncStorage, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ beta: 50 }) },
      0,
      'unreported',
    )
    const [useEscapedState] = createAsyncPersistedState('escaped', asyncStorage)
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    let escapedSetter: UsePersistedState<number>[1] | undefined
    let mountedSetter: UsePersistedState<number>[1] = async () => undefined
    const Consumer = () => {
      const [count, setCount] = useEscapedState<number>('beta', 0)

      escapedSetter ??= setCount
      mountedSetter = setCount

      return <span data-testid="value">{count}</span>
    }
    let setView: (view: { isMounted: boolean; isSuspended: boolean }) => void = () => undefined
    const Parent = () => {
      const [view, setViewState] = useState({ isMounted: false, isSuspended: false })

      setView = setViewState

      return (
        <Suspense fallback={<span data-testid="fallback" />}>
          {view.isMounted && <Consumer />}
          {view.isSuspended && <Suspender />}
        </Suspense>
      )
    }

    render(<Parent />)

    await act(async () => {
      startTransition(() => setView({ isMounted: true, isSuspended: true }))
    })

    expect(escapedSetter).toBeDefined()
    expect(screen.queryByTestId('value')).toBeNull()

    await act(async () => {
      await escapedSetter?.(previous => previous + 1)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ beta: 51 })

    await act(async () => {
      setView({ isMounted: true, isSuspended: false })
    })
    await flushPendingWork()

    expect(mountedSetter).not.toBe(escapedSetter)

    await act(async () => {
      await mountedSetter(7)
    })

    await act(async () => {
      await escapedSetter?.(previous => previous + 1)
    })
    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ beta: 8 })
    expect(screen.getByTestId('value')).toHaveTextContent('7')
  })
})

/**
 * React keeps an update made during render only while nothing of lower priority is pending; with a
 * transition update pending, later renders replay on a state that predates it.
 */
describe('a key change made while a transition update is still pending', () => {
  const entryKey = 'persisted_state_hook:pendingKey'

  beforeEach(() => {
    cleanup()
  })

  // Mounts on `a`, leaves a held-back transition write to `a` pending for good, and holds every read
  // from then on, so a hook that renews its record on each render cannot loop without end.
  const renderWithPendingTransitionWrite = async <T,>(
    entries: { [key: string]: string },
    initialValue: T,
    pendingValue: T,
  ) => {
    const fake = createFakeAsyncStorage(entries, 0, 'unreported')
    const [usePendingState] = createAsyncPersistedState('pendingKey', fake.asyncStorage)
    const addListener = jest.spyOn(fake.asyncStorage.onChanged, 'addListener')
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    const controls = {
      setItemKey: (_: string): void => undefined,
      setIsSuspended: (_: boolean): void => undefined,
      setTick: (_: number): void => undefined,
      setValue: (async () => undefined) as UsePersistedState<T>[1],
      shownValue: undefined as T | undefined,
    }
    const Holder = () => {
      const [itemKey, setKey] = useState('a')
      const [isSuspended, setSuspended] = useState(false)
      const [tick, setTickState] = useState(0)
      const [value, setPersisted] = usePendingState<T>(itemKey, initialValue)

      controls.setItemKey = setKey
      controls.setIsSuspended = setSuspended
      controls.setTick = setTickState
      controls.setValue = setPersisted
      controls.shownValue = value

      return (
        <>
          <span data-testid="value">{`${JSON.stringify(value)}|${tick}`}</span>
          <Suspense fallback={null}>{isSuspended && <Suspender />}</Suspense>
        </>
      )
    }

    render(<Holder />)

    await flushPendingWork()

    act(() => {
      startTransition(() => {
        controls.setIsSuspended(true)
        void controls.setValue(pendingValue)
      })
    })

    await flushPendingWork()

    fake.holdReads()

    return { ...fake, addListener, controls }
  }

  test('reads the new key once and keeps the setter, the subscription and the caller value', async () => {
    const { addListener, controls, get, releaseReads } = await renderWithPendingTransitionWrite(
      { [entryKey]: JSON.stringify({ a: { n: 1 }, b: { n: 3 } }) },
      { n: 0 },
      { n: 9 },
    )
    const readsBeforeKeyChange = get.mock.calls.length
    const subscriptionsBeforeKeyChange = addListener.mock.calls.length

    act(() => {
      controls.setItemKey('b')
    })

    // The load asks for its read behind the factory's write queue, a few microtasks after it starts.
    await flushPendingWork()
    await act(async () => {
      releaseReads(1)
    })

    // A hook that sets its key while rendering replays on a state that still holds `a`, renews its record
    // on every such render and loads `b` again each time: more reads, more subscriptions, and `b` never
    // shows what storage holds.
    expect(get.mock.calls.length - readsBeforeKeyChange).toBe(1)
    expect(addListener.mock.calls.length - subscriptionsBeforeKeyChange).toBe(1)
    expect(screen.getByTestId('value')).toHaveTextContent('{"n":3}|0')

    const setterForB = controls.setValue
    const written = { n: 4 }

    act(() => {
      void setterForB(written)
    })

    expect(controls.shownValue).toBe(written)
    expect(controls.setValue).toBe(setterForB)
    expect(addListener.mock.calls.length - subscriptionsBeforeKeyChange).toBe(1)
  })

  test('keeps a value a held-back transition set for the new key out of an urgent render', async () => {
    // The transition below that sets 7 joins the one already held back for good, so 7 never commits, though
    // it moves the record's latest value. An urgent render shows what urgent updates produced, 3. Fails if
    // the key change is dispatched during render, carrying the record's latest value into that render.
    const { controls, releaseReads } = await renderWithPendingTransitionWrite(
      { [entryKey]: JSON.stringify({ a: 1, b: 3 }) },
      0,
      9,
    )

    act(() => {
      controls.setItemKey('b')
    })

    // The load asks for its read behind the factory's write queue, a few microtasks after it starts.
    await flushPendingWork()
    await act(async () => {
      releaseReads(1)
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3|0')

    const setterForB = controls.setValue

    act(() => {
      startTransition(() => {
        void setterForB(7)
      })
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3|0')

    act(() => {
      controls.setTick(1)
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3|1')
  })
})

describe('a value a transition set but never committed', () => {
  beforeEach(() => {
    cleanup()
  })

  test('shows an urgent update to a value only a held-back transition reached', async () => {
    // Fails if a value equal to the record's latest value is skipped instead of dispatched: the transition
    // that set it may never commit (#990 root cause 6).
    const { asyncStorage } = createFakeAsyncStorage({}, 0, 'unreported')
    const [useHeldState] = createAsyncPersistedState('neverCommitted', asyncStorage)
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    let setValue: UsePersistedState<number>[1] = async () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined
    const Holder = () => {
      const [value, setPersisted] = useHeldState('count', 0)
      const [isSuspended, setSuspended] = useState(false)

      setValue = setPersisted
      setIsSuspended = setSuspended

      return (
        <>
          <span data-testid="value">{value}</span>
          <Suspense fallback={null}>{isSuspended && <Suspender />}</Suspense>
        </>
      )
    }

    render(<Holder />)

    await flushPendingWork()

    await act(async () => {
      startTransition(() => {
        setIsSuspended(true)
        void setValue(5)
      })
    })

    expect(screen.getByTestId('value')).toHaveTextContent('0')

    await act(async () => {
      await setValue(5)
    })

    // The transition that set 5 may never commit, so an urgent 5 must show now, as it would with `useState`.
    expect(screen.getByTestId('value')).toHaveTextContent('5')
  })
})

describe('a value set while rendering a transition React discards', () => {
  test('shows an urgent update to the value a discarded render clamped to', async () => {
    // The held-back render clamps the page to 3 and is thrown away; the update it made goes with it, but
    // the state that render reached is what React would compute a `useState` update against ahead of
    // render, so an urgent 3 would look like no change. Fails if the held value is kept in `useState`
    // with an updater instead of a reducer (#990 root cause 4).
    const entryKey = 'persisted_state_hook:discardedClamp'
    const { asyncStorage } = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ page: 5 }) }, 0, 'unreported')
    const [useClampedState] = createAsyncPersistedState('discardedClamp', asyncStorage)
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    let setPage: UsePersistedState<number>[1] = async () => undefined
    const Pager = ({ max }: { max: number }) => {
      const [page, setPersisted] = useClampedState('page', 0)

      setPage = setPersisted

      if (page > max) void setPersisted(max)

      return <span data-testid="value">{page}</span>
    }
    let setMax: (max: number) => void = () => undefined
    const Parent = () => {
      const [max, setMaxState] = useState(10)

      setMax = setMaxState

      return (
        <Suspense fallback={null}>
          <Pager max={max} />
          {max < 10 && <Suspender />}
        </Suspense>
      )
    }

    render(<Parent />)

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('5')

    await act(async () => {
      startTransition(() => setMax(3))
    })

    expect(screen.getByTestId('value')).toHaveTextContent('5')

    await act(async () => {
      await setPage(3)
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3')
  })
})

describe('a setter called from a layout effect in the commit that changes the key', () => {
  const entryKey = 'persisted_state_hook:layoutCall'

  beforeEach(() => {
    cleanup()
  })

  const renderLayoutCall = (call: (setCount: UsePersistedState<number>[1]) => void) => {
    const fake = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 1, b: 10 }) }, 0, 'unreported')
    const [useLayoutCallState] = createAsyncPersistedState('layoutCall', fake.asyncStorage)
    const Child = ({ itemKey, setCount }: { itemKey: string; setCount: UsePersistedState<number>[1] }) => {
      useLayoutEffect(() => {
        if (itemKey === 'b') call(setCount)
      }, [itemKey, setCount])

      return null
    }
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [count, setCount] = useLayoutCallState(itemKey, 0)

      return (
        <>
          <span data-testid="value">{`${itemKey}:${count}`}</span>
          <Child itemKey={itemKey} setCount={setCount} />
        </>
      )
    }

    return { ...fake, Holder }
  }

  test('shows a plain value for the new key before it has loaded', async () => {
    // Reads are held, so neither the load nor a read can supply what is shown: it comes from the setter
    // alone, applied to the visit of `b` being committed. Fails if that setter is not routed to its own
    // record before its key commits, or if the key action carries what the render read.
    const { holdReads, stored, Holder } = renderLayoutCall(setCount => {
      void setCount(5)
    })
    const { rerender } = render(<Holder itemKey="a" />)

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('a:1')

    holdReads()

    act(() => {
      rerender(<Holder itemKey="b" />)
    })

    expect(screen.getByTestId('value')).toHaveTextContent('b:5')
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 1, b: 10 })
  })

  test('starts an updater for the new key from storage, shown once its write runs', async () => {
    // Before `b` has a value applied, an updater has nothing of this visit to start from, so it waits for
    // what storage holds rather than starting from `initialValue`. Fails if the visit's own updater is
    // applied at once from `initialValue` (b:1, then stored 1).
    const { holdReads, releaseReads, stored, Holder } = renderLayoutCall(setCount => {
      void setCount(previous => previous + 1)
    })
    const { rerender } = render(<Holder itemKey="a" />)

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('a:1')

    holdReads()

    act(() => {
      rerender(<Holder itemKey="b" />)
    })

    expect(screen.getByTestId('value')).toHaveTextContent('b:0')
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 1, b: 10 })

    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('b:11')
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 1, b: 11 })
  })
})

describe('a key change made before the state caught up with the previous one', () => {
  const entryKey = 'persisted_state_hook:secondKeyChange'

  beforeEach(() => {
    cleanup()
  })

  test('is committed, so the setter for the newest key changes what the hook shows', async () => {
    // The parent's layout effect turns `b` into `c` in the commit that brought `b`. The state is behind
    // the key on both renders, so only the record the render shows tells the hook that `c` still has to
    // be committed.
    const { asyncStorage, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 1, b: 2, c: 3 }) },
      0,
      'unreported',
    )
    const [useSecondKeyState] = createAsyncPersistedState('secondKeyChange', asyncStorage)
    let setter: UsePersistedState<number>[1] = async () => undefined
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [value, setValue] = useSecondKeyState(itemKey, 0)

      setter = setValue

      return <span data-testid="value">{`${itemKey}:${value}`}</span>
    }
    const Parent = ({ requestedKey }: { requestedKey: string }) => {
      const [redirectedKey, setRedirectedKey] = useState<string>()
      const itemKey = redirectedKey ?? requestedKey

      useLayoutEffect(() => {
        if (itemKey === 'b') setRedirectedKey('c')
      }, [itemKey])

      return <Holder itemKey={itemKey} />
    }

    const { rerender } = render(<Parent requestedKey="a" />)

    await flushPendingWork()

    rerender(<Parent requestedKey="b" />)

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('c:3')

    await act(async () => {
      await setter(30)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 1, b: 2, c: 30 })
    expect(screen.getByTestId('value')).toHaveTextContent('c:30')
  })
})

describe('the commits a key change costs', () => {
  const entryKey = 'persisted_state_hook:commits'

  beforeEach(() => {
    cleanup()
  })

  test('are at most two before the new key loads, with the record and its setter kept', async () => {
    // The key change is committed by one update from the hook's layout effect, dispatched only while the
    // state is behind the key. That update carries the record the render showed, the very object, so the
    // setter returned by the first render with the new key is the one kept and the subscription stays put.
    // Fails if the key action is dispatched on every layout effect, or carries a copy of the record: each
    // adds commits.
    const { asyncStorage, holdReads } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 1, b: 2 }) },
      0,
      'unreported',
    )
    const [useCommitState] = createAsyncPersistedState('commits', asyncStorage)
    const addListener = jest.spyOn(asyncStorage.onChanged, 'addListener')
    let commits = 0
    const settersForB = new Set<UsePersistedState<number>[1]>()
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [value, setValue] = useCommitState(itemKey, 0)

      if (itemKey === 'b') settersForB.add(setValue)

      return <span data-testid="value">{value}</span>
    }
    const tree = (itemKey: string) => (
      <Profiler
        id="holder"
        onRender={() => {
          commits += 1
        }}
      >
        <Holder itemKey={itemKey} />
      </Profiler>
    )

    const { rerender } = render(tree('a'))

    await flushPendingWork()

    holdReads()
    commits = 0

    const subscriptionsBeforeKeyChange = addListener.mock.calls.length

    act(() => {
      rerender(tree('b'))
    })

    expect(screen.getByTestId('value')).toHaveTextContent('0')
    expect(commits).toBeLessThanOrEqual(2)
    expect(settersForB.size).toBe(1)
    expect(addListener.mock.calls.length - subscriptionsBeforeKeyChange).toBe(1)
  })
})

describe('a setter kept while the key changes and changes back', () => {
  const entryKey = 'persisted_state_hook:roundTrip'

  beforeEach(() => {
    cleanup()
  })

  const mountRoundTripHook = (entries: { [key: string]: string }, initialValue = 0) => {
    const fake = createFakeAsyncStorage(entries, 0, 'unreported')
    const [useRoundTripState] = createAsyncPersistedState('roundTrip', fake.asyncStorage)
    const hook = renderHook(({ itemKey }) => useRoundTripState<number>(itemKey, initialValue), {
      initialProps: { itemKey: 'a' },
    })

    return { ...fake, hook }
  }

  test('still derives from and shows its key', async () => {
    const { hook, stored } = mountRoundTripHook({ [entryKey]: JSON.stringify({ a: 10 }) })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    hook.rerender({ itemKey: 'a' })

    await flushPendingWork()

    await act(async () => {
      await hook.result.current[1](15)
    })

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    // The kept setter belongs to `a`, the key shown again, so it starts from what `a` holds now and the
    // hook shows its result; neither may come from the visit of `a` the setter was returned for.
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 16 })
    expect(hook.result.current[0]).toBe(16)
  })

  test('derives from what storage holds when the visit it returned to has not loaded yet', async () => {
    // The return visit shows its initial value until it loads. A setter kept from the first visit has no
    // value of this visit to start from: starting from the initial 0 would store a: 1 over the 10 stored,
    // and the load would then yield to it. One render earlier, while `b` was shown, it started from storage.
    const { hook, holdReads, releaseReads, stored } = mountRoundTripHook({ [entryKey]: JSON.stringify({ a: 10 }) })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    holdReads()
    hook.rerender({ itemKey: 'a' })

    await flushPendingWork()

    let write: Promise<void> | void

    act(() => {
      write = keptSetter(previous => previous + 1)
    })

    await act(async () => {
      releaseReads()
      await write
    })
    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 11 })
    expect(hook.result.current[0]).toBe(11)
  })

  test('derives from what storage holds for a key the hook has not committed', async () => {
    const { hook, stored } = mountRoundTripHook({ [entryKey]: JSON.stringify({ a: 10 }) })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await act(async () => {
      await hook.result.current[1](20)
    })

    // Another writer moves `a` on while this hook shows `b`, so nothing in the hook follows it. Fails if a
    // setter for a key the hook has not committed starts from its record's memory, which holds 10.
    stored[entryKey] = JSON.stringify({ a: 30, b: 20 })

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 31, b: 20 })
    expect(hook.result.current[0]).toBe(20)
  })

  test('falls back to the initial value given with its own key once storage no longer holds it', async () => {
    // Deriving from the earlier visit's memory, which last held 5, would store a: 6.
    const { hook, stored } = mountRoundTripHook({}, 100)

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    await act(async () => {
      await keptSetter(5)
    })

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    stored[entryKey] = JSON.stringify({})

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 101 })
  })

  test('rejects for an entry it cannot read before calling the updater, leaving the entry', async () => {
    const { hook, stored } = mountRoundTripHook({ [entryKey]: JSON.stringify({ a: 1 }) })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    // Fails if the entry is not parsed before the updater runs: the updater would run on the fallback.
    stored[entryKey] = 'not json'

    const updater = jest.fn((previous: number) => previous + 1)
    let rejection: unknown

    await act(async () => {
      await Promise.resolve(keptSetter(updater)).catch((err: unknown) => {
        rejection = err
      })
    })

    expect(rejection).toBeInstanceOf(Error)
    expect(updater).not.toHaveBeenCalled()
    expect(stored[entryKey]).toBe('not json')
  })

  test('rejects for an entry it cannot read when given a plain value, leaving the entry', async () => {
    const { hook, stored } = mountRoundTripHook({ [entryKey]: JSON.stringify({ a: 1 }) })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    // A plain value needs no base, so the entry is first parsed by the write itself; that write must still
    // reject rather than replace the entry it cannot read.
    stored[entryKey] = 'not json'

    let rejection: unknown

    await act(async () => {
      await Promise.resolve(keptSetter(5)).catch((err: unknown) => {
        rejection = err
      })
    })

    expect(rejection).toBeInstanceOf(Error)
    expect(stored[entryKey]).toBe('not json')
  })

  test('lands after the writes queued before it, so neither loses the other', async () => {
    const { hook, stored } = mountRoundTripHook({ [entryKey]: JSON.stringify({ a: 10 }) })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await act(async () => {
      await hook.result.current[1](20)
    })

    const setterForB = hook.result.current[1]

    // Both start before either has read the entry; read-merge-write on one shared entry keeps both only
    // when the second reads after the first has written.
    await act(async () => {
      const writeForB = setterForB(40)

      await keptSetter(previous => previous + 1)
      await writeForB
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 11, b: 40 })
  })

  test('keeps a write to another key made while its updater runs', async () => {
    const { hook, stored } = mountRoundTripHook({ [entryKey]: JSON.stringify({ a: 10 }) })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await act(async () => {
      await hook.result.current[1](20)
    })

    const setterForB = hook.result.current[1]

    // The write the updater makes to `b` queues behind this one; a write made outside the queue would read
    // the entry before it and put the earlier `b` back.
    await act(async () => {
      await keptSetter(previous => {
        void setterForB(40)

        return previous + 1
      })
    })

    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 11, b: 40 })
    expect(hook.result.current[0]).toBe(40)
  })
})

describe('a report still being checked when its visit ends', () => {
  const entryKey = 'persisted_state_hook:visitEnds'

  beforeEach(() => {
    cleanup()
  })

  test('does not reach a later visit of the same key', async () => {
    // Each visit's run effect opens a run and its cleanup ends it; a check started in an ended run applies
    // nothing. The same run ends on unmount, so a check that settles after it applies nothing either:
    // React 18 and 19 drop such an update without a trace, so that case has no test of its own.
    const { asyncStorage, holdReads, pendingReadCount, releaseRead, writeExternally } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 1 }) },
      0,
      'unreported',
    )
    const [useVisitState] = createAsyncPersistedState('visitEnds', asyncStorage)
    const hook = renderHook(({ itemKey }) => useVisitState<number>(itemKey, 0), { initialProps: { itemKey: 'a' } })

    await flushPendingWork()

    expect(hook.result.current[0]).toBe(1)

    holdReads()

    // The first visit starts checking this report; its read, which sees `a: 2`, is held until the end.
    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 2 }) })
    })

    await flushPendingWork()

    expect(pendingReadCount()).toBe(1)

    hook.rerender({ itemKey: 'b' })
    hook.rerender({ itemKey: 'a' })

    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 3 }) })
    })

    await flushPendingWork()

    const firstVisitCheck = 0
    const firstLaterRead = 1

    // Every later read settles: the loads, and the return visit's own check of `a: 3`.
    await act(async () => {
      while (pendingReadCount() > firstLaterRead) releaseRead(firstLaterRead)
    })

    expect(hook.result.current[0]).toBe(3)

    // Storage held what the first visit's report described when its check read it, so only the end of
    // that visit keeps the check from applying it.
    await act(async () => {
      releaseRead(firstVisitCheck)
    })

    expect(hook.result.current[0]).toBe(3)
  })

  test('does not apply after <Activity> hides the hook and shows it again', async () => {
    // Hiding ends the visit's run and showing opens another. A check has to keep the run it started in:
    // taking the record's run when it settles would find the new one open and apply the older report.
    const { asyncStorage, holdReads, pendingReadCount, releaseRead, writeExternally } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ k: 1 }) },
      0,
      'unreported',
    )
    const [useActivityState] = createAsyncPersistedState('visitEnds', asyncStorage)
    const Shown = () => {
      const [value] = useActivityState<number>('k', 0)

      return <div role="status">{String(value)}</div>
    }
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <Shown />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await flushPendingWork()

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 2 }) })
    })

    await flushPendingWork()

    expect(pendingReadCount()).toBe(1)

    rerender(tree('hidden'))

    await flushPendingWork()

    // Hidden, the hook has no subscription, so this change reaches it only through the load on showing.
    writeExternally({ [entryKey]: JSON.stringify({ k: 3 }) })

    rerender(tree('visible'))

    const checkBeforeHide = 0
    const firstReadAfterShow = 1

    await flushPendingWork()
    await act(async () => {
      while (pendingReadCount() > firstReadAfterShow) releaseRead(firstReadAfterShow)
    })

    expect(screen.getByRole('status').textContent).toBe('3')

    await act(async () => {
      releaseRead(checkBeforeHide)
    })

    expect(screen.getByRole('status').textContent).toBe('3')
  })
})

describe('a report checked while a setter kept from an earlier visit writes the key shown again', () => {
  test('yields to that write, which is counted on the record it is for', async () => {
    // The kept setter acts on the return visit's record. Counting its write on the record it was returned
    // for leaves the check of an older report unaware of it, and the report's 2 is shown over the 5 stored.
    const entryKey = 'persisted_state_hook:keptWrite'
    const { asyncStorage, holdReads, pendingReadCount, releaseRead, releaseReads, stored, writeExternally } =
      createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 1 }) }, 0, 'unreported')
    const [useKeptWriteState] = createAsyncPersistedState('keptWrite', asyncStorage)
    const hook = renderHook(({ itemKey }) => useKeptWriteState<number>(itemKey, 0), { initialProps: { itemKey: 'a' } })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    hook.rerender({ itemKey: 'a' })

    await flushPendingWork()

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 2 }) })
    })

    await flushPendingWork()

    expect(pendingReadCount()).toBe(1)

    let write: Promise<void> | void

    act(() => {
      write = keptSetter(5)
    })

    const reportCheck = 0

    await flushPendingWork()
    await act(async () => {
      releaseRead(reportCheck)
    })
    await act(async () => {
      releaseReads()
      await write
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 5 })
    expect(hook.result.current[0]).toBe(5)
  })
})

describe('sets on a return visit, made around the update a kept setter has waiting', () => {
  const entryKey = 'persisted_state_hook:waitingSets'

  beforeEach(() => {
    cleanup()
  })

  // Mounts on `a` with `a: 10`, returns to `a` by way of `b` with every read held, so the return visit has
  // not loaded, and starts a kept setter's updater, which waits for the entry.
  const startWaitingUpdate = async () => {
    const fake = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 10 }) }, 0, 'unreported')
    const [useWaitingState] = createAsyncPersistedState('waitingSets', fake.asyncStorage)
    const hook = renderHook(({ itemKey }) => useWaitingState<number>(itemKey, 0), { initialProps: { itemKey: 'a' } })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    fake.holdReads()
    hook.rerender({ itemKey: 'a' })

    await flushPendingWork()

    const writes: (Promise<void> | void)[] = []

    act(() => {
      writes.push(keptSetter(previous => previous + 1))
    })

    const settle = async (): Promise<void> => {
      await act(async () => {
        fake.releaseReads()
        await Promise.all(writes)
      })
      await flushPendingWork()
    }

    return { ...fake, hook, keptSetter, writes, settle }
  }

  test('show and store the value set last, whichever setter set it', async () => {
    // Fails if the waiting update applies when its turn comes while later sets apply at once: the hook
    // would show 11 for good while storage holds the 7 set after it.
    const { hook, settle, stored, writes } = await startWaitingUpdate()

    act(() => {
      writes.push(hook.result.current[1](7))
    })

    await settle()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 7 })
    expect(hook.result.current[0]).toBe(7)

    let nextWrite: Promise<void> | void

    // With nothing waiting any more, a set applies at once again, before its write lands.
    act(() => {
      nextWrite = hook.result.current[1](previous => previous + 1)
    })

    expect(hook.result.current[0]).toBe(8)

    await act(async () => {
      await nextWrite
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 8 })
  })

  test('apply a plain value the kept setter sets after its own updater in that order', async () => {
    const { hook, keptSetter, settle, stored, writes } = await startWaitingUpdate()

    act(() => {
      writes.push(keptSetter(5))
    })

    await settle()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 5 })
    expect(hook.result.current[0]).toBe(5)
  })

  test('start an updater of the visit shown from the waiting update it follows', async () => {
    // Fails if the visit's own updater runs at once on the initial 0 while the kept setter's update waits:
    // it would store 1, and the 11 shown would never be stored.
    const { hook, settle, stored, writes } = await startWaitingUpdate()

    act(() => {
      writes.push(hook.result.current[1](previous => previous + 1))
    })

    await settle()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
    expect(hook.result.current[0]).toBe(12)
  })

  test('start a second kept updater from the first, though the load has shown a value in between', async () => {
    // The load settles first and shows 10. Fails if the second updater, finding a value applied, runs at
    // once on that 10 while the first still waits: both would store 11.
    const { hook, keptSetter, pendingReadCount, releaseRead, settle, stored, writes } = await startWaitingUpdate()

    await flushPendingWork()

    const returnVisitLoad = 0

    // The return visit's load, then the kept updater's turn in the write queue.
    expect(pendingReadCount()).toBe(2)

    await act(async () => {
      releaseRead(returnVisitLoad)
    })

    expect(hook.result.current[0]).toBe(10)

    act(() => {
      writes.push(keptSetter(previous => previous + 1))
    })

    await settle()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
    expect(hook.result.current[0]).toBe(12)
  })

  test('apply a plain value from a kept setter at once when nothing waits', async () => {
    // A plain value needs no base, so it does not wait for storage even before the visit has loaded.
    const fake = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 10 }) }, 0, 'unreported')
    const [useWaitingState] = createAsyncPersistedState('waitingSets', fake.asyncStorage)
    const hook = renderHook(({ itemKey }) => useWaitingState<number>(itemKey, 0), { initialProps: { itemKey: 'a' } })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    fake.holdReads()
    hook.rerender({ itemKey: 'a' })

    await flushPendingWork()

    let write: Promise<void> | void

    act(() => {
      write = keptSetter(5)
    })

    expect(hook.result.current[0]).toBe(5)

    await act(async () => {
      fake.releaseReads()
      await write
    })

    expect(JSON.parse(fake.stored[entryKey])).toEqual({ a: 5 })
    expect(hook.result.current[0]).toBe(5)
  })

  test('chain two kept updaters, each starting from the one before', async () => {
    const { hook, keptSetter, settle, stored, writes } = await startWaitingUpdate()

    act(() => {
      writes.push(keptSetter(previous => previous + 1))
    })

    await settle()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
    expect(hook.result.current[0]).toBe(12)
  })
})

describe('an update that waits for storage, for a visit that has ended or never ran', () => {
  const entryKey = 'persisted_state_hook:waitingVisit'

  beforeEach(() => {
    cleanup()
  })

  test('does not reach a later visit of the same key, though it was set before its visit ran', async () => {
    // A child's layout effect sets the updater in the commit that moves to `b`, before the visit's run
    // effect. Fails if the update, finding no run when it was set, applies whenever its turn comes: the
    // later visit of `b` would show 1 for good while storage holds the 7 set after it.
    const { asyncStorage, holdReads, releaseReads, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 1 }) },
      0,
      'unreported',
    )
    const [useWaitingVisitState] = createAsyncPersistedState('waitingVisit', asyncStorage)
    const writes: (Promise<void> | void)[] = []
    let hasSetFromChild = false
    let setter: UsePersistedState<number>[1] = async () => undefined
    const Child = ({ itemKey, setCount }: { itemKey: string; setCount: UsePersistedState<number>[1] }) => {
      useLayoutEffect(() => {
        if (itemKey !== 'b' || hasSetFromChild) return

        hasSetFromChild = true
        writes.push(setCount(previous => previous + 1))
      }, [itemKey, setCount])

      return null
    }
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [count, setCount] = useWaitingVisitState(itemKey, 0)

      setter = setCount

      return (
        <>
          <span data-testid="value">{`${itemKey}:${count}`}</span>
          <Child itemKey={itemKey} setCount={setCount} />
        </>
      )
    }

    holdReads()

    const { rerender } = render(<Holder itemKey="a" />)

    for (const itemKey of ['b', 'c', 'b']) {
      act(() => {
        rerender(<Holder itemKey={itemKey} />)
      })

      await flushPendingWork()
    }

    act(() => {
      writes.push(setter(7))
    })

    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 1, b: 7 })
    expect(screen.getByTestId('value')).toHaveTextContent('b:7')
  })

  test('does not reach a later visit of the same key', async () => {
    // Fails if the update applies once its visit has ended: the return visit would show 11 while storage
    // holds the 7 set after it.
    const { asyncStorage, holdReads, releaseReads, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 10 }) },
      0,
      'unreported',
    )
    const [useWaitingVisitState] = createAsyncPersistedState('waitingVisit', asyncStorage)

    holdReads()

    const hook = renderHook(({ itemKey }) => useWaitingVisitState<number>(itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })

    await flushPendingWork()

    const writes: (Promise<void> | void)[] = []

    act(() => {
      writes.push(hook.result.current[1](previous => previous + 1))
    })

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    hook.rerender({ itemKey: 'a' })

    await flushPendingWork()

    act(() => {
      writes.push(hook.result.current[1](7))
    })

    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 7 })
    expect(hook.result.current[0]).toBe(7)
  })

  test('leaves its value as the base of a setter kept past unmount', async () => {
    // The hook unmounts while the update waits; its turn then stores 11. A setter kept past unmount still
    // acts on that record. Fails if a turn that finds the visit's run ended takes nothing: the kept setter's
    // updater would start from the 10 loaded before, and store 11 over the 11, losing a write.
    const { asyncStorage, holdReads, releaseRead, releaseReads, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 10 }) },
      0,
      'unreported',
    )
    const [useWaitingVisitState] = createAsyncPersistedState('waitingVisit', asyncStorage)

    holdReads()

    const hook = renderHook(() => useWaitingVisitState<number>('a', 0))

    await flushPendingWork()

    let write: Promise<void> | void

    act(() => {
      write = hook.result.current[1](previous => previous + 1)
    })

    await flushPendingWork()

    const load = 0

    await act(async () => {
      releaseRead(load)
    })

    expect(hook.result.current[0]).toBe(10)

    const keptSetter = hook.result.current[1]

    hook.unmount()

    await act(async () => {
      releaseReads()
      await write
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 11 })

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
  })

  test('set during a render React discards, does not reach a later visit of that key', async () => {
    // The transition to `beta` is held back and thrown away; the updater set while rendering it waits for
    // a visit that never runs. Fails if it applies at its turn: the visit of `beta` committed afterwards
    // would show 51 while storage holds the 7 set after it.
    const { asyncStorage, holdReads, releaseReads, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ alpha: 5, beta: 50 }) },
      0,
      'unreported',
    )
    const [useWaitingVisitState] = createAsyncPersistedState('waitingVisit', asyncStorage)
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    const writes: (Promise<void> | void)[] = []
    let hasSetWhileRendering = false
    let setter: UsePersistedState<number>[1] = async () => undefined
    let suspendedRenders = 0
    const Consumer = ({ itemKey }: { itemKey: string }) => {
      const [count, setCount] = useWaitingVisitState<number>(itemKey, 0)

      if (itemKey === 'beta' && !hasSetWhileRendering) {
        hasSetWhileRendering = true
        writes.push(setCount(previous => previous + 1))
      }

      setter = setCount

      return <span data-testid="value">{`${itemKey}:${count}`}</span>
    }
    const CountedSuspender = () => {
      suspendedRenders += 1

      return <Suspender />
    }
    let setView: (view: { itemKey: string; isSuspended: boolean }) => void = () => undefined
    const Parent = () => {
      const [view, setViewState] = useState({ itemKey: 'alpha', isSuspended: false })

      setView = setViewState

      return (
        <Suspense fallback={<span data-testid="fallback" />}>
          <Consumer itemKey={view.itemKey} />
          {view.isSuspended && <CountedSuspender />}
        </Suspense>
      )
    }

    render(<Parent />)

    await flushPendingWork()

    holdReads()

    await act(async () => {
      startTransition(() => setView({ itemKey: 'beta', isSuspended: true }))
    })

    expect(suspendedRenders).toBeGreaterThan(0)
    expect(hasSetWhileRendering).toBe(true)
    expect(screen.getByTestId('value')).toHaveTextContent('alpha:5')

    await act(async () => {
      setView({ itemKey: 'beta', isSuspended: false })
    })

    act(() => {
      writes.push(setter(7))
    })

    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 5, beta: 7 })
    expect(screen.getByTestId('value')).toHaveTextContent('beta:7')
  })
})

describe('an update that waits for storage while its visit is paused or run again', () => {
  const entryKey = 'persisted_state_hook:pausedVisit'

  beforeEach(() => {
    cleanup()
  })

  // Mounts inside `<Activity>` with every read held and sets an updater, which waits; then lets only the
  // load's read settle, so the hook shows 10 and the update's turn is still to come.
  const startUnderActivity = async () => {
    const fake = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 10 }) }, 0, 'unreported')
    const [usePausedState] = createAsyncPersistedState('pausedVisit', fake.asyncStorage)
    let setter: UsePersistedState<number>[1] = async () => undefined
    const Holder = () => {
      const [count, setCount] = usePausedState<number>('a', 0)

      setter = setCount

      return <span data-testid="value">{count}</span>
    }
    const view = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <Holder />
      </React.Activity>
    )

    fake.holdReads()

    const { rerender } = render(view('visible'))

    await flushPendingWork()

    const writes: (Promise<void> | void)[] = []

    act(() => {
      writes.push(setter(previous => previous + 1))
    })

    await flushPendingWork()

    const load = 0

    // The load, then the update's turn in the write queue.
    expect(fake.pendingReadCount()).toBe(2)

    await act(async () => {
      fake.releaseRead(load)
    })

    expect(screen.getByTestId('value')).toHaveTextContent('10')

    // Hidden before the update's turn comes, which then lands while the hook is hidden.
    act(() => {
      rerender(view('hidden'))
    })

    await act(async () => {
      fake.releaseReads()
      await Promise.all(writes)
    })

    expect(JSON.parse(fake.stored[entryKey])).toEqual({ a: 11 })

    return {
      ...fake,
      writes,
      set: (newState: React.SetStateAction<number>) => setter(newState),
      show: () => rerender(view('visible')),
    }
  }

  test('keeps a value whose turn came while <Activity> hid the hook as the base of a set made while hidden', async () => {
    // Fails if the turn, finding the visit's run ended, leaves the record as it was: the updater set while
    // hidden would start from the 10 shown before, and store and show 11.
    const { set, show, stored } = await startUnderActivity()

    await act(async () => {
      await set(previous => previous + 1)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })

    act(() => {
      show()
    })

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('12')
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
  })

  test('keeps that value as the base of a set made after the hook is shown, before it loads again', async () => {
    // Fails as above: the updater set before the reload settles would start from 10, and the reload would
    // yield to it.
    const { holdReads, releaseReads, set, show, stored, writes } = await startUnderActivity()

    holdReads()

    act(() => {
      show()
    })

    await flushPendingWork()

    act(() => {
      writes.push(set(previous => previous + 1))
    })

    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
    expect(screen.getByTestId('value')).toHaveTextContent('12')
  })

  test.each([
    ['while it is shown', false],
    ['while <Activity> hides the hook', true],
  ])(
    'shows a value whose turn comes after <Activity> has hidden the hook and shown it again, set %s',
    async (_, isSetWhileHidden) => {
      // Every read is held, so both updates wait and their turns come after the hook is shown again, on the
      // same record with a new run. Fails if an update reads its record's run when it is set rather than at
      // its turn: it would find the first run ended, take the value without showing it, and the reload, which
      // started before that turn, would yield to it, leaving 0 shown while storage holds 22.
      const { asyncStorage, holdReads, releaseReads, stored } = createFakeAsyncStorage(
        { [entryKey]: JSON.stringify({ a: 10 }) },
        0,
        'unreported',
      )
      const [usePausedState] = createAsyncPersistedState('pausedVisit', asyncStorage)
      let setter: UsePersistedState<number>[1] = async () => undefined
      const Holder = () => {
        const [count, setCount] = usePausedState<number>('a', 0)

        setter = setCount

        return <span data-testid="value">{count}</span>
      }
      const view = (mode: 'visible' | 'hidden') => (
        <React.Activity mode={mode}>
          <Holder />
        </React.Activity>
      )

      holdReads()

      const { rerender } = render(view('visible'))

      await flushPendingWork()

      const writes: (Promise<void> | void)[] = []

      act(() => {
        writes.push(setter(previous => previous + 1))
      })

      if (!isSetWhileHidden) {
        act(() => {
          writes.push(setter(previous => previous * 2))
        })
      }

      act(() => {
        rerender(view('hidden'))
      })

      if (isSetWhileHidden) {
        act(() => {
          writes.push(setter(previous => previous * 2))
        })
      }

      act(() => {
        rerender(view('visible'))
      })

      await act(async () => {
        releaseReads()
        await Promise.all(writes)
      })
      await flushPendingWork()

      expect(JSON.parse(stored[entryKey])).toEqual({ a: 22 })
      expect(screen.getByTestId('value')).toHaveTextContent('22')
    },
  )

  test('shows a value whose turn comes after StrictMode has run the effects again', async () => {
    // StrictMode ends the first run of the effects and opens a second on the same record. Fails if the
    // visit's run is opened only once: the turn would find it ended and show nothing, and the second load
    // would never apply either.
    const { asyncStorage, holdReads, releaseReads, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 10 }) },
      0,
      'unreported',
    )
    const [useStrictPausedState] = createAsyncPersistedState('pausedVisit', asyncStorage)

    holdReads()

    const hook = renderHook(() => useStrictPausedState<number>('a', 0), { reactStrictMode: true })

    await flushPendingWork()

    let write: Promise<void> | void

    act(() => {
      write = hook.result.current[1](previous => previous + 1)
    })

    await act(async () => {
      releaseReads()
      await write
    })
    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 11 })
    expect(hook.result.current[0]).toBe(11)
  })
})

describe('an update whose turn comes before its visit has run its effects', () => {
  const entryKey = 'persisted_state_hook:beforeRun'

  test('is shown by the load the visit starts afterwards', async () => {
    // `act` flushes passive effects before the write queue's promises settle, so this runs on React's own
    // scheduler: the child's layout effect sets the updater in the mount commit, the queue settles in
    // microtasks, and the passive effects run in a later task. The order is asserted, so the case cannot
    // pass on another path.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const wasActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT
    const { asyncStorage, set, stored } = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 10 }) })
    const [useBeforeRunState] = createAsyncPersistedState('beforeRun', asyncStorage)
    const order: string[] = []
    let hasSetFromChild = false
    const Child = ({ setCount }: { setCount: UsePersistedState<number>[1] }) => {
      useLayoutEffect(() => {
        if (hasSetFromChild) return

        hasSetFromChild = true
        order.push('child layout effect')
        void setCount(previous => previous + 1)
      }, [setCount])

      return null
    }
    const Holder = () => {
      const [count, setCount] = useBeforeRunState<number>('a', 0)

      useEffect(() => {
        order.push(`holder passive effect, after ${set.mock.calls.length} write`)
      }, [])

      return (
        <>
          <span data-testid="beforeRun">{count}</span>
          <Child setCount={setCount} />
        </>
      )
    }
    const container = document.createElement('div')
    const root = createRoot(container)

    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false

    try {
      root.render(<Holder />)

      for (let tick = 0; tick < 50 && container.textContent !== '11'; tick += 1) {
        await new Promise(resolve => setTimeout(resolve, 0))
      }

      expect(order).toEqual(['child layout effect', 'holder passive effect, after 1 write'])
      expect(container.textContent).toBe('11')
      expect(JSON.parse(stored[entryKey])).toEqual({ a: 11 })
    } finally {
      root.unmount()
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment
    }
  })
})

describe('an updater set during a render React discards, for the key the hook shows', () => {
  test('waits for storage and is shown at its turn, as the visit it acts on is running', async () => {
    // The key does not change, so the setter acts on the committed visit, which has not loaded. Fails if
    // the update, being set in a render React threw away, is never shown: the hook would show the 5 the load
    // read while storage holds 6.
    const entryKey = 'persisted_state_hook:discardedSameKey'
    const { asyncStorage, holdReads, releaseReads, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ alpha: 5 }) },
      0,
      'unreported',
    )
    const [useDiscardedSameKeyState] = createAsyncPersistedState('discardedSameKey', asyncStorage)
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    const writes: (Promise<void> | void)[] = []
    let shouldSetWhileRendering = false
    let suspendedRenders = 0
    const Consumer = ({ tick }: { tick: number }) => {
      const [count, setCount] = useDiscardedSameKeyState<number>('alpha', 0)

      if (shouldSetWhileRendering && tick === 1) {
        shouldSetWhileRendering = false
        writes.push(setCount(previous => previous + 1))
      }

      return <span data-testid="value">{count}</span>
    }
    const CountedSuspender = () => {
      suspendedRenders += 1

      return <Suspender />
    }
    let setTick: (tick: number) => void = () => undefined
    const Parent = () => {
      const [tick, setTickState] = useState(0)

      setTick = setTickState

      return (
        <Suspense fallback={<span data-testid="fallback" />}>
          <Consumer tick={tick} />
          {tick === 1 && <CountedSuspender />}
        </Suspense>
      )
    }

    holdReads()
    render(<Parent />)

    await flushPendingWork()

    shouldSetWhileRendering = true

    await act(async () => {
      startTransition(() => setTick(1))
    })

    expect(suspendedRenders).toBeGreaterThan(0)
    expect(writes).toHaveLength(1)
    expect(screen.queryByTestId('fallback')).toBeNull()

    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 6 })
    expect(screen.getByTestId('value')).toHaveTextContent('6')
  })
})

describe('an updater queued behind one that waits for storage', () => {
  test('starts from the value the earlier one took, though its write failed', async () => {
    // Fails if the queued updater starts from storage at its turn: the failed write left 10 there, so it
    // would store and show 11 again instead of 12. The `1` holds the mount's load, so the record has taken
    // nothing and both updaters wait.
    const entryKey = 'persisted_state_hook:queuedUpdater'
    const { asyncStorage, releaseReads, set, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 10 }) },
      1,
      'unreported',
    )
    const [useQueuedState] = createAsyncPersistedState('queuedUpdater', asyncStorage)
    const hook = renderHook(() => useQueuedState<number>('a', 0))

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
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
    expect(hook.result.current[0]).toBe(12)

    // The held load yields to the values taken after it started.
    await act(async () => {
      releaseReads()
    })

    expect(hook.result.current[0]).toBe(12)
  })

  test('starts from the value the earlier one took, not from a change the hook has not applied', async () => {
    // Fails if the queued updater starts from storage at its turn: it would build on another writer's 20,
    // whose report the hook has not applied, and store 21 instead of 12.
    const entryKey = 'persisted_state_hook:queuedUpdaterReport'
    const { asyncStorage, deliverChanges, releaseReads, set, stored, writeExternally } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 10 }) },
      1,
      'queued',
    )
    const [useQueuedState] = createAsyncPersistedState('queuedUpdaterReport', asyncStorage)
    const hook = renderHook(() => useQueuedState<number>('a', 0))

    await flushPendingWork()

    const landWrite = set.getMockImplementation()

    if (!landWrite) throw new Error('the fake set has no implementation')

    // Another writer stores 20 right after the first update lands, before the queued one reads.
    set.mockImplementationOnce(async items => {
      await landWrite(items)
      writeExternally({ [entryKey]: JSON.stringify({ a: 20 }) })
    })

    let firstWrite: Promise<void> | void
    let secondWrite: Promise<void> | void

    act(() => {
      firstWrite = hook.result.current[1](previous => previous + 1)
      secondWrite = hook.result.current[1](previous => previous + 1)
    })

    await act(async () => {
      await firstWrite
      await secondWrite
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
    expect(hook.result.current[0]).toBe(12)

    // The report of 20 no longer describes storage, so it is dropped; the held load yields.
    await act(async () => {
      deliverChanges()
      releaseReads()
    })
    await flushPendingWork()

    expect(hook.result.current[0]).toBe(12)
  })
})

describe('a set that waits for storage on an entry that cannot be read', () => {
  const entryKey = 'persisted_state_hook:unreadableWaiting'
  let consoleError: jest.SpyInstance

  beforeEach(() => {
    cleanup()
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleError.mockRestore()
  })

  // Mounts with every read held, so the mount's load reads the unreadable entry behind nothing, and the
  // updater set after it waits for storage.
  const mountWithWaitingUpdater = async () => {
    const fake = createFakeAsyncStorage({ [entryKey]: 'not json' }, 0, 'unreported')
    const [useUnreadableState] = createAsyncPersistedState('unreadableWaiting', fake.asyncStorage)

    fake.holdReads()

    const hook = renderHook(() => useUnreadableState<number>('a', 0))

    await flushPendingWork()

    let updaterRejection: Promise<unknown> = Promise.resolve()

    act(() => {
      updaterRejection = Promise.resolve(hook.result.current[1](previous => previous + 1)).catch((err: unknown) => err)
    })

    return { ...fake, hook, updaterRejection }
  }

  test('is shown at its turn when it is a plain value, then rejects, leaving the entry', async () => {
    // Fails if a plain value is resolved against the entry before it applies: it would reject without
    // ever being shown, unlike a plain value set when nothing waits.
    const { hook, releaseReads, stored, updaterRejection } = await mountWithWaitingUpdater()
    let plainRejection: Promise<unknown> = Promise.resolve()

    act(() => {
      plainRejection = Promise.resolve(hook.result.current[1](5)).catch((err: unknown) => err)
    })

    expect(hook.result.current[0]).toBe(0)

    await act(async () => {
      releaseReads()
      await updaterRejection
      await plainRejection
    })

    expect(await updaterRejection).toBeInstanceOf(Error)
    expect(await plainRejection).toBeInstanceOf(Error)
    expect(hook.result.current[0]).toBe(5)
    expect(stored[entryKey]).toBe('not json')
  })

  test('stops holding later sets back once its write has failed', async () => {
    // Fails if the count of waiting updates is released only when a write lands: the plain value set after
    // the failed updater would wait behind the held read instead of being shown at once.
    const { hook, holdReads, releaseReads, stored, updaterRejection } = await mountWithWaitingUpdater()

    await act(async () => {
      releaseReads()
      await updaterRejection
    })

    expect(await updaterRejection).toBeInstanceOf(Error)

    holdReads()

    let plainRejection: Promise<unknown> = Promise.resolve()

    act(() => {
      plainRejection = Promise.resolve(hook.result.current[1](5)).catch((err: unknown) => err)
    })

    expect(hook.result.current[0]).toBe(5)

    await act(async () => {
      releaseReads()
      await plainRejection
    })

    expect(await plainRejection).toBeInstanceOf(Error)
    expect(stored[entryKey]).toBe('not json')
  })

  test('runs an updater queued behind a plain value on that value, then rejects, leaving the entry', async () => {
    // Fails if the updater starts from storage once a value is taken: it would reject reading the entry
    // without running, and the hook would keep showing 5. The load stays held until the end, so the plain
    // value is the only value the record has taken when the updater's turn comes.
    const { hook, pendingReadCount, releaseRead, releaseReads, stored, updaterRejection } =
      await mountWithWaitingUpdater()
    const secondUpdater = jest.fn((previous: number) => previous + 1)
    let plainRejection: Promise<unknown> = Promise.resolve()
    let secondRejection: Promise<unknown> = Promise.resolve()

    act(() => {
      plainRejection = Promise.resolve(hook.result.current[1](5)).catch((err: unknown) => err)
      secondRejection = Promise.resolve(hook.result.current[1](secondUpdater)).catch((err: unknown) => err)
    })

    await flushPendingWork()

    // Held: the load, then the read of whichever set's turn it is; each set reads only once the one ahead
    // of it has settled, so that read is always next to the load.
    const turnRead = 1

    expect(pendingReadCount()).toBe(2)

    await act(async () => {
      releaseRead(turnRead)
      await updaterRejection
    })
    await act(async () => {
      releaseRead(turnRead)
      await plainRejection
    })

    // The updater's turn comes once the plain value's write fails. It needs nothing from storage, so it
    // runs on 5 and is shown before its own read settles.
    expect(secondUpdater).toHaveBeenCalledTimes(1)
    expect(hook.result.current[0]).toBe(6)

    await act(async () => {
      releaseRead(turnRead)
      await secondRejection
    })

    expect(await updaterRejection).toBeInstanceOf(Error)
    expect(await plainRejection).toBeInstanceOf(Error)
    expect(await secondRejection).toBeInstanceOf(Error)
    expect(secondUpdater).toHaveBeenCalledTimes(1)
    expect(hook.result.current[0]).toBe(6)

    // The held load yields to the values taken after it started.
    await act(async () => {
      releaseReads()
    })

    expect(hook.result.current[0]).toBe(6)
    expect(stored[entryKey]).toBe('not json')
  })
})

describe('a report checked while a setter kept from an earlier visit waits for storage', () => {
  test('yields to that update, deciding only once the update has settled', async () => {
    // The return visit has not loaded, so the kept setter's updater waits for the entry. A report checked
    // meanwhile reads `a: 12` and settles while that update's read is still held. Deciding then would apply
    // 12, which the update is about to replace with 13.
    const entryKey = 'persisted_state_hook:waitingWrite'
    const { asyncStorage, holdReads, pendingReadCount, releaseRead, releaseReads, stored, writeExternally } =
      createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 10 }) }, 0, 'unreported')
    const [useWaitingState] = createAsyncPersistedState('waitingWrite', asyncStorage)
    const hook = renderHook(({ itemKey }) => useWaitingState<number>(itemKey, 0), { initialProps: { itemKey: 'a' } })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await flushPendingWork()

    holdReads()
    hook.rerender({ itemKey: 'a' })

    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 12 }) })
    })

    let write: Promise<void> | void

    act(() => {
      write = keptSetter(previous => previous + 1)
    })

    await flushPendingWork()

    // Held in this order: the return visit's load, the report check, the kept setter's read.
    const reportCheck = 1

    expect(pendingReadCount()).toBe(3)

    // Settled while the kept setter's read is still held, so the update has no value yet: the check reads
    // again behind it, and the return visit still shows its initial value.
    await act(async () => {
      releaseRead(reportCheck)
    })

    expect(hook.result.current[0]).toBe(0)

    // The list has shifted: the load, then the kept setter's read.
    const keptSetterRead = 1

    expect(pendingReadCount()).toBe(2)

    await act(async () => {
      releaseRead(keptSetterRead)
      await write
    })
    await act(async () => {
      releaseReads()
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 13 })
    expect(hook.result.current[0]).toBe(13)
  })
})

// Mounts with the load held, so the record has taken nothing and an updater waits. The load read `a: 10`.
const mountWithHeldLoad = async (entryName: string) => {
  const entryKey = `persisted_state_hook:${entryName}`
  const fake = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 10 }) }, 1, 'immediate')
  const [useReportedState] = createAsyncPersistedState(entryName, fake.asyncStorage)
  const hook = renderHook(() => useReportedState<number>('a', 0))

  await flushPendingWork()

  fake.holdReads()

  return { ...fake, entryKey, hook }
}

const setUpdater = (
  hook: { result: { current: UsePersistedState<number> } },
  updater: (previous: number) => number,
): Promise<unknown> => {
  let settled: Promise<unknown> = Promise.resolve()

  act(() => {
    settled = Promise.resolve(hook.result.current[1](updater)).catch((err: unknown) => err)
  })

  return settled
}

const failingUpdater = (): number => {
  throw new Error('updater failed')
}

describe('a report checked around a waiting update that fails before it has a value', () => {
  // Another writer stores 12 and reports it, then the update is set, so the check began before it.
  const checkBeforeFailingUpdate = async (entryName: string) => {
    const fake = await mountWithHeldLoad(entryName)

    act(() => {
      fake.writeExternally({ [fake.entryKey]: JSON.stringify({ a: 12 }) })
    })

    await flushPendingWork()

    const rejection = setUpdater(fake.hook, failingUpdater)

    await flushPendingWork()

    return { ...fake, rejection }
  }

  test('is applied when it settles while the update still waits', async () => {
    // Fails if the update counts against the check before it has a value. Also fails if the check decides
    // at once instead of reading again behind the update; the read count tells that apart.
    const { entryKey, get, hook, pendingReadCount, rejection, releaseRead, releaseReads, stored } =
      await checkBeforeFailingUpdate('whileWaiting')

    // Held in this order: the load, the report check, the update's read.
    const reportCheck = 1

    expect(pendingReadCount()).toBe(3)

    const readsBefore = get.mock.calls.length

    await act(async () => {
      releaseRead(reportCheck)
    })

    // The list has shifted: the load, then the update's read.
    const updateRead = 1

    await act(async () => {
      releaseRead(updateRead)
    })

    expect(await rejection).toBeInstanceOf(Error)

    // The check read again behind the update once it failed.
    expect(get.mock.calls.length - readsBefore).toBe(1)

    // The load settles first and shows its stale 10, then the check's second read shows 12.
    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(hook.result.current[0]).toBe(12)
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
  })

  test('is applied when it settles after the update has failed', async () => {
    // Fails if the update counts against the check before it has a value. The check would drop a report
    // storage still holds, the load would yield as well, and the hook would show its initial 0.
    const { entryKey, hook, pendingReadCount, rejection, releaseRead, releaseReads, stored } =
      await checkBeforeFailingUpdate('afterFailing')

    // Held in this order: the load, the report check, the update's read.
    const reportCheck = 1
    const updateRead = 2

    expect(pendingReadCount()).toBe(3)

    await act(async () => {
      releaseRead(updateRead)
    })

    expect(await rejection).toBeInstanceOf(Error)

    await act(async () => {
      releaseRead(reportCheck)
    })

    expect(hook.result.current[0]).toBe(12)

    // The load yields to the report taken after it began.
    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(hook.result.current[0]).toBe(12)
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
  })

  test('is applied when that update is queued behind an update whose write failed, set before the check', async () => {
    // Fails if the earlier update marks every set made so far as having a value. The failing update set
    // after the check began would then count as one, and the hook would keep the failed 11.
    const { entryKey, hook, pendingReadCount, releaseRead, releaseReads, set, stored, writeExternally } =
      await mountWithHeldLoad('behindFailedWrite')

    set.mockRejectedValueOnce(new Error('quota exceeded'))

    const firstWrite = setUpdater(hook, previous => previous + 1)

    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 12 }) })
    })

    await flushPendingWork()

    const rejection = setUpdater(hook, failingUpdater)

    // Held: the load, then the first update's read, which saw `a: 10` when it was made.
    const firstUpdateRead = 1

    expect(pendingReadCount()).toBe(2)

    await act(async () => {
      releaseRead(firstUpdateRead)
    })

    expect(await firstWrite).toBeInstanceOf(Error)
    expect(hook.result.current[0]).toBe(11)

    // Decided in this order: the failing update has no value, so the waiting count drops; the load yields
    // to the first update, set after it began; the check then takes 12 without reading again.
    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(await rejection).toBeInstanceOf(Error)
    expect(hook.result.current[0]).toBe(12)
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
  })

  test('stops reading again once its visit has ended', async () => {
    // Fails if the check reads again for a visit that has ended: the update a kept setter makes after the
    // unmount still waits, so the check would read once more behind it.
    const { get, hook, pendingReadCount, rejection, releaseRead, releaseReads } =
      await checkBeforeFailingUpdate('afterUnmount')
    const keptSetter = hook.result.current[1]

    // Held in this order: the load, the report check, the update's read.
    const reportCheck = 1

    expect(pendingReadCount()).toBe(3)

    // Settled while the update waits, so the check reads again behind it.
    await act(async () => {
      releaseRead(reportCheck)
    })

    hook.unmount()

    let laterWrite: Promise<unknown> = Promise.resolve()

    act(() => {
      laterWrite = Promise.resolve(keptSetter(previous => previous + 1)).catch((err: unknown) => err)
    })

    const readsBefore = get.mock.calls.length

    // The list has shifted: the load, then the first update's read.
    const updateRead = 1

    await act(async () => {
      releaseRead(updateRead)
      await rejection
    })

    // Held now: the load, the check's second read, the later update's read.
    const checkReread = 1

    expect(pendingReadCount()).toBe(3)

    // Settled while the later update still waits, for a visit that has ended.
    await act(async () => {
      releaseRead(checkReread)
    })
    await act(async () => {
      releaseReads()
      await laterWrite
    })
    await flushPendingWork()
    await act(async () => {
      releaseReads()
    })

    // The check's second read and the later update's read; no third read for the ended visit.
    expect(get.mock.calls.length - readsBefore).toBe(2)
  })
})

describe('a waiting update whose read fails', () => {
  test('stops counting as waiting, so a report is applied and a later plain value applies at once', async () => {
    // Fails if the waiting count drops only when a write is attempted: the update would count as waiting
    // for good, the check would read again instead of applying 12, and 5 would wait behind nothing.
    const { entryKey, get, hook, pendingReadCount, releaseRead, writeExternally } =
      await mountWithHeldLoad('failedRead')

    get.mockRejectedValueOnce(new Error('read failed'))

    const rejection = setUpdater(hook, previous => previous + 1)

    await flushPendingWork()

    expect(await rejection).toBeInstanceOf(Error)

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 12 }) })
    })

    await flushPendingWork()

    // Held in this order: the load, the report check.
    const reportCheck = 1

    expect(pendingReadCount()).toBe(2)

    const readsBefore = get.mock.calls.length

    await act(async () => {
      releaseRead(reportCheck)
    })

    expect(get.mock.calls.length - readsBefore).toBe(0)
    expect(hook.result.current[0]).toBe(12)

    act(() => {
      hook.result.current[1](5)
    })

    expect(hook.result.current[0]).toBe(5)
  })
})

describe('a set queued behind a waiting update whose read fails', () => {
  test.each([
    // Fails if a plain value is given only once the read settles: it would never be shown, unlike the same
    // plain value set when nothing waits.
    ['a plain value', 'queuedPlainFailedRead', 20, 20, 21],
    // An updater on a value the record took needs nothing from storage either.
    ['an updater on a value the record took', 'queuedUpdaterFailedRead', (previous: number) => previous * 2, 22, 23],
  ])('shows %s at its turn and rejects', async (_, entryName, newState, shownAtTurn, shownAfterIncrement) => {
    const { get, hook, pendingReadCount, releaseRead, releaseReads } = await mountWithHeldLoad(entryName)
    const firstWrite = setUpdater(hook, previous => previous + 1)

    await flushPendingWork()

    // Held: the load, then the first update's read. The queued set's read comes next, and fails.
    const firstUpdateRead = 1

    expect(pendingReadCount()).toBe(2)

    get.mockRejectedValueOnce(new Error('read failed'))

    let queuedWrite: Promise<unknown> = Promise.resolve()

    act(() => {
      queuedWrite = Promise.resolve(hook.result.current[1](newState)).catch((err: unknown) => err)
    })

    await act(async () => {
      releaseRead(firstUpdateRead)
      await firstWrite
      await queuedWrite
    })

    expect(await queuedWrite).toBeInstanceOf(Error)
    expect(hook.result.current[0]).toBe(shownAtTurn)

    // Nothing waits now, so the next increment starts from the value shown, as on the route that applies
    // at once.
    act(() => {
      hook.result.current[1](previous => previous + 1)
    })

    expect(hook.result.current[0]).toBe(shownAfterIncrement)

    await act(async () => {
      releaseReads()
    })
  })

  test('does not run an updater that needs the stored value', async () => {
    // Guard: an updater set while the record has taken nothing starts from storage, so a failed read must
    // leave it unrun.
    const { get, hook, releaseReads } = await mountWithHeldLoad('storedBaseFailedRead')
    const updater = jest.fn((previous: number) => previous + 1)

    get.mockRejectedValueOnce(new Error('read failed'))

    const rejection = setUpdater(hook, updater)

    await flushPendingWork()

    expect(await rejection).toBeInstanceOf(Error)
    expect(updater).not.toHaveBeenCalled()
    expect(hook.result.current[0]).toBe(0)

    await act(async () => {
      releaseReads()
    })
  })
})

describe('a report checked around a waiting update', () => {
  test('is applied when an update set before the check began gets its value later and its write fails', async () => {
    // Fails if a value given after the check began counts against it whenever its set was made. This
    // update was set first, so the check reads behind it, and the entry it reads decides.
    const { entryKey, hook, pendingReadCount, releaseRead, releaseReads, set, stored, writeExternally } =
      await mountWithHeldLoad('setBeforeCheck')

    set.mockRejectedValueOnce(new Error('quota exceeded'))

    const rejection = setUpdater(hook, previous => previous + 1)

    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 12 }) })
    })

    await flushPendingWork()

    // Held: the load, then the update's read, which saw `a: 10` when it was made.
    const updateRead = 1

    expect(pendingReadCount()).toBe(2)

    await act(async () => {
      releaseRead(updateRead)
    })

    expect(await rejection).toBeInstanceOf(Error)
    expect(hook.result.current[0]).toBe(11)

    // The load settles first and yields to the update, set after it began. Then the check's read settles,
    // behind the update.
    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(hook.result.current[0]).toBe(12)
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
  })

  test('is dropped without reading again once an update set after the check began has a value', async () => {
    // Fails if the check reads again while that update's write is held, instead of dropping the report.
    // The update already has a value newer than anything the check read.
    const {
      entryKey,
      get,
      hook,
      holdWrites,
      pendingReadCount,
      releaseRead,
      releaseReads,
      releaseWrites,
      writeExternally,
    } = await mountWithHeldLoad('valuedAfterCheck')

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 12 }) })
    })

    await flushPendingWork()

    holdWrites()

    const write = setUpdater(hook, previous => previous + 1)

    await flushPendingWork()

    // Held in this order: the load, the report check, the update's read.
    const reportCheck = 1
    const updateRead = 2

    expect(pendingReadCount()).toBe(3)

    // The update read the entry when it was made, after the other writer stored 12.
    await act(async () => {
      releaseRead(updateRead)
    })

    expect(hook.result.current[0]).toBe(13)

    const readsBefore = get.mock.calls.length

    await act(async () => {
      releaseRead(reportCheck)
    })
    await act(async () => {
      releaseWrites()
      await write
    })
    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    // Only the check of the report the update's own write makes; none for the dropped report.
    expect(get.mock.calls.length - readsBefore).toBe(1)
    expect(hook.result.current[0]).toBe(13)
  })

  test('stays dropped when an update set after the check began takes a value and its write fails', async () => {
    // Fails if the check counts sets from when it reads again, not from when it began. The update would
    // then look older than the check, and the report would replace the value the hook took.
    const { entryKey, hook, pendingReadCount, releaseRead, releaseReads, set, stored, writeExternally } =
      await mountWithHeldLoad('failedAfterCheck')

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 12 }) })
    })

    await flushPendingWork()

    set.mockRejectedValueOnce(new Error('quota exceeded'))

    const rejection = setUpdater(hook, previous => previous + 1)

    await flushPendingWork()

    // Held in this order: the load, the report check, the update's read.
    const reportCheck = 1

    expect(pendingReadCount()).toBe(3)

    // Settled while the update waits, so the check reads again behind it.
    await act(async () => {
      releaseRead(reportCheck)
    })

    // The list has shifted: the load, then the update's read. It saw 12 when it was made.
    const updateRead = 1

    await act(async () => {
      releaseRead(updateRead)
    })

    expect(await rejection).toBeInstanceOf(Error)
    expect(hook.result.current[0]).toBe(13)

    // The load settles first, then the check's second read. Both yield to the update, as they would to a set
    // `persist` applies at once.
    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(hook.result.current[0]).toBe(13)
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 12 })
  })

  test('stays dropped when an update set after the check began has a value, though one before it failed', async () => {
    // Fails if an update that fails before it has a value gives back its number: the next update would
    // reuse it, look older than the check, and the report would replace the 13 the hook took.
    const { entryKey, hook, pendingReadCount, releaseRead, releaseReads, set, writeExternally } =
      await mountWithHeldLoad('reusedNumber')
    const firstRejection = setUpdater(hook, failingUpdater)

    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 12 }) })
    })

    await flushPendingWork()

    // Held: the load, then the first update's read; the check reads only behind that update.
    const firstUpdateRead = 1

    expect(pendingReadCount()).toBe(2)

    await act(async () => {
      releaseRead(firstUpdateRead)
    })

    expect(await firstRejection).toBeInstanceOf(Error)

    set.mockRejectedValueOnce(new Error('quota exceeded'))

    const secondRejection = setUpdater(hook, previous => previous + 1)

    await flushPendingWork()

    // Held in this order: the load, the check's read, the second update's read, which saw 12.
    const reportCheck = 1
    const secondUpdateRead = 2

    expect(pendingReadCount()).toBe(3)

    await act(async () => {
      releaseRead(secondUpdateRead)
    })

    expect(await secondRejection).toBeInstanceOf(Error)
    expect(hook.result.current[0]).toBe(13)

    await act(async () => {
      releaseRead(reportCheck)
    })
    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(hook.result.current[0]).toBe(13)
  })
})

describe('a load behind a set a child makes in its mount effect', () => {
  // The child's mount effect runs before the hook's own effects. So the set is made before the load begins,
  // and is queued ahead of its read.
  const renderWithChildSet = (entryName: string, newState: number | ((previous: number) => number)) => {
    const entryKey = `persisted_state_hook:${entryName}`
    const fake = createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 10 }) }, 0, 'immediate')
    const [useLoadState] = createAsyncPersistedState(entryName, fake.asyncStorage)
    let write: Promise<unknown> = Promise.resolve()

    fake.set.mockRejectedValueOnce(new Error('quota exceeded'))

    function Child({ setValue }: { setValue: UsePersistedState<number>[1] }) {
      useEffect(() => {
        write = Promise.resolve(setValue(newState)).catch((err: unknown) => err)
      }, [setValue])

      return null
    }

    function Parent() {
      const [value, setValue] = useLoadState<number>('a', 0)

      return (
        <>
          <Child setValue={setValue} />
          <span data-testid="loaded">{value}</span>
        </>
      )
    }

    render(<Parent />)

    return { ...fake, entryKey, getWrite: () => write }
  }

  afterEach(() => {
    cleanup()
  })

  test.each([
    // The updater waits and takes its value at its turn, after the load began. Fails if the load yields to
    // that value: the hook would keep the failed 11 while storage holds 10.
    ['an updater', 'childUpdater', (previous: number) => previous + 1],
    // The plain value is taken at once, before the load begins. Fails if the load yields to a set numbered
    // up to its start (`>=` instead of `>`): the hook would keep the failed 11.
    ['a plain value', 'childPlain', 11],
  ])('shows what storage holds when %s fails to write', async (_, entryName, newState) => {
    const { entryKey, getWrite, stored } = renderWithChildSet(entryName, newState)

    await act(async () => {
      await getWrite()
    })
    await flushPendingWork()

    expect(await getWrite()).toBeInstanceOf(Error)
    expect(screen.getByTestId('loaded').textContent).toBe('10')
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 10 })
  })
})

describe('report checks that settle out of order', () => {
  test('keep the newer report when the older check settles last', async () => {
    // Fails if a check does not yield to a report whose check began after it began: the older check,
    // settling last, would apply X over Y while storage holds Y.
    const entryKey = 'persisted_state_hook:outOfOrder'
    const { asyncStorage, holdReads, pendingReadCount, releaseRead, releaseReads, stored, writeExternally } =
      createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 'initial' }) }, 0, 'unreported')
    const [useOutOfOrderState] = createAsyncPersistedState('outOfOrder', asyncStorage)
    const hook = renderHook(() => useOutOfOrderState('a', 'none'))

    await flushPendingWork()

    expect(hook.result.current[0]).toBe('initial')

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 'X' }) })
    })
    await flushPendingWork()
    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 'Y' }) })
    })
    await flushPendingWork()

    // Held in this order: the check of X, then the check of Y.
    const olderCheck = 0
    const newerCheck = 1

    expect(pendingReadCount()).toBe(2)

    await act(async () => {
      releaseRead(newerCheck)
    })

    expect(hook.result.current[0]).toBe('Y')

    await act(async () => {
      releaseRead(olderCheck)
    })
    await act(async () => {
      releaseReads()
    })

    expect(hook.result.current[0]).toBe('Y')
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 'Y' })
  })

  test('keep a report that repeats what the hook already took over an older check that settles last', async () => {
    // Fails if a check that finds its report already applied drops it without counting it as taken: the
    // older check of X would then find nothing newer and apply X over Y.
    const entryKey = 'persisted_state_hook:repeatedReport'
    const { asyncStorage, holdReads, pendingReadCount, releaseRead, releaseReads, stored, writeExternally } =
      createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 'initial' }) }, 0, 'unreported')
    const [useRepeatedState] = createAsyncPersistedState('repeatedReport', asyncStorage)
    const hook = renderHook(() => useRepeatedState('a', 'none'))

    await flushPendingWork()

    holdReads()

    for (const value of ['Y', 'X', 'Y']) {
      act(() => {
        writeExternally({ [entryKey]: JSON.stringify({ a: value }) })
      })
      await flushPendingWork()
    }

    // Held in this order: the first check of Y, the check of X, the second check of Y.
    const firstCheckOfY = 0

    expect(pendingReadCount()).toBe(3)

    await act(async () => {
      releaseRead(firstCheckOfY)
    })

    expect(hook.result.current[0]).toBe('Y')

    // The list has shifted: the check of X, then the second check of Y, which finds Y already applied.
    const checkOfX = 0
    const secondCheckOfY = 1

    await act(async () => {
      releaseRead(secondCheckOfY)
    })
    await act(async () => {
      releaseRead(checkOfX)
    })
    await act(async () => {
      releaseReads()
    })

    expect(hook.result.current[0]).toBe('Y')
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 'Y' })
  })

  test('keep a report of the value the hook holds over an older check that settles last', async () => {
    // Fails if a report of what the hook already holds is skipped while another check is in flight: no newer
    // check would be taken, and the check of X would apply X over Y.
    const entryKey = 'persisted_state_hook:heldReport'
    const { asyncStorage, get, holdReads, pendingReadCount, releaseReads, stored, writeExternally } =
      createFakeAsyncStorage({ [entryKey]: JSON.stringify({ a: 'Y' }) }, 0, 'unreported')
    const [useHeldState] = createAsyncPersistedState('heldReport', asyncStorage)
    const hook = renderHook(() => useHeldState('a', 'none'))

    await flushPendingWork()

    expect(hook.result.current[0]).toBe('Y')

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 'X' }) })
    })
    await flushPendingWork()

    const readsBefore = get.mock.calls.length

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 'Y' }) })
    })
    await flushPendingWork()

    const readsForReportOfY = get.mock.calls.length - readsBefore
    const heldReads = pendingReadCount()

    await act(async () => {
      releaseReads()
    })

    expect(hook.result.current[0]).toBe('Y')
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 'Y' })

    // The check of X was in flight, so the report of Y, which the hook holds, was checked against storage.
    expect(readsForReportOfY).toBe(1)
    expect(heldReads).toBe(2)
  })

  test('cost no read for a report of the value the hook holds while no check or load is in flight', async () => {
    // Fails if such a report is checked against storage anyway, or if a settled check still counts as in
    // flight: every write to the entry would cost each hook a read, with nothing older for it to overtake.
    const entryKey = 'persisted_state_hook:heldReportNoCheck'
    const { asyncStorage, get, writeExternally } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ a: 'Y' }) },
      0,
      'unreported',
    )
    const [useHeldState] = createAsyncPersistedState('heldReportNoCheck', asyncStorage)
    const hook = renderHook(() => useHeldState('a', 'none'))

    await flushPendingWork()

    // A change to the item is checked, and its check settles.
    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 'Z' }) })
    })
    await flushPendingWork()

    expect(hook.result.current[0]).toBe('Z')

    const shown = hook.result.current[0]
    const readsBefore = get.mock.calls.length

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 'Z', other: 1 }) })
    })
    await flushPendingWork()

    expect(get.mock.calls.length - readsBefore).toBe(0)
    expect(hook.result.current[0]).toBe(shown)
  })
})

describe('a lazy initial value', () => {
  test('runs once per key visit, not on every render', async () => {
    // Fails if the record is memoized on anything that changes between renders, such as its factory.
    const { asyncStorage } = createFakeAsyncStorage({}, 0, 'unreported')
    const [useLazyState] = createAsyncPersistedState('lazy', asyncStorage)
    const initialValue = jest.fn(() => 0)
    const hook = renderHook(({ itemKey }) => useLazyState(itemKey, initialValue), {
      initialProps: { itemKey: 'a', tick: 0 },
    })

    await flushPendingWork()

    hook.rerender({ itemKey: 'a', tick: 1 })
    hook.rerender({ itemKey: 'a', tick: 2 })

    expect(initialValue).toHaveBeenCalledTimes(1)

    hook.rerender({ itemKey: 'b', tick: 3 })
    hook.rerender({ itemKey: 'b', tick: 4 })

    await flushPendingWork()

    expect(initialValue).toHaveBeenCalledTimes(2)
  })
})

describe('setting the value a hook already holds', () => {
  beforeEach(() => {
    cleanup()
  })

  // NaN is the value `===` would call changed, so it is what tells `Object.is` apart from it.
  test.each([
    ['a number', 3],
    ['NaN', Number.NaN],
  ])('leaves children, effects, the value and the setter as they were (%s)', async (_, heldValue) => {
    // Fails if the reducer returns a new state for an `Object.is`-equal value.
    // Unreported, so no report of the write follows it: storage keeps NaN as `null`, and a reported write
    // would move the hook to that `null` as a change of its own.
    const { asyncStorage } = createFakeAsyncStorage({}, 0, 'unreported')
    const [useHeldState] = createAsyncPersistedState('unchanged', asyncStorage)
    let childRenders = 0
    let effectRuns = 0
    let returned: UsePersistedState<number> | undefined
    const Child = memo(({ shownValue }: { shownValue: number }) => {
      childRenders += 1

      return <span>{String(shownValue)}</span>
    })
    const Holder = () => {
      const state = useHeldState('held', heldValue)

      returned = state

      useEffect(() => {
        effectRuns += 1
      })

      return <Child shownValue={state[0]} />
    }

    render(<Holder />)

    await flushPendingWork()

    const before = { childRenders, effectRuns, returned }

    await act(async () => {
      await returned?.[1](heldValue)
    })

    // The component itself may be called once to find that nothing changed; nothing it renders or runs
    // may see a change, and what it returns keeps its identity.
    expect({ childRenders, effectRuns }).toEqual({ childRenders: before.childRenders, effectRuns: before.effectRuns })
    expect(returned?.[0]).toBe(before.returned?.[0])
    expect(returned?.[1]).toBe(before.returned?.[1])

    await act(async () => {
      await returned?.[1](4)
    })

    // A real change has to move the counters, or the assertions above hold for a tree that never renders
    // again at all.
    expect(effectRuns).toBeGreaterThan(before.effectRuns)
    expect(childRenders).toBeGreaterThan(before.childRenders)
  })
})

describe('a removal another writer makes', () => {
  test('resets the hook to the initial value it is given now, not the one its key started with', async () => {
    // Fails if the subscription is given the record's initial value instead of the one passed now.
    const entryKey = 'persisted_state_hook:latestInitial'
    const { asyncStorage, remove } = createFakeAsyncStorage({
      [entryKey]: JSON.stringify({ k: 'stored' }),
    })
    const [useLatestInitialState] = createAsyncPersistedState('latestInitial', asyncStorage)
    const { result, rerender } = renderHook(({ initialValue }) => useLatestInitialState('k', initialValue), {
      initialProps: { initialValue: 'first' },
    })

    await flushPendingWork()

    expect(result.current[0]).toBe('stored')

    rerender({ initialValue: 'second' })

    await act(async () => {
      await remove(entryKey)
    })

    expect(result.current[0]).toBe('second')
  })
})

describe('under StrictMode', () => {
  test('a key change follows the new key and its writes, though the render that does it runs twice', async () => {
    // StrictMode runs the render twice and the effects twice. The visit's run, subscription and load have
    // to follow each run of the effects and each key: a load effect keyed `[]` stays on the first key.
    const entryKey = 'persisted_state_hook:strict'
    const { asyncStorage, stored } = createFakeAsyncStorage(
      { [entryKey]: JSON.stringify({ alpha: 5, beta: 50 }) },
      0,
      'unreported',
    )
    const [useStrictState] = createAsyncPersistedState('strict', asyncStorage)
    const Consumer = ({ itemKey }: { itemKey: string }) => {
      const [count, setCount] = useStrictState<number>(itemKey, 0)

      return (
        <button type="button" data-testid="value" onClick={() => void setCount(previous => previous + 1)}>
          {count}
        </button>
      )
    }
    const Parent = () => {
      const [itemKey, setItemKey] = useState('alpha')

      return (
        <>
          <button type="button" data-testid="swap" onClick={() => setItemKey('beta')}>
            swap
          </button>
          <Consumer itemKey={itemKey} />
        </>
      )
    }

    render(<Parent />, { reactStrictMode: true })

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('5')

    fireEvent.click(screen.getByTestId('swap'))

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('50')

    fireEvent.click(screen.getByTestId('value'))

    await flushPendingWork()

    expect(screen.getByTestId('value')).toHaveTextContent('51')
    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 5, beta: 51 })
  })
})
