import { definePersistedState, useAsyncPersistedState } from '../../../src'
import { local as storage } from '../../../src/storages/browser-storage'
import { useEffect } from 'react'
import { renderHook, act, waitFor } from '@testing-library/react'
import type { AsyncStorage } from '../../../src/@types/storage'
import { flushPendingWork } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { createFakeAsyncStorage, setupAsync, visit } from './fixtures'
import { countItemSerializations } from '../../helpers/count-item-serializations'

describe('hook defined correctly', () => {
  const definition = definePersistedState('test', storage)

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

  test('calls an updater once to show it, once on each replay before its turn, and once at its turn', async () => {
    // Fails if a replay calls the updater more than once: the log holds an extra call on 7.
    const failure = new Error('set failed')
    const { entryKey, set, writeExternally, readEntry, definition } = setupAsync(
      { count: 10 },
      { ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'count', 0))
    const updater = vi.fn((previous: number) => previous + 1)

    await flushPendingWork()
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      // The report's check takes its turn first, so it confirms 20 while both sets are pending.
      writeExternally({ [entryKey]: JSON.stringify({ count: 20 }) })

      const failedWrite = result.current[1](7)
      const updaterWrite = result.current[1](updater)

      await expect(failedWrite).rejects.toBe(failure)
      await updaterWrite
    })

    // The hook calls the updater on 7 to show it. The check confirms 20, and its replay applies the plain 7 still
    // pending, then calls the updater on 7. The write of 7 fails, and its replay calls the updater on the confirmed 20.
    // The updater's turn calls it on 20 and stores 21. The landing of its own write calls it no more.
    expect(updater.mock.calls).toEqual([[7], [7], [20], [20]])
    expect(readEntry()).toEqual({ count: 21 })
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

describe('setting the value a hook already holds', () => {
  // NaN is the value `===` would call changed, so it tells `Object.is` apart from it. Its write is held: once it lands,
  // the definition delivers the stored `null`, which is a change of its own.
  test('commits nothing while the write is pending, even for NaN', async () => {
    const { holdWrites, releaseWrites, entryKey, stored, definition } = setupAsync()
    let commits = 0
    const { result } = renderHook(() => {
      // The hook may be called once to find that nothing changed; an effect runs only for a commit.
      useEffect(() => {
        commits += 1
      })

      return useAsyncPersistedState<number>(definition, 'held', Number.NaN)
    })

    await flushPendingWork()

    const commitsBefore = commits

    holdWrites()
    act(() => {
      void result.current[1](Number.NaN)
    })

    expect(commits).toBe(commitsBefore)

    // A setter that did nothing would also pass the count above, so check that the set wrote.
    releaseWrites()

    await waitFor(() => expect(stored[entryKey]).toBe('{"held":null}'))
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

describe('a definition made on every render', () => {
  test('applies an updater after the earlier set that is still pending, though its write takes another queue', async () => {
    const fake = createFakeAsyncStorage({ entries: { 'persisted_state_hook:fresh': '{"a":1}' }, timing: 'microtask' })
    const { result, rerender } = renderHook(() =>
      useAsyncPersistedState<number>(definePersistedState('fresh', fake.asyncStorage), 'a', 0),
    )

    await flushPendingWork()
    fake.holdWrites()

    // Each render's definition has a write queue of its own. The updater's write therefore takes its turn while the
    // earlier write, from the first definition, is still held.
    const earlierWrite = startWrite(() => result.current[1](7))

    await flushPendingWork()
    rerender()

    const laterWrite = startWrite(() => result.current[1](previous => previous + 1))

    await flushPendingWork()
    await act(async () => {
      fake.releaseWrites()
      await earlierWrite
      await laterWrite
    })

    expect(JSON.parse(fake.stored['persisted_state_hook:fresh'])).toEqual({ a: 8 })
  })

  test('lets writes from two renders overlap, so the later one drops the key the earlier one stored', async () => {
    // Fails if the definitions of one name made in two renders share one write queue: the entry keeps both keys. The
    // README documents this limitation, so a change that removes it changes the README too.
    const fake = createFakeAsyncStorage({ timing: 'microtask' })
    const { result, rerender } = renderHook(() => {
      const definition = definePersistedState('fresh', fake.asyncStorage)

      return {
        setA: useAsyncPersistedState<number>(definition, 'a', 0)[1],
        setB: useAsyncPersistedState<number>(definition, 'b', 0)[1],
      }
    })

    await flushPendingWork()
    fake.holdWrites()

    // Each render makes a definition with its own write queue. Each write reads the entry before the other lands, so
    // each merges its key into an entry without the other's key, and the write of `b` lands last.
    const firstRenderWrite = startWrite(() => result.current.setA(1))

    await flushPendingWork()
    rerender()

    const secondRenderWrite = startWrite(() => result.current.setB(2))

    await flushPendingWork()
    await act(async () => {
      fake.releaseWrites()
      await firstRenderWrite
      await secondRenderWrite
    })

    expect(JSON.parse(fake.stored['persisted_state_hook:fresh'])).toEqual({ b: 2 })
  })
})

describe('hooks that share one entry', () => {
  test('parse the entry once, however many hooks read it', async () => {
    const { definition, entryKey, stored } = setupAsync({ shared: 'before', sibling: 1 })
    const before = stored[entryKey]
    const parse = vi.spyOn(JSON, 'parse')
    const parsesOf = (raw: string): number => parse.mock.calls.filter(([text]) => text === raw).length
    const hooks = Array.from({ length: 5 }, () =>
      renderHook(() => useAsyncPersistedState<string>(definition, 'shared', 'initial')),
    )

    await flushPendingWork()

    expect(parsesOf(before)).toBe(1)

    await act(async () => {
      await hooks[0].result.current[1]('after')
    })
    await flushPendingWork()

    const after = stored[entryKey]

    // The write parses the entry it merges into afresh, so it never hands storage an object a hook holds.
    expect(parsesOf(before)).toBe(2)
    expect(parsesOf(after)).toBe(1)
    expect(hooks.map(hook => hook.result.current[0])).toEqual(Array(5).fill('after'))
  })

  test('serialize an item once on mount and once per change, however many hooks hold its key', async () => {
    const { definition } = setupAsync({ shared: { marker: 'item', count: 1 } })
    const stringify = vi.spyOn(JSON, 'stringify')
    const hooks = Array.from({ length: 3 }, () =>
      renderHook(() => useAsyncPersistedState(definition, 'shared', { marker: 'item', count: 0 })),
    )

    await flushPendingWork()

    expect(countItemSerializations(stringify)).toBe(1)

    stringify.mockClear()

    await act(async () => {
      await hooks[0].result.current[1]({ marker: 'item', count: 2 })
    })
    await flushPendingWork()

    expect(countItemSerializations(stringify)).toBe(1)
    expect(hooks.map(hook => hook.result.current[0])).toEqual(Array(3).fill({ marker: 'item', count: 2 }))
  })

  test('keep a value a hook mutates in place out of the entry a sibling writes', async () => {
    const { definition, readEntry } = setupAsync({ a: { n: 1 }, b: 1 })
    const a = renderHook(() => useAsyncPersistedState(definition, 'a', { n: 0 }))
    const b = renderHook(() => useAsyncPersistedState(definition, 'b', 0))

    await flushPendingWork()

    a.result.current[0].n = 99

    await act(async () => {
      await b.result.current[1](2)
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: { n: 1 }, b: 2 })
  })

  test.each([
    ['an adapter that reports its own writes', 'immediate'],
    ['an adapter that does not report its own writes', 'unreported'],
  ] as const)("start an updater from a sibling's write that the caller awaited (%s)", async (_name, ownChanges) => {
    const { readEntry, definition } = setupAsync({ a: 5 }, { ownChanges, timing: 'microtask' })
    const { result } = renderHook(() => ({
      first: useAsyncPersistedState<number>(definition, 'a', 0),
      second: useAsyncPersistedState<number>(definition, 'a', 0),
    }))

    await flushPendingWork()

    // The definition hands the 20 to the second hook as its own write, so that hook has confirmed it when this updater
    // is called.
    await act(async () => {
      await result.current.first[1](20)
      await result.current.second[1](previous => previous + 1)
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 21 })
    expect(result.current.first[0]).toBe(21)
    expect(result.current.second[0]).toBe(21)
  })
})
