import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '../../src'
import { local as storage } from '../../src/storages/browser-storage'
import React, { Suspense, startTransition, useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { renderHook, act, render, screen, waitFor } from '@testing-library/react'
import type { AsyncStorage, StorageChange, StorageChangeListener } from '../../src/@types/storage'
import type { MockInstance } from 'vitest'
import type { AsyncPersistedStateDefinition, UsePersistedState } from '../../src/@types/hook'
import {
  STRICT_MODES,
  Suspender,
  type SuspenseGate,
  createSuspenseGate,
  flushPendingWork,
  renderWithHeldBackKeyChange,
} from '../helpers/render-harness'
import { startWrite } from '../helpers/outcomes'

type DeferredResolve = () => void

/** A read the fake holds back; `release` settles it wherever it now sits among the held reads. */
type HeldRead = { release: () => void }

type OwnChanges = 'immediate' | 'queued' | 'unreported'

/**
 * An `AsyncStorage` backed by a plain object, so the async hook can be driven without depending on how
 * the extension mock schedules its promises.
 * @param deferredReads Holds back that many leading `get` calls until `releaseReads`, as a slow backend
 * does; the setter's own later read stays fast, so its change event cannot mask a late load.
 * @param ownChanges How the fake reports its own `set` and `remove`: `'immediate'` inside the call,
 * `'queued'` until `deliverChanges` (as an extension backend may, after the write settled), `'unreported'`
 * never (as a backend that announces only other writers' changes).
 */
function createFakeAsyncStorage(
  entries: { [key: string]: string } = {},
  deferredReads = 0,
  ownChanges: OwnChanges = 'immediate',
) {
  const stored: { [key: string]: string } = { ...entries }
  const listeners = new Set<StorageChangeListener>()
  const heldResolves: DeferredResolve[] = []
  const resolveByHandle = new WeakMap<HeldRead, DeferredResolve>()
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
  const get = vi.fn(async (keys: string | string[]) => {
    // The empty key is only the kind probe of isAsyncStorage, so it must not count as a read or take a deferred slot.
    if (keys === '') return {}

    const result: { [key: string]: string } = {}

    for (const key of toKeyList(keys)) {
      if (key in stored) result[key] = stored[key]
    }

    readCount += 1

    // A slow backend settles with what it read when the call was made, not with
    // whatever the storage holds by the time the promise resolves.
    if (readCount <= deferredReads || isHoldingReads) {
      await new Promise<void>(resolve => {
        heldResolves.push(resolve)
      })
    }

    return result
  })
  const set = vi.fn(async (items: { [key: string]: string }) => {
    if (isHoldingWrites) {
      await new Promise<void>(resolve => {
        heldWrites.push(resolve)
      })
    }

    fire(applyItems(items))
  })
  const remove = vi.fn(async (keys: string | string[]) => {
    const changes: { [key: string]: StorageChange } = {}

    for (const key of toKeyList(keys)) {
      // As the bundled adapters do: a key that held nothing is not reported removed.
      if (!(key in stored)) continue

      changes[key] = { oldValue: stored[key], newValue: null }
      delete stored[key]
    }

    if (Object.keys(changes).length > 0) fire(changes)
  })
  // Vitest tags a mock of an async function `AsyncFunction` but gives it the `Function` constructor, so `@plq/is`
  // recognises it as neither a plain nor an async function (#1044). A plain delegate is recognised, and the kind
  // probe then reads the promise it returns.
  const asyncStorage: AsyncStorage = {
    get: keys => get(keys),
    set: items => set(items),
    remove: keys => remove(keys),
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

    for (const release of heldResolves.splice(0, count ?? heldResolves.length)) release()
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
    /** Settles the oldest `count` held reads; with no count, stops holding and settles them all. */
    releaseReads,
    /** The backing object itself, so a case can read what actually reached storage. */
    stored,
    /** Another tab writing the same backend; reported as `ownChanges` says for `'queued'`, else at once. */
    writeExternally,
    /** Hands out queued reports in the order they happened. */
    deliverChanges,
    /** Holds back every later `get` until it is released. */
    holdReads: () => {
      isHoldingReads = true
    },
    /** Keeps every later `set` from landing until `releaseWrites`, so a case can act while a write is pending. */
    holdWrites: () => {
      isHoldingWrites = true
    },
    releaseWrites: () => {
      isHoldingWrites = false

      for (const release of heldWrites.splice(0)) release()
    },
    listenerCount: () => listeners.size,
    heldReadCount: () => heldResolves.length,
    /** A handle to the read held at `index` now; its `release` settles that read however the list shifts. */
    heldRead: (index: number): HeldRead => {
      const resolve = heldResolves[index]

      if (!resolve) throw new Error(`no held read at ${index}`)

      const read: HeldRead = {
        release: () => {
          const position = heldResolves.indexOf(resolve)

          if (position === -1) throw new Error('held read already released')

          heldResolves.splice(position, 1)
          resolve()
        },
      }

      resolveByHandle.set(read, resolve)

      return read
    },
    /** Settles every held read but `kept`. */
    releaseAllBut: (...kept: HeldRead[]): void => {
      const keptResolves = new Set(kept.map(read => resolveByHandle.get(read)))

      for (const resolve of heldResolves.splice(0)) {
        if (keptResolves.has(resolve)) heldResolves.push(resolve)
        else resolve()
      }
    },
  }
}

/**
 * A definition on a fresh fake, seeded with `item` when given; a fresh fake lets every case share one name.
 * The options are passed to `createFakeAsyncStorage`. The calls are cleared after the definition is made, so `get`
 * counts exclude the kind probe.
 */
function setupAsync(
  item?: object,
  { deferredReads, ownChanges }: { deferredReads?: number; ownChanges?: OwnChanges } = {},
) {
  const entryKey = 'persisted_state_hook:fixture'
  const fake = createFakeAsyncStorage(item ? { [entryKey]: JSON.stringify(item) } : {}, deferredReads, ownChanges)
  const definition = definePersistedState('fixture', fake.asyncStorage)

  fake.get.mockClear()

  return { ...fake, entryKey, definition, readEntry: (): unknown => JSON.parse(fake.stored[entryKey]) }
}

/** Rerenders a keyed hook with `itemKey`, then flushes the work that starts, such as the load of that key. */
async function visit(hook: { rerender: (props: { itemKey: string }) => void }, itemKey: string): Promise<void> {
  hook.rerender({ itemKey })
  await flushPendingWork()
}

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

describe('reference initial values', () => {
  test('does not re-render endlessly when initialValue is an inline object and a value is already persisted', async () => {
    const { get, definition } = setupAsync({ inlineObject: { count: 1 } })

    // With the defect present the load effect re-runs on every render, so the
    // run is capped by an explicit render budget instead of hanging the runner.
    const renderBudget = 60
    let renders = 0

    const { result } = renderHook(() => {
      renders += 1

      if (renders > renderBudget) {
        throw new Error(`exceeded render budget of ${renderBudget}: infinite render loop`)
      }

      return useAsyncPersistedState(definition, 'inlineObject', { count: 0 })
    })

    await waitFor(() => expect(result.current[0]).toEqual({ count: 1 }))

    expect(get).toHaveBeenCalledTimes(1)
  })
})

// A load that took a stored falsy value for an absent one would show the initial value once it completes.
describe('a stored falsy value', () => {
  test.each<[string, number | boolean, number | boolean]>([
    ['0', 0, 7],
    ['false', false, true],
  ])('%s is shown once the load completes', async (_label, stored, initial) => {
    const { definition } = setupAsync({ flag: stored })
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'flag', initial)[0])

    await flushPendingWork()

    expect(result.current).toBe(stored)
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

describe('mount order', () => {
  test('subscribes before it reads, leaving no interval a write can fall into', async () => {
    const { asyncStorage } = createFakeAsyncStorage()
    const order: string[] = []
    const tracedStorage: AsyncStorage = {
      ...asyncStorage,
      // Declared async, so the kind probe of definePersistedState calls nothing and `order` records the hook alone.
      get: async keys => {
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
    const definition = definePersistedState('order', tracedStorage)

    await act(async () => {
      renderHook(() => useAsyncPersistedState(definition, 'foo', 'initial'))
    })

    // Reading first leaves the interval between the read and the subscription:
    // a write landing there is in neither, and is lost. Reading last removes it,
    // because the read covers everything before the subscription began.
    expect(order).toEqual(['addListener', 'read'])
  })
})

/** Reads `itemKey` and, for `second`, suspends on the gate until it settles. */
const KeyedState = ({
  definition,
  gate,
  itemKey,
  initialValue,
}: {
  definition: AsyncPersistedStateDefinition
  gate: SuspenseGate
  itemKey: string
  initialValue: string
}) => {
  const [value] = useAsyncPersistedState(definition, itemKey, initialValue)

  if (itemKey === 'second' && !gate.isSettled) throw gate.promise

  return <div role="status">{`${itemKey}:${value}`}</div>
}

describe('changing key', () => {
  test('keeps the committed key initial value while a new key render is suspended', async () => {
    const { asyncStorage, entryKey, releaseReads, definition } = setupAsync(
      { unrelated: 'persisted' },
      { deferredReads: 1 },
    )
    let releaseSecondRender: DeferredResolve = () => undefined
    const secondRenderGate = createSuspenseGate(
      new Promise<void>(resolve => {
        releaseSecondRender = resolve
      }),
    )
    const { rerender } = render(
      <Suspense fallback="loading">
        <KeyedState definition={definition} gate={secondRenderGate} itemKey="first" initialValue="initial-first" />
      </Suspense>,
    )

    expect(screen.getByRole('status').textContent).toBe('first:initial-first')

    act(() => {
      startTransition(() => {
        rerender(
          <Suspense fallback="loading">
            <KeyedState
              definition={definition}
              gate={secondRenderGate}
              itemKey="second"
              initialValue="initial-second"
            />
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
        await asyncStorage.remove(entryKey)
      })

      expect(screen.getByRole('status').textContent).toBe('first:initial-first')
    } finally {
      await act(async () => {
        releaseSecondRender()
      })
    }
  })

  test('ignores a load left in flight by the previous key', async () => {
    const { get, releaseReads, definition } = setupAsync(
      { first: 'value-first', second: 'value-second' },
      { deferredReads: 2 },
    )
    const { result, rerender } = renderHook(({ itemKey }) => useAsyncPersistedState(definition, itemKey, 'initial'), {
      initialProps: { itemKey: 'first' },
    })

    // A load reads behind the definition's queued writes, so its `get` starts a microtask after the effect.
    await flushPendingWork()

    await visit({ rerender }, 'second')

    expect(get).toHaveBeenCalledTimes(2)

    // Both loads are in flight and the one started for the abandoned key settles
    // first, which is the order that lets a stale read win.
    await act(async () => {
      releaseReads()
    })

    expect(result.current[0]).toBe('value-second')
  })

  test('uses the new key initial value when no value is persisted', async () => {
    const { definition } = setupAsync({ first: 'persisted-first' })
    const { result, rerender } = renderHook(
      ({ itemKey, initialValue }) => useAsyncPersistedState(definition, itemKey, initialValue),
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

describe('pending loads', () => {
  test('does not overwrite a value set before the initial load resolved', async () => {
    const { releaseReads, definition } = setupAsync({ foo: 'persisted' }, { deferredReads: 1 })
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'foo', 'initial'))

    await act(async () => {
      result.current[1]('set by the user')
    })

    await act(async () => {
      releaseReads()
    })

    expect(result.current[0]).toBe('set by the user')
  })

  test('starts an updater called before the initial load resolved from what storage holds', async () => {
    const { releaseReads, readEntry, definition } = setupAsync({ count: 5 }, { deferredReads: 1 })
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'count', 0))
    const write = startWrite(() => result.current[1](previous => previous + 1))

    expect(result.current[0]).toBe(0)

    await act(async () => {
      releaseReads()
      await write
    })

    expect(result.current[0]).toBe(6)
    expect(readEntry()).toEqual({ count: 6 })
  })
})

describe('a backend that fails the read', () => {
  let consoleError: MockInstance

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  test('reports the failure and mounts on the initial value', async () => {
    const failure = new Error('storage unavailable')
    const failingStorage: AsyncStorage = {
      get: vi.fn(() => Promise.reject(failure)),
      // Not `async`: `@plq/is` recognises no Vitest mock of an async function (#1044).
      set: vi.fn(() => Promise.resolve(undefined)),
      remove: vi.fn(() => Promise.resolve(undefined)),
      onChanged: {
        addListener: () => undefined,
        removeListener: () => undefined,
        hasListener: () => false,
      },
    }
    const definition = definePersistedState('failing', failingStorage)
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'foo', 'initial'))

    await flushPendingWork()

    // An extension backend rejects on a quota error or an invalidated context.
    // Left unclaimed the rejection terminates the process on Node, and the
    // sync path reports its failures rather than dropping them. Asserting the
    // backend's own error keeps React's logging from satisfying this.
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), failure)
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

describe('storage round-trips', () => {
  test('applies the storage event emitted by its own write', async () => {
    const { definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState<{ count: number }>(definition, 'own', { count: 0 }))
    const applied = { count: 1 }

    await act(async () => {
      await result.current[1](applied)
    })

    expect(result.current[0]).toEqual(applied)
    expect(result.current[0]).not.toBe(applied)
  })

  test.each(STRICT_MODES)(
    'keeps the identity of a loaded value whose key a write left unchanged (%s)',
    async (_, reactStrictMode) => {
      const { definition } = setupAsync({ settings: { theme: 'dark' } })
      const effectRuns = vi.fn()
      const { result } = renderHook(
        () => {
          const [settings] = useAsyncPersistedState(definition, 'settings', { theme: 'light' })
          const [count, setCount] = useAsyncPersistedState(definition, 'count', 0)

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
    },
  )

  test('applies the stored null again after the caller sets NaN a second time', async () => {
    const { definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState<number | null>(definition, 'nan', 0))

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
    // Seeded with the target key, so a setter that never persists leaves
    // 'persisted' behind for the fresh reader instead of its initial value.
    const { readEntry, definition } = setupAsync({ target: 'persisted', sibling: 'kept' })
    const { result } = renderHook(() => useAsyncPersistedState<string | undefined>(definition, 'target', 'initial'))

    await flushPendingWork()

    await act(async () => {
      await result.current[1](undefined)
    })

    expect(result.current[0]).toBeUndefined()
    expect(readEntry()).toEqual({ sibling: 'kept' })

    const { result: reader } = renderHook(() =>
      useAsyncPersistedState<string | undefined>(definition, 'target', 'fresh initial'),
    )

    await flushPendingWork()

    expect(reader.current[0]).toBe('fresh initial')
  })
})

describe('write failures', () => {
  test.each([
    ['an empty shared entry', '', SyntaxError],
    ['an unreadable entry', '{"alpha":"one"', SyntaxError],
    ['a non-object entry', 'null', TypeError],
  ])('rejects for %s, preserves its bytes, and recovers the queue', async (_name, persistedEntry, ErrorType) => {
    const { entryKey, set, stored, definition } = setupAsync()

    stored[entryKey] = persistedEntry

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))
    let rejection: unknown

    await flushPendingWork()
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
  })

  test('rejects, rather than throws, when an updater throws', async () => {
    const { definition } = setupAsync({})
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'gamma', 0))

    await flushPendingWork()

    const write = startWrite(() =>
      result.current[1](() => {
        throw new Error('updater failed')
      }),
    )

    await expect(write).rejects.toThrow('updater failed')
  })

  test('rejects on serialization failure, preserves the entry, and recovers the queue', async () => {
    const persistedEntry = '{"alpha":"one"}'
    const { entryKey, set, stored, definition } = setupAsync({ alpha: 'one' })
    const { result } = renderHook(() => useAsyncPersistedState<object>(definition, 'gamma', {}))
    const circular: { self?: unknown } = {}
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    let rejection: unknown

    circular.self = circular
    await flushPendingWork()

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
  })

  test('propagates a write-time backend get failure and recovers the queue', async () => {
    const failure = new Error('get failed')
    const { entryKey, get, set, stored, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))

    await flushPendingWork()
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
    const { entryKey, set, stored, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))

    await flushPendingWork()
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
    const { entryKey, remove, stored, definition } = setupAsync({ gamma: 'kept' })

    remove.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(clearPersistedState(definition)).rejects.toBe(failure)
    })

    expect(stored[entryKey]).toBe(persistedEntry)

    await act(async () => {
      await clearPersistedState(definition)
    })

    expect(stored[entryKey]).toBeUndefined()
  })
})

describe('clearing', () => {
  test('is not undone by a write already on its way to storage', async () => {
    const { entryKey, stored, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState<string>(definition, 'draft', 'initial'))

    await act(async () => {
      // Requested while a write is still in flight, which is what the button doing it competes
      // with in practice. Outside the chain the removal runs first and the write lands after it,
      // putting back what was asked to be gone - and "clear this data" is the one request that
      // must not half happen.
      const write = result.current[1]('typed just before')
      const cleared = clearPersistedState(definition)

      await Promise.all([write, cleared])
    })

    expect(stored[entryKey]).toBeUndefined()
  })
})

/** Records what a layout effect sees on each commit, so a render with a stale value shows up. */
const LayoutRecorder = ({ itemKey, value, shown }: { itemKey: string; value: number; shown: string[] }) => {
  useLayoutEffect(() => {
    shown.push(`${itemKey}=${value}`)
  }, [itemKey, value, shown])

  return null
}

const ShownRecorder = ({
  definition,
  itemKey,
  shown,
}: {
  definition: AsyncPersistedStateDefinition
  itemKey: string
  shown: string[]
}) => {
  const [value] = useAsyncPersistedState<number>(definition, itemKey, 0)

  return <LayoutRecorder itemKey={itemKey} value={value} shown={shown} />
}

describe('a key change before the new key has loaded', () => {
  test.each(STRICT_MODES)(
    'shows and updates the new key from its own initial value (%s)',
    async (_, reactStrictMode) => {
      // Holds back every load: StrictMode runs the mount load twice, and the key change adds one more.
      const loads = reactStrictMode ? 3 : 2
      const { get, releaseReads, readEntry, definition } = setupAsync({ a: 10 }, { deferredReads: loads })
      const { result, rerender } = renderHook(({ itemKey }) => useAsyncPersistedState<number>(definition, itemKey, 0), {
        initialProps: { itemKey: 'a' },
        reactStrictMode,
      })

      await flushPendingWork()
      await act(async () => {
        releaseReads()
      })

      expect(result.current[0]).toBe(10)

      rerender({ itemKey: 'b' })

      // Nothing is known about `b` yet except its initial value.
      expect(result.current[0]).toBe(0)

      await flushPendingWork()

      expect(get).toHaveBeenCalledTimes(loads)

      // The load for `b` is held back while the updater runs.
      await act(async () => {
        await result.current[1](previous => previous + 1)
      })

      expect(result.current[0]).toBe(1)
      expect(readEntry()).toEqual({ a: 10, b: 1 })

      await act(async () => {
        releaseReads()
      })

      expect(result.current[0]).toBe(1)
    },
  )

  test('falls back to the new key initial value when its load fails', async () => {
    const { get, definition } = setupAsync({ a: 10 })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result, rerender } = renderHook(({ itemKey }) => useAsyncPersistedState<number>(definition, itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })

    await flushPendingWork()

    expect(result.current[0]).toBe(10)

    get.mockRejectedValueOnce(new Error('storage unavailable'))
    await visit({ rerender }, 'b')

    expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(Error))
    expect(result.current[0]).toBe(0)
  })

  test('keeps a setter returned for the previous key from changing what the new key shows', async () => {
    // Unreported, so no report of the write can put the right value back afterwards and hide the defect.
    const { readEntry, definition } = setupAsync({ a: 10, b: 20 }, { ownChanges: 'unreported' })
    const rendered: number[] = []
    const { result, rerender } = renderHook(
      ({ itemKey }) => {
        const state = useAsyncPersistedState<number>(definition, itemKey, 0)

        rendered.push(state[0])

        return state
      },
      { initialProps: { itemKey: 'a' } },
    )

    await flushPendingWork()

    const setPreviousKey = result.current[1]

    await visit({ rerender }, 'b')

    expect(result.current[0]).toBe(20)

    rendered.length = 0

    await act(async () => {
      await setPreviousKey(11)
    })

    // The setter still writes the key it was handed out for; `b` is what this hook shows now, and it
    // does not even flash another value on the way.
    expect(readEntry()).toEqual({ a: 11, b: 20 })
    expect(result.current[0]).toBe(20)
    expect(rendered.filter(value => value !== 20)).toEqual([])
  })

  test('shows the new key initial value from the first render with that key', async () => {
    const { holdReads, releaseReads, definition } = setupAsync({ a: 1, b: 2 }, { ownChanges: 'unreported' })
    const shown: string[] = []
    const { rerender } = render(<ShownRecorder definition={definition} shown={shown} itemKey="a" />)

    await flushPendingWork()

    holdReads()
    rerender(<ShownRecorder definition={definition} shown={shown} itemKey="b" />)

    await flushPendingWork()

    expect(shown).toEqual(['a=0', 'a=1', 'b=0'])

    await act(async () => {
      releaseReads()
    })

    expect(shown).toEqual(['a=0', 'a=1', 'b=0', 'b=2'])
  })
})

const SetOnMount = ({ onMount }: { onMount: (value: number) => unknown }) => {
  // Child effects run before the parent's, so this set lands ahead of the parent's load.
  React.useEffect(() => {
    void onMount(42)
  }, [onMount])

  return null
}

const MountSetterParent = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [value, setValue] = useAsyncPersistedState<number>(definition, 'k', 0)

  return (
    <>
      <div role="status">{value}</div>
      <SetOnMount onMount={setValue} />
    </>
  )
}

describe('a value set in the commit that starts the load', () => {
  test.each([
    ['an adapter that reports its own writes', 'immediate', false],
    ['an adapter that reports its own writes, under StrictMode', 'immediate', true],
    ['an adapter that does not report its own writes', 'unreported', false],
    ['an adapter that does not report its own writes, under StrictMode', 'unreported', true],
  ] as const)('survives the load (%s)', async (_, ownChanges, reactStrictMode) => {
    const { readEntry, definition } = setupAsync(undefined, { ownChanges })

    render(<MountSetterParent definition={definition} />, { reactStrictMode })

    await flushPendingWork()

    expect(readEntry()).toEqual({ k: 42 })
    expect(screen.getByRole('status').textContent).toBe('42')
  })
})

describe('changes a backend reports after the write that caused them', () => {
  test.each(STRICT_MODES)(
    'does not roll back to an echo a newer write has superseded (%s)',
    async (_, reactStrictMode) => {
      const { deliverChanges, readEntry, definition } = setupAsync(undefined, { ownChanges: 'queued' })
      const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0), { reactStrictMode })

      await flushPendingWork()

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
      expect(readEntry()).toEqual({ c: 3 })
    },
  )

  test('does not apply a report that a write made while it was being checked has overtaken', async () => {
    const { deliverChanges, readEntry, definition } = setupAsync(undefined, { ownChanges: 'queued' })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0))

    await flushPendingWork()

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
    expect(readEntry()).toEqual({ c: 2 })
  })

  test('does not reset to a removal that its own later write has replaced', async () => {
    const { deliverChanges, readEntry, definition } = setupAsync(undefined, { ownChanges: 'queued' })
    const { result } = renderHook(() => useAsyncPersistedState<string>(definition, 'c', 'initial'))

    await flushPendingWork()

    await act(async () => {
      await result.current[1]('before clear')
      await clearPersistedState(definition)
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
    expect(readEntry()).toEqual({ c: 'after clear' })
  })

  test('does not take a value from a report whose entry has since been removed', async () => {
    const { entryKey, deliverChanges, writeExternally, remove, definition } = setupAsync(undefined, {
      ownChanges: 'queued',
    })
    const { result } = renderHook(() => useAsyncPersistedState<string>(definition, 'c', 'initial'))

    await flushPendingWork()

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
    const { deliverChanges, definition } = setupAsync(undefined, { ownChanges: 'queued' })
    const { result } = renderHook(() => useAsyncPersistedState<string>(definition, 'c', 'initial'))

    await flushPendingWork()

    await act(async () => {
      await result.current[1]('set')
      await clearPersistedState(definition)
    })

    await act(async () => {
      deliverChanges()
    })

    expect(result.current[0]).toBe('initial')
  })

  test('keeps a checked report over the older snapshot of a mount load still in flight', async () => {
    // The mount load's read is held; the check of the report below reads, and settles, first.
    const { entryKey, get, releaseReads, writeExternally, definition } = setupAsync(undefined, {
      deferredReads: 1,
      ownChanges: 'unreported',
    })
    const { result } = renderHook(() => useAsyncPersistedState<string>(definition, 'c', 'initial'))

    await flushPendingWork()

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
    const { set, deliverChanges, holdWrites, releaseWrites, readEntry, definition } = setupAsync(undefined, {
      ownChanges: 'queued',
    })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0))

    await flushPendingWork()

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
    expect(readEntry()).toEqual({ c: 1 })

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
    expect(readEntry()).toEqual({ c: 2 })
  })

  test('keeps its value and reports the failure when checking a report cannot read', async () => {
    const { entryKey, get, writeExternally, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0))
    const failure = new Error('storage unavailable')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await flushPendingWork()

    get.mockRejectedValueOnce(failure)

    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ c: 7 }) })
    })

    // Applying the change unchecked could step back past a newer write, so it waits for the next
    // report instead; the failure is not swallowed.
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), failure)
    expect(result.current[0]).toBe(0)

    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ c: 8 }) })
    })

    expect(result.current[0]).toBe(8)
  })

  test('decodes its item once when two reports that leave it unchanged are checked together', async () => {
    const { entryKey, get, holdReads, releaseReads, writeExternally, definition } = setupAsync(undefined, {
      ownChanges: 'unreported',
    })
    const effectRuns = vi.fn()
    const { result } = renderHook(() => {
      const state = useAsyncPersistedState<{ n: number }>(definition, 'c', { n: 0 })

      React.useEffect(() => {
        effectRuns(state[0])
      }, [state[0]])

      return state
    })

    await flushPendingWork()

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
    const { entryKey, deliverChanges, writeExternally, definition } = setupAsync(undefined, {
      ownChanges: 'queued',
    })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await flushPendingWork()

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
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(SyntaxError))
    expect(result.current[0]).toBe(0)
  })

  test('applies the report of its latest write, as the backend stored it', async () => {
    const { deliverChanges, definition } = setupAsync(undefined, { ownChanges: 'queued' })
    const { result } = renderHook(() => useAsyncPersistedState<number | null>(definition, 'c', 0))

    await flushPendingWork()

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
    const { entryKey, deliverChanges, writeExternally, readEntry, definition } = setupAsync(undefined, {
      ownChanges: 'queued',
    })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0))

    await flushPendingWork()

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
    expect(readEntry()).toEqual({ c: 100 })
  })

  test('keeps its own write over another tab write that its write replaced', async () => {
    const { entryKey, deliverChanges, writeExternally, readEntry, definition } = setupAsync(undefined, {
      ownChanges: 'queued',
    })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0))

    await flushPendingWork()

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
    expect(readEntry()).toEqual({ c: 2, other: 'tab' })
  })

  test('takes another tab write equal to an earlier value of its own on an adapter that does not report its writes', async () => {
    const { entryKey, writeExternally, definition } = setupAsync(undefined, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<boolean>(definition, 'on', false))

    await flushPendingWork()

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

const ShownEntry = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [value] = useAsyncPersistedState(definition, 'k', 'initial')

  return <div role="status">{value}</div>
}

describe('a hook hidden by Activity', () => {
  test('reads the entry again when it is shown, having missed changes while hidden', async () => {
    const { entryKey, listenerCount, writeExternally, definition } = setupAsync({ k: 'before' })
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <ShownEntry definition={definition} />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await flushPendingWork()

    expect(screen.getByRole('status', { hidden: true }).textContent).toBe('before')

    rerender(tree('hidden'))

    await flushPendingWork()

    // Hidden, the hook keeps its state but has no subscription, so this change reaches nobody.
    expect(listenerCount()).toBe(0)

    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })

    rerender(tree('visible'))

    await flushPendingWork()

    expect(screen.getByRole('status').textContent).toBe('while hidden')
  })
})

describe('a hook shown again while its earlier load is still in flight', () => {
  test('ignores the earlier load in favour of the one started when it was shown', async () => {
    const { entryKey, get, releaseReads, writeExternally, definition } = setupAsync(
      { k: 'before' },
      { deferredReads: 2 },
    )
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <ShownEntry definition={definition} />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await flushPendingWork()

    rerender(tree('hidden'))

    await flushPendingWork()

    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })

    rerender(tree('visible'))

    await flushPendingWork()

    // Both loads are held: the first read what storage held before it was hidden, and it settles first.
    expect(get).toHaveBeenCalledTimes(2)

    await act(async () => {
      releaseReads()
    })

    expect(screen.getByRole('status').textContent).toBe('while hidden')
  })
})

describe('subscription lifecycle', () => {
  test.each(STRICT_MODES)(
    'holds one listener per hook and removes it on key change and unmount (%s)',
    async (_, reactStrictMode) => {
      const { entryKey, listenerCount, writeExternally, definition } = setupAsync()
      const { result, rerender, unmount } = renderHook(
        ({ itemKey }) => useAsyncPersistedState<string>(definition, itemKey, 'initial'),
        {
          initialProps: { itemKey: 'first' },
          reactStrictMode,
        },
      )

      await flushPendingWork()

      expect(listenerCount()).toBe(1)

      await visit({ rerender }, 'second')

      expect(listenerCount()).toBe(1)

      // The listener that is left is the one for the new key.
      await act(async () => {
        writeExternally({ [entryKey]: JSON.stringify({ first: 'one', second: 'two' }) })
      })

      expect(result.current[0]).toBe('two')

      unmount()

      expect(listenerCount()).toBe(0)
    },
  )
})

describe('a write while a key change is held back', () => {
  test('is shown, with the setter and the subscription kept', async () => {
    // Unreported, so only the write itself can change what is shown.
    const { asyncStorage, readEntry, definition } = setupAsync({ alpha: 5, beta: 50 }, { ownChanges: 'unreported' })
    const addListener = vi.spyOn(asyncStorage.onChanged, 'addListener')
    let committedSetter: UsePersistedState<number>[1] = async () => undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useAsyncPersistedState<number>(definition, itemKey, 0)

      if (itemKey === 'alpha') committedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toContain('5')

    const setterBeforeTransition = committedSetter

    await holdBackKeyChange()

    const subscriptionsBeforeWrite = addListener.mock.calls.length

    await act(async () => {
      await setterBeforeTransition(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ alpha: 6, beta: 50 })
    expect(screen.getByTestId('value').textContent).toContain('6')
    expect(committedSetter).toBe(setterBeforeTransition)
    expect(addListener.mock.calls.length).toBe(subscriptionsBeforeWrite)
  })
})

describe('a setter that escaped a render React discarded', () => {
  test('starts each updater from what storage holds, though an earlier updater of its own has landed', async () => {
    const { entryKey, writeExternally, readEntry, definition } = setupAsync(
      { alpha: 5, beta: 50 },
      { ownChanges: 'unreported' },
    )
    let escapedSetter: UsePersistedState<number>[1] | undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useAsyncPersistedState<number>(definition, itemKey, 0)

      if (itemKey === 'beta') escapedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    await flushPendingWork()
    await holdBackKeyChange()

    await act(async () => {
      await escapedSetter?.(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ alpha: 5, beta: 51 })

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ alpha: 5, beta: 100 }) })
    })

    await act(async () => {
      await escapedSetter?.(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ alpha: 5, beta: 101 })
    expect(screen.getByTestId('value').textContent).toContain('5')
  })
})

type TransitionValue = { n: number }

type TransitionControls = {
  setItemKey: (itemKey: string) => void
  setIsSuspended: (isSuspended: boolean) => void
  setValue: UsePersistedState<TransitionValue>[1]
  shownValue: TransitionValue | undefined
}

const CountedSuspender = ({ gate, onRender }: { gate: SuspenseGate; onRender: () => void }) => {
  onRender()

  return <Suspender gate={gate} />
}

/** Hands its setters and its shown value to `controls` on every render, so the test can drive it from outside. */
const TransitionHolder = ({
  definition,
  controls,
  gate,
  onSuspenderRender,
}: {
  definition: AsyncPersistedStateDefinition
  controls: TransitionControls
  gate: SuspenseGate
  onSuspenderRender: () => void
}) => {
  const [itemKey, setKey] = useState('a')
  const [isSuspended, setSuspended] = useState(false)
  const [value, setPersisted] = useAsyncPersistedState<TransitionValue>(definition, itemKey, { n: 0 })

  controls.setItemKey = setKey
  controls.setIsSuspended = setSuspended
  controls.setValue = setPersisted
  controls.shownValue = value

  return (
    <>
      <span data-testid="value">{JSON.stringify(value)}</span>
      <Suspense fallback={null}>
        {isSuspended && <CountedSuspender gate={gate} onRender={onSuspenderRender} />}
      </Suspense>
    </>
  )
}

/** React drops a render-phase update while a lower-priority transition update is still pending. */
describe('a key change made while a transition update is still pending', () => {
  test('reads the new key once and keeps the setter, the subscription and the caller value', async () => {
    const { asyncStorage, get, holdReads, releaseReads, definition } = setupAsync(
      { a: { n: 1 }, b: { n: 3 } },
      { ownChanges: 'unreported' },
    )
    const addListener = vi.spyOn(asyncStorage.onChanged, 'addListener')
    const gate = createSuspenseGate(new Promise<never>(() => undefined))
    let suspendedRenders = 0
    const controls: TransitionControls = {
      setItemKey: (_: string): void => undefined,
      setIsSuspended: (_: boolean): void => undefined,
      setValue: (async () => undefined) as UsePersistedState<TransitionValue>[1],
      shownValue: undefined,
    }

    render(
      <TransitionHolder
        definition={definition}
        controls={controls}
        gate={gate}
        onSuspenderRender={() => {
          suspendedRenders += 1
        }}
      />,
    )

    await flushPendingWork()

    // Leaves a transition write to `a` pending for good and holds later reads, so a renewing hook cannot loop.
    act(() => {
      startTransition(() => {
        controls.setIsSuspended(true)
        void controls.setValue({ n: 9 })
      })
    })

    await flushPendingWork()

    // The transition has to be held back, or the key change below is not made while it is pending.
    expect(suspendedRenders).toBeGreaterThan(0)
    expect(screen.getByTestId('value').textContent).toBe('{"n":1}')

    holdReads()

    const readsBeforeKeyChange = get.mock.calls.length
    const subscriptionsBeforeKeyChange = addListener.mock.calls.length

    act(() => {
      controls.setItemKey('b')
    })

    await flushPendingWork()
    await act(async () => {
      releaseReads(1)
    })

    expect(get.mock.calls.length - readsBeforeKeyChange).toBe(1)
    expect(addListener.mock.calls.length - subscriptionsBeforeKeyChange).toBe(1)
    expect(screen.getByTestId('value').textContent).toBe('{"n":3}')

    const setterForB = controls.setValue
    const written = { n: 4 }

    act(() => {
      void setterForB(written)
    })

    expect(controls.shownValue).toBe(written)
    expect(controls.setValue).toBe(setterForB)
    expect(addListener.mock.calls.length - subscriptionsBeforeKeyChange).toBe(1)
  })
})

const LayoutCaller = ({
  itemKey,
  setCount,
  call,
}: {
  itemKey: string
  setCount: UsePersistedState<number>[1]
  call: (setCount: UsePersistedState<number>[1]) => void
}) => {
  useLayoutEffect(() => {
    if (itemKey === 'b') call(setCount)
  }, [itemKey, setCount, call])

  return null
}

const LayoutCallHolder = ({
  definition,
  itemKey,
  call,
}: {
  definition: AsyncPersistedStateDefinition
  itemKey: string
  call: (setCount: UsePersistedState<number>[1]) => void
}) => {
  const [count, setCount] = useAsyncPersistedState(definition, itemKey, 0)

  return (
    <>
      <span data-testid="value">{`${itemKey}:${count}`}</span>
      <LayoutCaller itemKey={itemKey} setCount={setCount} call={call} />
    </>
  )
}

const LayoutWriter = ({
  itemKey,
  setCount,
  writes,
}: {
  itemKey: string
  setCount: UsePersistedState<number>[1]
  writes: Promise<void>[]
}) => {
  useLayoutEffect(() => {
    if (itemKey === 'b') writes.push(Promise.resolve(setCount(previous => previous + 1)))
  }, [itemKey, setCount, writes])

  return null
}

const KeptSetterHolder = ({
  definition,
  itemKey,
  writes,
}: {
  definition: AsyncPersistedStateDefinition
  itemKey: string
  writes: Promise<void>[]
}) => {
  const [, setCount] = useAsyncPersistedState(definition, itemKey, 0)
  const [keptSetCount] = useState(() => setCount)

  return <LayoutWriter itemKey={itemKey} setCount={keptSetCount} writes={writes} />
}

describe('a setter called from a layout effect in the commit that changes the key', () => {
  test('starts an updater for the new key from storage, shown once its write runs', async () => {
    const { holdReads, releaseReads, readEntry, definition } = setupAsync({ a: 1, b: 10 }, { ownChanges: 'unreported' })
    const call = (setCount: UsePersistedState<number>[1]): void => {
      void setCount(previous => previous + 1)
    }
    const { rerender } = render(<LayoutCallHolder definition={definition} itemKey="a" call={call} />)

    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toContain('a:1')

    holdReads()

    act(() => {
      rerender(<LayoutCallHolder definition={definition} itemKey="b" call={call} />)
    })

    expect(screen.getByTestId('value').textContent).toContain('b:0')
    expect(readEntry()).toEqual({ a: 1, b: 10 })

    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toContain('b:11')
    expect(readEntry()).toEqual({ a: 1, b: 11 })
  })

  test('starts an updater from storage for a setter kept for the key being left', async () => {
    const { entryKey, stored, readEntry, definition } = setupAsync({ a: 10, b: 20 }, { ownChanges: 'unreported' })
    const writes: Promise<void>[] = []
    const { rerender } = render(<KeptSetterHolder definition={definition} itemKey="a" writes={writes} />)

    await flushPendingWork()

    stored[entryKey] = JSON.stringify({ a: 30, b: 20 })

    act(() => {
      rerender(<KeptSetterHolder definition={definition} itemKey="b" writes={writes} />)
    })
    await act(async () => {
      await Promise.all(writes)
    })

    // The hook shows `b` from this commit on, so the setter for `a` acts for a key it does not show.
    expect(readEntry()).toEqual({ a: 31, b: 20 })
  })
})

describe('a setter kept while the key changes and changes back', () => {
  const mountRoundTripHook = (item?: object, initialValue = 0) => {
    const fixture = setupAsync(item, { ownChanges: 'unreported' })
    const hook = renderHook(
      ({ itemKey }) => useAsyncPersistedState<number>(fixture.definition, itemKey, initialValue),
      {
        initialProps: { itemKey: 'a' },
      },
    )

    return { ...fixture, hook }
  }

  test('still derives from and shows its key', async () => {
    const { hook, readEntry } = mountRoundTripHook({ a: 10 })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    await visit(hook, 'b')

    await visit(hook, 'a')

    await act(async () => {
      await hook.result.current[1](15)
    })

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    // The kept setter is from the first visit of `a`; it must start from the 15 set since.
    expect(readEntry()).toEqual({ a: 16 })
    expect(hook.result.current[0]).toBe(16)
  })

  test('derives from what storage holds for a key the hook has not committed', async () => {
    const { hook, entryKey, stored, readEntry } = mountRoundTripHook({ a: 10 })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await act(async () => {
      await hook.result.current[1](20)
    })

    // Another writer moves `a` while `b` is shown; fails if the setter starts from its record's 10.
    stored[entryKey] = JSON.stringify({ a: 30, b: 20 })

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 31, b: 20 })
    expect(hook.result.current[0]).toBe(20)
  })

  test('falls back to the initial value given with its own key once storage no longer holds it', async () => {
    // Deriving from the earlier visit's memory, which last held 5, would store a: 6.
    const { hook, entryKey, stored, readEntry } = mountRoundTripHook(undefined, 100)

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    await act(async () => {
      await keptSetter(5)
    })

    await visit(hook, 'b')

    stored[entryKey] = JSON.stringify({})

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 101 })
  })

  test('rejects for an entry it cannot read before calling the updater, leaving the entry', async () => {
    const { hook, entryKey, stored } = mountRoundTripHook({ a: 1 })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    await visit(hook, 'b')

    stored[entryKey] = 'not json'

    const updater = vi.fn((previous: number) => previous + 1)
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

  test('lands after the writes queued before it, so neither loses the other', async () => {
    const { hook, readEntry } = mountRoundTripHook({ a: 10 })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await act(async () => {
      await hook.result.current[1](20)
    })

    const setterForB = hook.result.current[1]

    // Both start before either reads the entry; only the queue keeps the second read after the first write.
    await act(async () => {
      const writeForB = setterForB(40)

      await keptSetter(previous => previous + 1)
      await writeForB
    })

    expect(readEntry()).toEqual({ a: 11, b: 40 })
  })
})

const ShownNumber = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [value] = useAsyncPersistedState<number>(definition, 'k', 0)

  return <div role="status">{String(value)}</div>
}

describe('a report still being checked when its visit ends', () => {
  test('does not apply after <Activity> hides the hook and shows it again', async () => {
    // A check keeps the run it started in; the record's run at settle time would be the new, open one.
    const { entryKey, heldRead, holdReads, heldReadCount, releaseAllBut, writeExternally, definition } = setupAsync(
      { k: 1 },
      { ownChanges: 'unreported' },
    )
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <ShownNumber definition={definition} />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await flushPendingWork()

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 2 }) })
    })

    await flushPendingWork()

    expect(heldReadCount()).toBe(1)

    const checkBeforeHide = heldRead(0)

    rerender(tree('hidden'))

    await flushPendingWork()

    // Hidden, the hook has no subscription, so this change reaches it only through the load on showing.
    writeExternally({ [entryKey]: JSON.stringify({ k: 3 }) })

    rerender(tree('visible'))

    await flushPendingWork()

    await act(async () => {
      releaseAllBut(checkBeforeHide)
    })

    expect(screen.getByRole('status').textContent).toBe('3')

    await act(async () => {
      checkBeforeHide.release()
    })

    expect(screen.getByRole('status').textContent).toBe('3')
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

describe('an update that waits for storage, for a visit that has ended or never ran', () => {
  test('does not reach a later visit of the same key', async () => {
    // Fails if the update applies once its visit has ended: 11 shown while storage holds the 7 set after it.
    const { holdReads, releaseReads, readEntry, definition } = setupAsync({ a: 10 }, { ownChanges: 'unreported' })

    holdReads()

    const hook = renderHook(({ itemKey }) => useAsyncPersistedState<number>(definition, itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })

    await flushPendingWork()

    const writes = [startWrite(() => hook.result.current[1](previous => previous + 1))]

    await visit(hook, 'b')

    await visit(hook, 'a')

    writes.push(startWrite(() => hook.result.current[1](7)))

    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 7 })
    expect(hook.result.current[0]).toBe(7)
  })
})

/** Hands its latest setter to `held`, so the test can call it while the tree is hidden. */
const SetterHolder = ({
  definition,
  held,
}: {
  definition: AsyncPersistedStateDefinition
  held: { setter: UsePersistedState<number>[1] }
}) => {
  const [count, setCount] = useAsyncPersistedState<number>(definition, 'a', 0)

  held.setter = setCount

  return <span data-testid="value">{count}</span>
}

const VisitCounter = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [visits, setVisits] = useAsyncPersistedState<number>(definition, 'visits', 0)
  const hasCounted = React.useRef(false)

  useEffect(() => {
    if (hasCounted.current) return

    hasCounted.current = true
    void setVisits(previous => previous + 1)
  }, [setVisits])

  return <span data-testid="value">{visits}</span>
}

describe('an update that waits for storage while its visit is paused or run again', () => {
  test('keeps a value whose turn came while <Activity> hid the hook as the base of a set made while hidden', async () => {
    const { entryKey, stored, heldRead, heldReadCount, holdReads, releaseReads, readEntry, definition } = setupAsync(
      { a: 10 },
      { ownChanges: 'unreported' },
    )
    const held: { setter: UsePersistedState<number>[1] } = { setter: async () => undefined }
    const view = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <SetterHolder definition={definition} held={held} />
      </React.Activity>
    )

    holdReads()

    const { rerender } = render(view('visible'))

    await flushPendingWork()

    const write = startWrite(() => held.setter(previous => previous + 1))

    await flushPendingWork()

    // The load, then the update's turn in the write queue.
    expect(heldReadCount()).toBe(2)

    await act(async () => {
      heldRead(0).release()
    })

    expect(screen.getByTestId('value').textContent).toContain('10')

    act(() => {
      rerender(view('hidden'))
    })

    await act(async () => {
      releaseReads()
      await write
    })

    expect(readEntry()).toEqual({ a: 11 })

    // Moved on silently, so an updater that read storage instead of the paused visit's value would store 41.
    stored[entryKey] = JSON.stringify({ a: 40 })

    await act(async () => {
      await held.setter(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 12 })

    act(() => {
      rerender(view('visible'))
    })

    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toContain('12')
    expect(readEntry()).toEqual({ a: 12 })
  })

  test('is shown when StrictMode runs the effects again after an effect gave it only in the first run', async () => {
    const { readEntry, definition } = setupAsync({ visits: 5 }, { ownChanges: 'unreported' })

    render(<VisitCounter definition={definition} />, { reactStrictMode: true })

    await flushPendingWork()
    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toContain('6')
    expect(readEntry()).toEqual({ visits: 6 })
  })
})

const FirstLayoutSetter = ({
  setCount,
  order,
  progress,
}: {
  setCount: UsePersistedState<number>[1]
  order: string[]
  progress: { hasSetFromChild: boolean }
}) => {
  useLayoutEffect(() => {
    if (progress.hasSetFromChild) return

    progress.hasSetFromChild = true
    void Promise.resolve(setCount(previous => previous + 1)).then(() => {
      order.push('write settled')
    })
  }, [setCount, order, progress])

  return null
}

const OrderedHolder = ({
  definition,
  order,
  countWrites,
  holdReads,
  progress,
}: {
  definition: AsyncPersistedStateDefinition
  order: string[]
  countWrites: () => number
  holdReads: () => void
  progress: { hasSetFromChild: boolean }
}) => {
  const [count, setCount] = useAsyncPersistedState<number>(definition, 'a', 0)

  useEffect(() => {
    order.push(`holder passive effect, after ${countWrites()} write`)
    // The hook's load effect ran just before this one; its read is still behind a microtask, so it is held.
    holdReads()
  }, [order, countWrites, holdReads])

  return (
    <>
      <span>{count}</span>
      <FirstLayoutSetter setCount={setCount} order={order} progress={progress} />
    </>
  )
}

describe('an update whose queued write runs before its visit has run its effects', () => {
  test('resolves, stays unshown, and is shown by the load the visit starts afterwards', async () => {
    // Off `act`, which would flush passive effects before the write queue settles.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const wasActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT
    const fixture = setupAsync({ a: 10 }, { ownChanges: 'unreported' })
    const order: string[] = []
    const holder = (
      <OrderedHolder
        definition={fixture.definition}
        order={order}
        countWrites={() => fixture.set.mock.calls.length}
        holdReads={fixture.holdReads}
        progress={{ hasSetFromChild: false }}
      />
    )
    const container = document.createElement('div')
    const root = createRoot(container)

    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false

    try {
      root.render(holder)

      for (let tick = 0; tick < 50 && fixture.heldReadCount() === 0; tick += 1) {
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      for (let tick = 0; tick < 10; tick += 1) await new Promise(resolve => setTimeout(resolve, 0))

      expect(order).toEqual(['write settled', 'holder passive effect, after 1 write'])
      expect(fixture.heldReadCount()).toBe(1)
      expect(container.textContent).toBe('0')

      fixture.releaseReads()

      for (let tick = 0; tick < 50 && container.textContent !== '11'; tick += 1) {
        await new Promise(resolve => setTimeout(resolve, 0))
      }

      expect(container.textContent).toBe('11')
      expect(fixture.readEntry()).toEqual({ a: 11 })
    } finally {
      root.unmount()
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment
    }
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

describe('a waiting update whose read fails', () => {
  test('rejects, leaves the updater unrun, and lets a later plain value apply at once', async () => {
    // The `1` holds the mount's load, so the record has taken nothing and the updater waits.
    const { get, definition } = setupAsync({ a: 10 }, { deferredReads: 1 })
    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const updater = vi.fn((previous: number) => previous + 1)

    await flushPendingWork()

    get.mockRejectedValueOnce(new Error('read failed'))

    const rejection = startWrite(() => hook.result.current[1](updater)).catch((err: unknown) => err)

    await flushPendingWork()

    expect(await rejection).toBeInstanceOf(Error)
    expect(updater).not.toHaveBeenCalled()
    expect(hook.result.current[0]).toBe(0)

    act(() => {
      hook.result.current[1](5)
    })

    expect(hook.result.current[0]).toBe(5)
  })
})

describe('a report checked while an updater waits for storage', () => {
  test.each([
    [
      'applies if the updater throws',
      (): number => {
        throw new Error('updater failed')
      },
      20,
      expect.any(Error),
    ],
    ['gives way to the value the updater takes', (previous: number) => previous + 1, 21, undefined],
  ])('%s', async (_, updater, expected, outcome) => {
    const { entryKey, heldReadCount, holdReads, readEntry, releaseReads, writeExternally, definition } = setupAsync(
      { a: 10 },
      { ownChanges: 'unreported' },
    )

    holdReads()

    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 20 }) })
    })

    await flushPendingWork()

    const settled = startWrite(() => hook.result.current[1](updater)).catch((err: unknown) => err)

    await flushPendingWork()

    // Held: the load, the report check and the updater's read; released together below.
    expect(heldReadCount()).toBe(3)

    await act(async () => {
      releaseReads()
      await settled
    })

    expect(await settled).toEqual(outcome)
    expect(readEntry()).toEqual({ a: expected })
    expect(hook.result.current[0]).toBe(expected)
  })
})

describe('a lazy initial value', () => {
  test('runs once per key visit, not on every render', async () => {
    const { definition } = setupAsync(undefined, { ownChanges: 'unreported' })
    const initialValue = vi.fn(() => 0)
    const hook = renderHook(({ itemKey }) => useAsyncPersistedState(definition, itemKey, initialValue), {
      initialProps: { itemKey: 'a', tick: 0 },
    })

    expect(hook.result.current[0]).toBe(0)

    await flushPendingWork()

    expect(hook.result.current[0]).toBe(0)

    hook.rerender({ itemKey: 'a', tick: 1 })
    hook.rerender({ itemKey: 'a', tick: 2 })

    expect(initialValue).toHaveBeenCalledTimes(1)

    hook.rerender({ itemKey: 'b', tick: 3 })
    hook.rerender({ itemKey: 'b', tick: 4 })

    await flushPendingWork()

    expect(initialValue).toHaveBeenCalledTimes(2)
  })
})

describe('a removal another writer makes', () => {
  test('resets the hook to the initial value it is given now, not the one its key started with', async () => {
    const { entryKey, remove, definition } = setupAsync({ k: 'stored' })
    const { result, rerender } = renderHook(
      ({ initialValue }) => useAsyncPersistedState(definition, 'k', initialValue),
      {
        initialProps: { initialValue: 'first' },
      },
    )

    await flushPendingWork()

    expect(result.current[0]).toBe('stored')

    rerender({ initialValue: 'second' })

    await act(async () => {
      await remove(entryKey)
    })

    expect(result.current[0]).toBe('second')
  })
})
