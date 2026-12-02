import { createAsyncPersistedState } from '../src'
import { local as storage } from '../src/storages/browser-storage'
import React, { Suspense, startTransition } from 'react'
import { renderHook, cleanup, act, render, screen, waitFor } from '@testing-library/react'
import type { AsyncStorage, StorageChange, StorageChangeListener } from '../src/@types/storage'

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
  }
}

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
