import createPersistedState, { clearPersistedState, definePersistedState, useAsyncPersistedState } from '../../../src'
import { local as chromeLocal } from '../../../src/storages/chrome-storage'
import React from 'react'
import { renderHook, act, render, screen } from '@testing-library/react'
import type { AsyncPersistedStateDefinition } from '../../../src/@types/hook'
import type { AsyncStorage, StorageChange, StorageChangeListener } from '../../../src/@types/storage'
import { STRICT_MODES, flushPendingWork, renderUnderActivity } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { createChangeListeners } from '../../helpers/create-change-listeners'
import { createFakeAsyncStorage, holdNextSettlement, landIncrement, setupAsync, visit } from './fixtures'

// The adapter registers its one extension listener when it is imported. `clearMocks` erases the record of that call
// before each case, so the listener is read here, before the first case.
const fireExtensionChange = vi.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)?.[0] as (
  changes: { [key: string]: { newValue?: unknown } },
  areaName: string,
) => void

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

  test('through a deprecated factory waits for the writes queued before it', async () => {
    // Fails if the factory's clear does not share its hook's queue: the held write lands last and stays in storage.
    const { entryKey, stored, asyncStorage, holdWrites, releaseWrites } = setupAsync()
    const [useDeprecatedState, clear] = createPersistedState('fixture', asyncStorage)
    const { result } = renderHook(() => useDeprecatedState('draft', 'initial'))

    holdWrites()

    const write = startWrite(() => result.current[1]('typed just before'))
    const cleared = startWrite(clear)

    // A clear that skips the queue has time here to finish, before the held write has stored an entry.
    await flushPendingWork()
    await flushPendingWork()

    await act(async () => {
      releaseWrites()
      await write
      // The write reached storage, so the clear has an entry to remove.
      expect(stored[entryKey]).toBe('{"draft":"typed just before"}')
      await cleared
    })

    expect(stored[entryKey]).toBeUndefined()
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

      await flushPendingWork()

      expect(result.current[0]).toBe('two')

      unmount()

      expect(listenerCount()).toBe(0)
    },
  )

  test('keeps the storage listener until the last hook of the definition unmounts', async () => {
    const { listenerCount, definition } = setupAsync()
    const first = renderHook(() => useAsyncPersistedState<string>(definition, 'first', 'initial'))
    const second = renderHook(() => useAsyncPersistedState<string>(definition, 'second', 'initial'))

    await flushPendingWork()

    expect(listenerCount()).toBe(1)

    first.unmount()

    expect(listenerCount()).toBe(1)

    second.unmount()

    expect(listenerCount()).toBe(0)
  })

  // On an adapter that does not report its own writes, an outside write of a value the definition wrote must still
  // reach a hook mounted later, or that hook shows a value storage no longer holds. Here the hook receives the write,
  // then leaves before the outside write lands.
  test('lets an outside write of a value it delivered reach a hook mounted after every hook left', async () => {
    const { entryKey, writeExternally, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const first = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    await act(async () => {
      await first.result.current[1](7)
    })
    first.unmount()
    writeExternally({ [entryKey]: JSON.stringify({ a: 8 }) })

    const second = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 7 }) })
    })
    await flushPendingWork()

    expect(second.result.current[0]).toBe(7)
  })

  // Here the write lands after the last hook has left, so no hook receives it.
  test('lets an outside write of a value no hook received reach a later hook', async () => {
    // Repeats the setup of
    // 'lets an outside write of a value it delivered reach a hook mounted after every hook left' above.
    // jscpd:ignore-start
    const { entryKey, writeExternally, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const first = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    // jscpd:ignore-end

    const setter = first.result.current[1]

    first.unmount()
    await act(async () => {
      await setter(7)
    })
    // Repeats the closing steps of
    // 'lets an outside write of a value it delivered reach a hook mounted after every hook left' above.
    // jscpd:ignore-start
    writeExternally({ [entryKey]: JSON.stringify({ a: 8 }) })

    const second = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 7 }) })
    })
    await flushPendingWork()

    expect(second.result.current[0]).toBe(7)
    // jscpd:ignore-end
  })
})

describe('a write or removal through the definition, on an adapter that does not report its own writes', () => {
  test("reaches a sibling hook, whose next updater starts from the sibling's write", async () => {
    const { readEntry, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const a = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const b = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    await act(async () => {
      await a.result.current[1](7)
    })
    await act(async () => {
      await b.result.current[1](20)
    })
    await flushPendingWork()

    await landIncrement(a.result.current[1])

    expect(readEntry()).toEqual({ a: 21 })
  })

  test('keeps a load that read before a clear from showing what the clear removed', async () => {
    const { readEntry, releaseAndSettle, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    await act(async () => {
      await clearPersistedState(definition)
    })
    await releaseAndSettle()

    expect(result.current[0]).toBe(0)

    await landIncrement(result.current[1])

    expect(result.current[0]).toBe(1)
    expect(readEntry()).toEqual({ a: 1 })
  })

  test('makes a clear reject with what a hook throws while resetting, after the removal', async () => {
    const resetError = new Error('reset failed')
    let shouldThrow = false
    const initialValue = (): number => {
      if (shouldThrow) throw resetError

      return 0
    }
    const { entryKey, stored, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })

    renderHook(() => useAsyncPersistedState<number>(definition, 'a', initialValue))
    await flushPendingWork()

    shouldThrow = true

    await act(async () => {
      await expect(clearPersistedState(definition)).rejects.toBe(resetError)
    })

    expect(stored[entryKey]).toBeUndefined()
  })

  test('resets the hook on a second clear, after the hook kept a write made while the first removal settled', async () => {
    const { entryKey, stored, remove, writeExternally, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    let settleRemoval: () => void = () => undefined

    // The removal takes effect at once and settles when the test says.
    remove.mockImplementationOnce(async () => {
      delete stored[entryKey]
      await new Promise<void>(resolve => {
        settleRemoval = resolve
      })
    })

    const firstClear = startWrite(() => clearPersistedState(definition))

    await flushPendingWork()
    // Another writer stores 9 after the removal took effect. The hook's check of that report reads behind the clear, so
    // the hook takes the delivered removal first and then the 9.
    writeExternally({ [entryKey]: JSON.stringify({ a: 9 }) })
    await act(async () => {
      settleRemoval()
      await firstClear
    })
    await flushPendingWork()

    expect(result.current[0]).toBe(9)

    await act(async () => {
      await clearPersistedState(definition)
    })
    await flushPendingWork()

    expect(stored[entryKey]).toBeUndefined()
    expect(result.current[0]).toBe(0)
  })
})

/**
 * Mounts a writer hook on `a` with the first of two definitions of `name` over one fake that holds `entry`. Returns
 * `holdNextSetThroughSecond`, which rerenders the writer with the second definition and holds the next `set`.
 */
function renderWriterOnFirstOfTwoDefinitions(name: string, entry: string) {
  const entryKey = `persisted_state_hook:${name}`
  const fake = createFakeAsyncStorage({ entries: { [entryKey]: entry }, ownChanges: 'unreported' })
  const first = definePersistedState(name, fake.asyncStorage)
  const second = definePersistedState(name, fake.asyncStorage)
  const writer = renderHook(({ definition }) => useAsyncPersistedState<number>(definition, 'a', 0), {
    initialProps: { definition: first },
  })

  // Not async: the caller's next step must run in the same tick as the rerender and the held `set`.
  const holdNextSetThroughSecond = () => {
    const { promise: held, resolve: releaseHeld } = Promise.withResolvers<void>()
    const setThroughFirst = writer.result.current[1]

    writer.rerender({ definition: second })
    fake.set.mockImplementationOnce(async items => {
      await held
      Object.assign(fake.stored, items)
    })

    return { setThroughFirst, releaseHeld }
  }

  return { entryKey, fake, first, writer, holdNextSetThroughSecond }
}

describe('a report dropped as the echo of one own write, while another own write of the same entry is under way', () => {
  test('still delivers the other write, which two definitions made during render queue apart', async () => {
    // Fails if a report the feed drops as an echo marks a pending write as reported: the sibling never receives the
    // held write and keeps the outside 3, while storage holds 2.
    const { entryKey, fake, first, writer, holdNextSetThroughSecond } = renderWriterOnFirstOfTwoDefinitions(
      'echo',
      '{"a":1}',
    )
    // The writer keeps the record, and so the feed, of `first` after it renders with `second`. The sibling listens to
    // that feed too.
    const sibling = renderHook(() => useAsyncPersistedState<number>(first, 'a', 0))

    await flushPendingWork()

    // The held write goes through the queue of `second`. Its `set` starts and stores nothing until released.
    const { setThroughFirst, releaseHeld } = holdNextSetThroughSecond()

    const heldWrite = startWrite(() => writer.result.current[1](2))

    await flushPendingWork()

    // The same entry, written through the queue of `first`, lands and is delivered while the held write is under way.
    await act(async () => {
      await setThroughFirst(2)
    })
    await flushPendingWork()

    expect(sibling.result.current[0]).toBe(2)

    // The feed drops this report as the echo of the landed write.
    fake.writeExternally({ [entryKey]: '{"a":2}' })
    // The sibling's check of this report reads behind the queue of `first`, so it applies 3.
    fake.writeExternally({ [entryKey]: '{"a":3}' })
    await flushPendingWork()

    expect(sibling.result.current[0]).toBe(3)

    await act(async () => {
      releaseHeld()
      await heldWrite
    })
    await flushPendingWork()

    expect(fake.stored[entryKey]).toBe('{"a":2}')
    expect(sibling.result.current[0]).toBe(2)
  })
})

describe('a value confirmed while an updater of the same hook is under way through another queue', () => {
  test('shows the value the updater computed at its turn, which its write stores', async () => {
    // Fails if the replay runs a computed updater again on the newly confirmed value: the hook shows 21 before the
    // updater's write stores 11.
    const { entryKey, fake, writer, holdNextSetThroughSecond } = renderWriterOnFirstOfTwoDefinitions(
      'computed',
      '{"a":10}',
    )

    await flushPendingWork()

    // The updater's write goes through the queue of `second`, computes 11 at its turn, and is held there.
    const { setThroughFirst, releaseHeld } = holdNextSetThroughSecond()

    const heldWrite = startWrite(() => writer.result.current[1](previous => previous + 1))

    await flushPendingWork()
    // A plain 20 lands through the queue of `first` and is confirmed while the updater's write is under way.
    await act(async () => {
      await setThroughFirst(20)
    })
    await flushPendingWork()

    expect(writer.result.current[0]).toBe(11)

    await act(async () => {
      releaseHeld()
      await heldWrite
    })
    await flushPendingWork()

    expect(fake.stored[entryKey]).toBe('{"a":11}')
    expect(writer.result.current[0]).toBe(11)
  })
})

describe('a late report of an older own write that matches a newer own write, which then fails', () => {
  test('is checked, so the hooks keep what storage holds and a later updater starts from it', async () => {
    // Fails if a report that matched the failed write reaches the hooks as an own write: both confirm 7 while storage
    // holds 5, and the sibling's updater stores 8.
    const { set, deliverChanges, readEntry, definition } = setupAsync({ a: 1 }, { ownChanges: 'queued' })
    const writer = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const sibling = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    let fail: () => void = () => undefined

    await flushPendingWork()
    // Both land, and the adapter holds back their reports.
    await act(async () => {
      await writer.result.current[1](7)
    })
    await act(async () => {
      await writer.result.current[1](5)
    })
    await flushPendingWork()

    set.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => {
        fail = resolve
      })

      throw new Error('set failed')
    })

    const attempt = startWrite(() => writer.result.current[1](7)).catch((error: unknown) => error)

    await flushPendingWork()
    // The report of the first 7 arrives while the second write of 7 is under way.
    deliverChanges(1)
    await flushPendingWork()
    await act(async () => {
      fail()
      await attempt
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 5 })
    expect(writer.result.current[0]).toBe(5)
    expect(sibling.result.current[0]).toBe(5)

    await landIncrement(sibling.result.current[1])
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 6 })
    expect(writer.result.current[0]).toBe(6)
    expect(sibling.result.current[0]).toBe(6)
  })
})

describe("a removal report that waits for its check while an updater's write is queued", () => {
  test("is applied once, at the write's read, so its later check keeps what the write stored", async () => {
    // Fails if the report's queued check applies it again after the write's read confirmed it: the hook shows the
    // initial 0 instead of the `undefined` the write stored, and the next updater starts from 0.
    const entryKey = 'persisted_state_hook:waiting-removal'
    const fake = createFakeAsyncStorage({ entries: { [entryKey]: '{"a":3}' }, ownChanges: 'unreported' })
    const listeners: StorageChangeListener[] = []
    const storage: AsyncStorage = {
      ...fake.asyncStorage,
      onChanged: {
        addListener: listener => {
          listeners.push(listener)
        },
        removeListener: listener => {
          listeners.splice(listeners.indexOf(listener), 1)
        },
        hasListener: listener => listeners.includes(listener),
      },
    }
    const definition = definePersistedState('waiting-removal', storage)
    const { result } = renderHook(() => useAsyncPersistedState<number | undefined>(definition, 'a', 0))
    let seen: number | undefined = -1

    await flushPendingWork()

    // The removal is reported after the setter is called and before its write takes its turn.
    const write = startWrite(() => {
      const setting = result.current[1](() => undefined)

      delete fake.stored[entryKey]

      for (const listener of [...listeners]) listener({ [entryKey]: { oldValue: '{"a":3}' } })

      return setting
    })

    await act(async () => {
      await write
    })
    await flushPendingWork()

    expect(fake.stored[entryKey]).toBe('{}')
    expect(result.current[0]).toBeUndefined()

    await act(async () => {
      await result.current[1](previous => {
        seen = previous

        return 7
      })
    })

    expect(seen).toBeUndefined()
  })
})

describe('an adapter that reuses one change object for every report', () => {
  test("checks another writer's late report, though the same object carried the hook's own write before", async () => {
    // Fails if the own-write mark sits on the adapter's object: the late report of 5 is taken as an own write and
    // confirmed without a check, so the hook shows 5 while storage holds 9.
    const entryKey = 'persisted_state_hook:reused'
    const fake = createFakeAsyncStorage({ entries: { [entryKey]: '{"a":1}' }, ownChanges: 'unreported' })
    const { listeners, onChanged } = createChangeListeners()
    const reused: StorageChange = {}
    const report = (newValue: string): void => {
      reused.newValue = newValue

      for (const listener of [...listeners]) listener({ [entryKey]: reused })
    }
    const storage: AsyncStorage = {
      ...fake.asyncStorage,
      // Reports its own write inside the call, before the call settles.
      set: async items => {
        await fake.asyncStorage.set(items)
        report(items[entryKey])
      },
      onChanged,
    }
    const definition = definePersistedState('reused', storage)
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    // Another writer stores 5, and its report is late.
    fake.stored[entryKey] = '{"a":5}'

    await act(async () => {
      await result.current[1](9)
    })
    await flushPendingWork()

    expect(result.current[0]).toBe(9)

    report('{"a":5}')
    await flushPendingWork()

    expect(fake.stored[entryKey]).toBe('{"a":9}')
    expect(result.current[0]).toBe(9)
  })
})

// A hook reads the entry to check a change only when another definition or writer made it. Its definition's own writes
// and removals reach it without a check, so the reads below are the write's and the clear's own.
describe('a write or removal through the definition, on an adapter that reports its own writes', () => {
  test('takes a write and a removal without a check when the adapter reports them inside the call', async () => {
    const { get, definition } = setupAsync({ a: 5 })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const readsBefore = get.mock.calls.length

    await act(async () => {
      await result.current[1](6)
    })
    await flushPendingWork()

    // The write reads the entry once. The backend reports it before the write lands, and the feed passes that report
    // on as the definition's own write, which the hook takes without a check.
    expect(get.mock.calls.length - readsBefore).toBe(1)
    expect(result.current[0]).toBe(6)

    await act(async () => {
      await clearPersistedState(definition)
    })
    await flushPendingWork()

    // The hook last received a value, so the clear removes the entry without reading it. The backend reports the
    // removal before it lands, and the hook takes that report as its definition's own removal, without a check.
    expect(get.mock.calls.length - readsBefore).toBe(1)
    expect(result.current[0]).toBe(0)
  })

  test('lets a sibling hook take the write without a check', async () => {
    // Fails if the definition's delivery of a written value is not marked as its own: the sibling checks it with a read.
    const { get, definition } = setupAsync({ a: 5 })
    const writer = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const sibling = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const readsBefore = get.mock.calls.length

    await act(async () => {
      await writer.result.current[1](6)
    })
    await flushPendingWork()

    // Only the write's own read.
    expect(get.mock.calls.length - readsBefore).toBe(1)
    expect(sibling.result.current[0]).toBe(6)
  })

  test('never runs an updater on its own result when the adapter reports the write before it lands', async () => {
    const { readEntry, definition } = setupAsync({ a: 10 })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const increment = vi.fn((previous: number) => previous + 1)

    await flushPendingWork()

    await act(async () => {
      await result.current[1](increment)
    })
    await flushPendingWork()

    // The report confirms 11 while the set is still pending, so a replay of the updater would compute 12.
    expect(increment).not.toHaveBeenCalledWith(11)
    expect(readEntry()).toEqual({ a: 11 })
    expect(result.current[0]).toBe(11)
  })

  // The fake settles in microtasks. With this fake, a report at depth 2 lands between the write settling and its
  // delivery. Depths 1 and 3 border it, so a shift by one microtask still leaves a depth in that window.
  test.each([1, 2, 3])(
    'takes a removal without a check, then shows a set, when the adapter reports each %i microtasks after the call',
    async depth => {
      const { get, definition } = setupAsync({ a: 5 }, { ownChanges: depth, timing: 'microtask' })
      const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

      await flushPendingWork()

      const readsBefore = get.mock.calls.length

      await act(async () => {
        await clearPersistedState(definition)
      })
      await flushPendingWork()

      // The hook has received nothing yet, so the clear reads the entry. The hook takes its definition's removal
      // without a check, whether the definition delivers it or the adapter's report stands in for that delivery.
      expect(get.mock.calls.length - readsBefore).toBe(1)

      await act(async () => {
        await result.current[1](6)
      })
      await flushPendingWork()

      expect(result.current[0]).toBe(6)
    },
  )

  test('leaves the hook alone when a clear finds the entry holding nothing', async () => {
    const { definition } = setupAsync()
    const initialValue = vi.fn(() => ({ draft: '' }))
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'draft', initialValue))

    await flushPendingWork()

    const shownBefore = result.current[0]
    const callsBefore = initialValue.mock.calls.length

    await act(async () => {
      await clearPersistedState(definition)
    })
    await flushPendingWork()

    expect(initialValue).toHaveBeenCalledTimes(callsBefore)
    expect(result.current[0]).toBe(shownBefore)
  })

  test('shows a set, then takes a removal without a check, when the adapter reports each after the call settles', async () => {
    const { get, deliverChanges, definition } = setupAsync({ a: 5 }, { ownChanges: 'queued' })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    // The backend's report of the write arrives after the definition delivered it, so the feed drops it as an echo.
    await act(async () => {
      await result.current[1](6)
      deliverChanges()
    })
    await flushPendingWork()

    expect(result.current[0]).toBe(6)

    const readsBefore = get.mock.calls.length

    await act(async () => {
      await clearPersistedState(definition)
      deliverChanges()
    })
    await flushPendingWork()

    // The hook last received a value, so the clear removes the entry without reading it. The hook takes its
    // definition's removal without a check, and drops the backend's later report of it as an echo.
    expect(get.mock.calls.length - readsBefore).toBe(0)
    expect(result.current[0]).toBe(0)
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
    const rerenderIn = renderUnderActivity(() => <ShownNumber definition={definition} />, 'visible')

    await flushPendingWork()

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 2 }) })
    })

    await flushPendingWork()

    expect(heldReadCount()).toBe(1)

    const checkBeforeHide = heldRead(0)

    rerenderIn('hidden')

    await flushPendingWork()

    // Hidden, the hook has no subscription, so this change reaches it only through the load on showing.
    writeExternally({ [entryKey]: JSON.stringify({ k: 3 }) })

    rerenderIn('visible')

    await flushPendingWork()

    releaseAllBut(checkBeforeHide)
    await flushPendingWork()

    expect(screen.getByRole('status').textContent).toBe('3')

    checkBeforeHide.release()
    await flushPendingWork()

    expect(screen.getByRole('status').textContent).toBe('3')
  })
})

describe('a report still being checked when a later report is skipped', () => {
  test.each([
    { change: 'returns the item to the shown value', laterEntry: JSON.stringify({ k: 1 }), errorCount: 0 },
    { change: 'leaves the entry without the item', laterEntry: JSON.stringify({ other: 1 }), errorCount: 0 },
    { change: 'leaves an entry that does not parse', laterEntry: 'not json', errorCount: 1 },
  ])('drops the earlier report once storage $change', async ({ laterEntry, errorCount }) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { entryKey, holdReads, heldReadCount, releaseReads, writeExternally, definition } = setupAsync(
      { k: 1 },
      { ownChanges: 'unreported' },
    )

    render(<ShownNumber definition={definition} />)
    // Repeats the steps of 'does not apply after <Activity> hides the hook and shows it again' above.
    // jscpd:ignore-start
    await flushPendingWork()

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 2 }) })
    })
    await flushPendingWork()
    // jscpd:ignore-end

    // The check of the report that carries 2 has read the entry while it held 2.
    expect(heldReadCount()).toBe(1)

    act(() => {
      writeExternally({ [entryKey]: laterEntry })
    })
    await flushPendingWork()

    // The subscription skipped the later report, so that report started no check.
    expect(heldReadCount()).toBe(1)

    releaseReads()
    await flushPendingWork()

    expect(screen.getByRole('status').textContent).toBe('1')
    expect(consoleError).toHaveBeenCalledTimes(errorCount)
  })

  test.each([
    {
      change: 'leaves the entry without the item',
      laterEntry: JSON.stringify({ other: 1 }),
      shown: '0',
      errorCount: 0,
    },
    { change: 'puts the shown item back', laterEntry: JSON.stringify({ k: 1 }), shown: '1', errorCount: 0 },
    { change: 'leaves an entry that does not parse', laterEntry: 'not json', shown: '1', errorCount: 1 },
  ])('settles a removal under check on $shown once storage $change', async ({ laterEntry, shown, errorCount }) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { entryKey, holdReads, heldReadCount, releaseReads, remove, writeExternally, definition } = setupAsync({
      k: 1,
    })

    render(<ShownNumber definition={definition} />)
    await flushPendingWork()

    holdReads()

    await act(async () => {
      await remove(entryKey)
    })
    await flushPendingWork()

    // The check of the removal has read the entry while it held nothing.
    expect(heldReadCount()).toBe(1)

    act(() => {
      writeExternally({ [entryKey]: laterEntry })
    })
    await flushPendingWork()

    releaseReads()
    await flushPendingWork()

    expect(screen.getByRole('status').textContent).toBe(shown)
    expect(consoleError).toHaveBeenCalledTimes(errorCount)
  })

  test('still applies a report whose check starts after the skip', async () => {
    const { entryKey, writeExternally, definition } = setupAsync({ k: 1 }, { ownChanges: 'unreported' })

    render(<ShownNumber definition={definition} />)
    await flushPendingWork()

    // This write changes only another item, so the subscription skips its report.
    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 1, other: 1 }) })
    })
    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 2, other: 1 }) })
    })
    await flushPendingWork()

    expect(screen.getByRole('status').textContent).toBe('2')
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

    await flushPendingWork()

    expect(result.current[0]).toBe('second')
  })
})

describe('another writer that changes the entry while an own write lands', () => {
  test("takes another writer's value stored after the own write and reported before that write settles", async () => {
    const { entryKey, asyncStorage, writeExternally, readEntry, definition } = setupAsync(
      { a: 1 },
      { ownChanges: 'immediate', timing: 'microtask' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    let hasWritten = false

    await flushPendingWork()

    // Runs when the backend reports the own 7, before the `set` call settles.
    asyncStorage.onChanged.addListener(changes => {
      const entry = changes[entryKey]?.newValue

      if (hasWritten || typeof entry !== 'string' || JSON.parse(entry).a !== 7) return

      hasWritten = true
      writeExternally({ [entryKey]: JSON.stringify({ a: 5 }) })
    })

    await act(async () => {
      await result.current[1](7)
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 5 })
    expect(result.current[0]).toBe(5)
  })
})

describe('another writer that changes the entry before an own write settles, on an adapter that does not report its own writes', () => {
  test("takes the other writer's value, though the hook skips the delivery of its own write meanwhile", async () => {
    const fake = createFakeAsyncStorage({
      entries: { 'persisted_state_hook:landing': JSON.stringify({ a: 0 }) },
      ownChanges: 'unreported',
      timing: 'microtask',
    })
    let hasWritten = false
    // The own write lands, then another tab stores 2, and its report arrives before the own `set` call settles.
    const storage: AsyncStorage = {
      ...fake.asyncStorage,
      set: async items => {
        await fake.asyncStorage.set(items)

        if (hasWritten) return

        hasWritten = true
        fake.writeExternally({ 'persisted_state_hook:landing': JSON.stringify({ a: 2 }) })
      },
    }
    const definition = definePersistedState('landing', storage)
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    await act(async () => {
      await result.current[1](1)
    })
    await flushPendingWork()

    expect(JSON.parse(fake.stored['persisted_state_hook:landing'])).toEqual({ a: 2 })
    expect(result.current[0]).toBe(2)
  })
})

describe('another writer that changes the item while an own write is under way', () => {
  test("hands its value to the hook's next updater, whose write reads it before the check does", async () => {
    // Fails if the hook's skip of its first write's delivery turns the waiting report down. The second updater then
    // starts from the 1, and storage loses the 100.
    const fixture = setupAsync({ a: 0 }, { ownChanges: 'unreported' })
    const { entryKey, writeExternally, readEntry, definition } = fixture
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const settle = holdNextSettlement(fixture)
    const increment = () => startWrite(() => result.current[1](previous => previous + 1))
    const writes = [increment(), increment()]

    await flushPendingWork()
    writeExternally({ [entryKey]: JSON.stringify({ a: 100 }) })

    await act(async () => {
      settle()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 101 })
    expect(result.current[0]).toBe(101)
  })

  test('hands its value to the updater whose write is reading the entry', async () => {
    // Fails if a report skipped during that read, before the 100 is reported, turns the report of the 100 down. The
    // updater then starts from the 1, and storage loses the 100.
    const { entryKey, get, stored, writeExternally, readEntry, definition } = setupAsync({ a: 1 })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    get.mockImplementationOnce(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 1, b: 9 }) })
      writeExternally({ [entryKey]: JSON.stringify({ a: 100, b: 9 }) })

      return { ...stored }
    })
    await landIncrement(result.current[1])

    expect(readEntry()).toEqual({ a: 101, b: 9 })
  })

  test.each([
    ['the hook', false],
    ['a hook that mounts after the change', true],
  ])(
    'keeps the own value in %s when that writer restores it, on an adapter that does not report its own writes',
    async (_, mountsLater) => {
      // Fails if the feed takes the report of the restored 1 for the echo of the own write. The check or the load, which
      // read the 2 before that, then leaves the hook on 2.
      const fixture = setupAsync({ a: 0 }, { ownChanges: 'unreported' })
      const { entryKey, holdReads, releaseAndSettle, writeExternally, readEntry, definition } = fixture
      const mount = () => renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
      const writer = mount()

      await flushPendingWork()

      const settle = holdNextSettlement(fixture)
      const write = startWrite(() => writer.result.current[1](1))

      await flushPendingWork()
      if (mountsLater) writer.unmount()
      writeExternally({ [entryKey]: JSON.stringify({ a: 2 }) })

      const { result } = mountsLater ? mount() : writer

      holdReads()

      await act(async () => {
        settle()
        await write
      })
      await flushPendingWork()
      // The read of the 2 is under way.
      writeExternally({ [entryKey]: JSON.stringify({ a: 1 }) })
      await releaseAndSettle()

      expect(readEntry()).toEqual({ a: 1 })
      expect(result.current[0]).toBe(1)
    },
  )
})

/** What a case of the test below needs to start an own call that takes effect at once and settles once `held` does. */
interface HeldCall {
  fixture: ReturnType<typeof setupAsync>
  held: Promise<void>
  setValue: (value: number) => Promise<void>
}

// The hook holds 9 from the load, or from an own write that the feed delivered, which leaves the feed awaiting its echo.
describe.each([
  ['the load', { a: 9 }, async () => undefined],
  ['an own write', { a: 5 }, (setValue: (value: number) => Promise<void>) => setValue(9)],
] as const)(
  'another writer that stores the item the hook holds from %s, while an own write or removal is under way',
  (_origin, item, takeHeldItem) => {
    test.each([
      [
        'a set',
        ({ fixture, held, setValue }: HeldCall) => {
          fixture.set.mockImplementationOnce(async items => {
            Object.assign(fixture.stored, items)
            await held
          })

          return setValue(6)
        },
      ],
      [
        'a clear',
        ({ fixture, held }: HeldCall) => {
          fixture.remove.mockImplementationOnce(async () => {
            delete fixture.stored[fixture.entryKey]
            await held
          })

          return clearPersistedState(fixture.definition)
        },
      ],
    ] as const)(
      "takes the other writer's value once %s settles, on an adapter that does not report its own writes",
      async (_, startHeldCall) => {
        // Fails if the hook confirms its own call over the other writer's 9: it shows 6 or 0. The report of 9 is skipped
        // as unchanged when nothing checks it. After the own write of 9, it can also be dropped as that write's echo.
        const fixture = setupAsync(item, { ownChanges: 'unreported' })
        const { stored, entryKey, writeExternally, definition } = fixture
        const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
        const { promise: held, resolve: settle } = Promise.withResolvers<void>()

        await flushPendingWork()
        await act(async () => {
          await takeHeldItem(result.current[1])
        })
        await flushPendingWork()

        const ownChange = startWrite(() => startHeldCall({ fixture, held, setValue: result.current[1] }))

        await flushPendingWork()
        // Stores the 9 the hook confirmed, after the own call took effect.
        writeExternally({ [entryKey]: JSON.stringify({ a: 9 }) })

        await act(async () => {
          settle()
          await ownChange
        })
        await flushPendingWork()

        expect(stored[entryKey]).toBe(JSON.stringify({ a: 9 }))
        expect(result.current[0]).toBe(9)
      },
    )
  },
)

/**
 * Flushes the loads, then starts `write` with its `set` held after it stored the items, lets another writer store
 * `entry` meanwhile, and settles the write. Returns how many reads started from the write on.
 */
async function countReadsAroundHeldWrite(
  fixture: ReturnType<typeof setupAsync>,
  write: () => Promise<void>,
  entry: object,
): Promise<number> {
  const { entryKey, get, writeExternally } = fixture
  const settle = holdNextSettlement(fixture)

  await flushPendingWork()

  const readsBefore = get.mock.calls.length
  const ownWrite = startWrite(write)

  await flushPendingWork()
  writeExternally({ [entryKey]: JSON.stringify(entry) })

  await act(async () => {
    settle()
    await ownWrite
  })
  await flushPendingWork()

  return get.mock.calls.length - readsBefore
}

describe('another writer that removes the item the hook holds while an own write is under way', () => {
  test('starts no check, as with any report that lacks the item', async () => {
    // Fails if every skipped report starts a check while an own write is under way: the write reads, then the check.
    const fixture = setupAsync({ a: 9 }, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<number>(fixture.definition, 'a', 0))

    expect(await countReadsAroundHeldWrite(fixture, () => result.current[1](6), { b: 1 })).toBe(1)
  })
})

describe("another writer's report while an own write of another key is under way", () => {
  test('starts no check for a hook whose item the write leaves as it was', async () => {
    // Fails if every hook checks a report of its item while any write of the definition is under way.
    const fixture = setupAsync({ a: 1, b: 2 }, { ownChanges: 'unreported' })

    renderHook(() => useAsyncPersistedState<number>(fixture.definition, 'a', 0))
    const hookB = renderHook(() => useAsyncPersistedState<number>(fixture.definition, 'b', 0))
    // The report leaves `a` as the hook of `a` holds it.
    const reads = await countReadsAroundHeldWrite(fixture, () => hookB.result.current[1](3), { a: 1, b: 3, c: 4 })

    // The write's own read, then the check of the hook of `b`, which held 2 when the report brought 3.
    expect(reads).toBe(2)
  })
})

describe('an updater called from a storage listener when the entry changes', () => {
  const entryKey = 'persisted_state_hook:count'
  const countOf = (entry: string | undefined): unknown => (entry === undefined ? undefined : JSON.parse(entry).count)

  type CountSetter = (update: (previous: number) => number) => Promise<void>

  /** Calls `setCount(c => c + 1)` the first time it sees the stored count at 5. */
  function incrementOnFive(getSetter: () => CountSetter | undefined) {
    let hasUpdated = false

    return (changes: { [key: string]: { newValue?: unknown } }): void => {
      const entry = changes[entryKey]?.newValue

      if (hasUpdated || typeof entry !== 'string' || countOf(entry) !== 5) return

      hasUpdated = true
      void getSetter()?.(previous => previous + 1)
    }
  }

  /** Builds the `incrementOnFive` listener for a hook on `count`, and returns it with a function that mounts that hook. */
  function createCounter(definition: AsyncPersistedStateDefinition) {
    let setCount: CountSetter | undefined

    return {
      listener: incrementOnFive(() => setCount),
      renderCount: (onRender?: (shown: number) => void) =>
        renderHook(() => {
          const hook = useAsyncPersistedState<number>(definition, 'count', 0)

          setCount = hook[1]
          onRender?.(hook[0])

          return hook
        }),
    }
  }

  /** Runs `steps` with a counter whose listener sits on the chrome-storage adapter, and removes the listener after. */
  async function withCounterOnExtension(
    steps: (renderCount: ReturnType<typeof createCounter>['renderCount']) => Promise<void>,
  ): Promise<void> {
    const { listener, renderCount } = createCounter(definePersistedState('count', chromeLocal))

    chromeLocal.onChanged.addListener(listener)

    try {
      await steps(renderCount)
    } finally {
      chromeLocal.onChanged.removeListener(listener)
    }
  }

  test('starts from the reported value when the listener runs after the hook', async () => {
    const fake = createFakeAsyncStorage({ entries: { [entryKey]: JSON.stringify({ count: 1 }) }, timing: 'microtask' })
    const { listener, renderCount } = createCounter(definePersistedState('count', fake.asyncStorage))
    const { result } = renderCount()

    await flushPendingWork()

    expect(result.current[0]).toBe(1)

    // Subscribed after the hook, so the hook's own listener has started checking the report when this one runs.
    fake.asyncStorage.onChanged.addListener(listener)

    await act(async () => {
      fake.writeExternally({ [entryKey]: JSON.stringify({ count: 5 }) })
    })
    await flushPendingWork()

    expect(countOf(fake.stored[entryKey])).toBe(6)
    expect(result.current[0]).toBe(6)
  })

  test('starts from the reported value when the listener runs before the hook (P2, #1071)', async () => {
    // Fails if the write's read does not confirm the report still waiting for its check: the updater's write starts
    // from 1, so storage and the hook end at 2.
    const fake = createFakeAsyncStorage({ entries: { [entryKey]: JSON.stringify({ count: 1 }) }, timing: 'microtask' })
    const { listener, renderCount } = createCounter(definePersistedState('count', fake.asyncStorage))

    // Subscribed before the hook mounts, so it runs before the hook's own listener sees the report.
    fake.asyncStorage.onChanged.addListener(listener)

    const { result } = renderCount()

    await flushPendingWork()

    // Repeats the steps of 'starts from the reported value when the listener runs after the hook' above.
    // jscpd:ignore-start
    expect(result.current[0]).toBe(1)

    await act(async () => {
      fake.writeExternally({ [entryKey]: JSON.stringify({ count: 5 }) })
    })
    await flushPendingWork()

    expect(countOf(fake.stored[entryKey])).toBe(6)
    expect(result.current[0]).toBe(6)
    // jscpd:ignore-end
  })

  test('shows the updater only on the value before the change or on the change, when the listener runs before the hook', async () => {
    // Fails if the hook shows the reported 5 before its check confirms it.
    const fake = createFakeAsyncStorage({ entries: { [entryKey]: JSON.stringify({ count: 1 }) }, timing: 'microtask' })
    const { listener, renderCount } = createCounter(definePersistedState('count', fake.asyncStorage))
    const shown: number[] = []

    fake.asyncStorage.onChanged.addListener(listener)

    const { result } = renderCount(value => shown.push(value))

    await flushPendingWork()

    expect(result.current[0]).toBe(1)

    const shownBefore = shown.length

    act(() => {
      fake.writeExternally({ [entryKey]: JSON.stringify({ count: 5 }) })
    })
    await flushPendingWork()

    // The README says the hook shows its confirmed value with the pending sets replayed on it. So it may show 2, the
    // updater on 1, then 6, the updater on the confirmed 5, and no other value.
    expect(shown.slice(shownBefore).filter(value => value !== 2 && value !== 6)).toEqual([])
    expect(result.current[0]).toBe(6)
  })

  test("starts from the value before the change when the write's read finds that the entry no longer holds the change", async () => {
    // Fails if the write's read confirms the report without checking the entry: it stores 6. Fails too if the write
    // starts from what storage holds: it stores 51.
    // Repeats the setup of 'starts from the reported value when the listener runs before the hook (P2, #1071)' above.
    // jscpd:ignore-start
    const fake = createFakeAsyncStorage({ entries: { [entryKey]: JSON.stringify({ count: 1 }) }, timing: 'microtask' })
    const { listener, renderCount } = createCounter(definePersistedState('count', fake.asyncStorage))

    fake.asyncStorage.onChanged.addListener(listener)

    const { result } = renderCount()

    await flushPendingWork()
    // jscpd:ignore-end

    await act(async () => {
      fake.writeExternally({ [entryKey]: JSON.stringify({ count: 5 }) })
      // Another writer moves the entry without a report before the updater's write reads it.
      fake.stored[entryKey] = JSON.stringify({ count: 50 })
    })
    await flushPendingWork()

    expect(countOf(fake.stored[entryKey])).toBe(2)
    expect(result.current[0]).toBe(2)
  })

  test('hands the change to the hook before a listener added earlier on the bundled chrome-storage extension adapter', async () => {
    // Fails if the adapter delivers to the listeners in the order they were added.
    await chrome.storage.local.set({ [entryKey]: JSON.stringify({ count: 1 }) })

    // `withCounterOnExtension` adds the listener before the callback mounts the hook.
    await withCounterOnExtension(async renderCount => {
      renderCount()

      await flushPendingWork()

      const get = vi.mocked(chrome.storage.local.get)
      const set = vi.mocked(chrome.storage.local.set)
      const readsBefore = get.mock.calls.length

      await act(async () => {
        const newValue = JSON.stringify({ count: 5 })

        await chrome.storage.local.set({ [entryKey]: newValue })
        fireExtensionChange({ [entryKey]: { newValue } }, 'local')
      })
      await flushPendingWork()

      const updaterWriteOrder = set.mock.invocationCallOrder.at(-1) ?? 0
      const readsBeforeUpdaterWrite = get.mock.invocationCallOrder
        .slice(readsBefore)
        .filter(order => order < updaterWriteOrder)

      // Both orders end at 6, so only the reads show the order. The hook's report check reads first, then the updater's
      // write reads. Had the listener run first, the updater's write would have taken its turn before the check. Then
      // only the write's own read would come before the updater's write.
      expect(readsBeforeUpdaterWrite).toHaveLength(2)
    })
  })

  test('starts from the reported value on the bundled extension adapter, whatever the listener order', async () => {
    await chrome.storage.local.set({ [entryKey]: JSON.stringify({ count: 1 }) })

    // Subscribed before the hook. The adapter hands a change to hook listeners before other listeners.
    await withCounterOnExtension(async renderCount => {
      const { result } = renderCount()

      await flushPendingWork()

      expect(result.current[0]).toBe(1)

      // Repeats the act block of
      // 'hands the change to the hook before a listener added earlier on the bundled chrome-storage extension adapter'
      // above.
      // jscpd:ignore-start
      await act(async () => {
        const newValue = JSON.stringify({ count: 5 })

        await chrome.storage.local.set({ [entryKey]: newValue })
        fireExtensionChange({ [entryKey]: { newValue } }, 'local')
      })
      await flushPendingWork()
      // jscpd:ignore-end

      const stored = (await chrome.storage.local.get(entryKey))[entryKey] as string

      expect(countOf(stored)).toBe(6)
      expect(result.current[0]).toBe(6)
    })
  })
})
