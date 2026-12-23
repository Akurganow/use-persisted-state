import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '../../../src'
import React, { Suspense, startTransition } from 'react'
import { renderHook, act, render, screen } from '@testing-library/react'
import type { AsyncPersistedStateDefinition, UseAsyncPersistedState } from '../../../src/@types/hook'
import type { AsyncStorage } from '../../../src/@types/storage'
import type { MockInstance } from 'vitest'
import {
  Suspender,
  type SuspenseGate,
  createSuspenseGate,
  flushPendingWork,
  renderUnderActivity,
} from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { landIncrement, setupAsync, visit } from './fixtures'

type SuspendingCounterControls = { setCount: UseAsyncPersistedState<number>[1] }

/** Suspends while the hook shows 1, and hands its setter to `controls`. */
const SuspendingCounter = ({
  definition,
  gate,
  controls,
}: {
  definition: AsyncPersistedStateDefinition
  gate: SuspenseGate
  controls: SuspendingCounterControls
}) => {
  const [count, setCount] = useAsyncPersistedState<number>(definition, 'a', 0)

  controls.setCount = setCount

  return (
    <>
      <span data-testid="value">{count}</span>
      {count === 1 && <Suspender gate={gate} />}
    </>
  )
}

describe('a backend that fails the read', () => {
  let consoleError: MockInstance

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  test('reports the failure and mounts on the initial value', async () => {
    const failure = new Error('storage unavailable')
    const failingStorage: AsyncStorage = {
      get: vi.fn(() => Promise.reject(failure)),
      set: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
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

  test('starts an updater given after a failed load from what storage holds', async () => {
    // Fails if the failed load confirms the initial value: storage then holds 1.
    const { get, readEntry, definition } = setupAsync({ a: 5 })

    get.mockRejectedValueOnce(new Error('storage unavailable'))

    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    await landIncrement(result.current[1])

    expect(readEntry()).toEqual({ a: 6 })
    expect(result.current[0]).toBe(6)
  })
})

/** Keeps the hook's setter and what it shows, for a case that calls the setter while `<Activity>` hides the hook. */
const ActivityHolder = ({
  definition,
  held,
}: {
  definition: AsyncPersistedStateDefinition
  held: { setter: UseAsyncPersistedState<number>[1]; shown: number }
}) => {
  const [shown, setter] = useAsyncPersistedState<number>(definition, 'a', 0)

  held.setter = setter
  held.shown = shown

  return null
}

/** Renders the hook in an `<Activity>` and returns the latest setter and shown value, plus `hide` and `show`. */
function renderInActivity(definition: AsyncPersistedStateDefinition) {
  const held: { setter: UseAsyncPersistedState<number>[1]; shown: number } = {
    setter: async () => undefined,
    shown: 0,
  }
  const rerenderIn = renderUnderActivity(() => <ActivityHolder definition={definition} held={held} />, 'visible')

  return {
    held,
    hide: () => act(() => rerenderIn('hidden')),
    show: () => act(() => rerenderIn('visible')),
  }
}

/**
 * Loads a hook on `a` over `item`, on an adapter that does not report its own writes, then makes the next `set`
 * reject with `failure`.
 */
async function renderWithFailingSet(failure: Error, item: { a: number }, options: { deferredReads?: number } = {}) {
  const fixture = setupAsync(item, { ...options, ownChanges: 'unreported' })
  const { result } = renderHook(() => useAsyncPersistedState<number>(fixture.definition, 'a', 0))

  await flushPendingWork()
  fixture.rejectNextSet(failure)

  return { ...fixture, result }
}

describe('write failures', () => {
  test.each([
    ['an empty shared entry', '', SyntaxError],
    ['an unreadable entry', '{"alpha":"one"', SyntaxError],
    ['a non-object entry', 'null', TypeError],
  ])(
    'rejects for %s, preserves its bytes, rolls back, and recovers the queue',
    async (_name, persistedEntry, ErrorType) => {
      const { entryKey, set, stored, definition } = setupAsync()

      stored[entryKey] = persistedEntry

      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))

      await flushPendingWork()
      consoleError.mockClear()

      await act(async () => {
        await expect(result.current[1]('requested')).rejects.toBeInstanceOf(ErrorType)
      })

      expect(result.current[0]).toBe('initial')
      expect(stored[entryKey]).toBe(persistedEntry)
      expect(set).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()

      stored[entryKey] = '{"alpha":"one"}'

      await act(async () => {
        await result.current[1]('accepted')
      })

      expect(stored[entryKey]).toBe('{"alpha":"one","gamma":"accepted"}')
    },
  )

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

  test('keeps the screen when an updater throws while a transition holds back an earlier set', async () => {
    // Fails if the updater that throws is shown as a value: the held set then reaches the screen as the fallback.
    const { holdWrites, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const gate = createSuspenseGate(new Promise<never>(() => undefined))
    const controls: SuspendingCounterControls = { setCount: async () => undefined }

    render(
      <Suspense fallback={<span data-testid="fallback" />}>
        <SuspendingCounter definition={definition} gate={gate} controls={controls} />
      </Suspense>,
    )
    await flushPendingWork()
    // Neither set settles, so only the updater itself can change what is shown.
    holdWrites()

    await act(async () => {
      startTransition(() => void controls.setCount(1))
    })
    await act(async () => {
      void controls.setCount(() => {
        throw new Error('updater failed')
      })
    })

    expect(screen.queryByTestId('fallback')).toBeNull()
    expect(screen.getByTestId('value').textContent).toBe('5')
  })

  test('runs an updater that throws on the shown value again at its turn, on the report a check confirms', async () => {
    // Fails if the setter rejects when the updater throws on the value the hook shows: it rejects, and 6 is never stored.
    const { entryKey, holdReads, releaseReads, writeExternally, readEntry, definition } = setupAsync(
      { a: 1 },
      { ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const updater = (previous: number): number => {
      if (previous === 1) throw new Error('not on 1')

      return previous + 1
    }

    await flushPendingWork()
    holdReads()
    // The hook shows 1 while the check of this report reads.
    writeExternally({ [entryKey]: JSON.stringify({ a: 5 }) })
    await flushPendingWork()

    const write = startWrite(() => result.current[1](updater))

    await act(async () => {
      releaseReads()
      await write
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 6 })
    expect(result.current[0]).toBe(6)
  })

  test("rejects a failed clear with the backend's error when a hook throws on the report held on it", async () => {
    // Fails if the hooks' error from the held report replaces the backend's: the clear rejects with `reset failed`.
    const failure = new Error('remove failed')
    const { remove, deliverChanges, definition } = setupAsync({ a: 5 }, { ownChanges: 'queued' })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    let shouldThrow = false
    const initialValue = (): number => {
      if (shouldThrow) throw new Error('reset failed')

      return 0
    }
    let fail: () => void = () => undefined

    renderHook(() => useAsyncPersistedState<number>(definition, 'a', initialValue))
    await flushPendingWork()
    // The first clear lands, and the adapter holds back its report.
    await act(async () => {
      await clearPersistedState(definition)
    })
    await flushPendingWork()

    remove.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => {
        fail = resolve
      })

      throw failure
    })
    shouldThrow = true

    const clearing = startWrite(() => clearPersistedState(definition)).catch((error: unknown) => error)

    await flushPendingWork()
    // The first clear's report arrives while the second is under way, so the feed holds it on the second.
    deliverChanges(1)
    await act(async () => {
      fail()
      expect(await clearing).toBe(failure)
    })
    // The check of the held report finds the entry removed, and the hook's reset throws.
    await flushPendingWork()

    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('reset'), new Error('reset failed'))
  })

  test('rejects on serialization failure, preserves the entry, rolls back, and recovers the queue', async () => {
    const persistedEntry = '{"alpha":"one"}'
    const { entryKey, set, stored, definition } = setupAsync({ alpha: 'one' })
    const { result } = renderHook(() => useAsyncPersistedState<object>(definition, 'gamma', {}))
    const circular: { self?: unknown } = {}
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    circular.self = circular
    await flushPendingWork()

    await act(async () => {
      await expect(result.current[1](circular)).rejects.toBeInstanceOf(TypeError)
    })

    expect(result.current[0]).toEqual({})
    expect(stored[entryKey]).toBe(persistedEntry)
    expect(set).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()

    await act(async () => {
      await result.current[1]({ accepted: true })
    })

    expect(stored[entryKey]).toBe('{"alpha":"one","gamma":{"accepted":true}}')
  })

  test('propagates a write-time backend get failure, rolls back, and recovers the queue', async () => {
    const failure = new Error('get failed')
    const { entryKey, get, set, stored, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))

    await flushPendingWork()
    get.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1]('requested')).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe('initial')
    expect(set).not.toHaveBeenCalled()

    await act(async () => {
      await result.current[1]('accepted')
    })

    expect(stored[entryKey]).toBe('{"gamma":"accepted"}')
  })

  test('propagates a backend set failure, rolls back, and recovers the queue', async () => {
    const failure = new Error('set failed')
    const { entryKey, set, stored, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))

    await flushPendingWork()
    set.mockRejectedValueOnce(failure)

    // Repeats the steps of 'propagates a write-time backend get failure, rolls back, and recovers the queue' above.
    // jscpd:ignore-start
    await act(async () => {
      await expect(result.current[1]('requested')).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe('initial')
    expect(stored[entryKey]).toBeUndefined()
    // jscpd:ignore-end

    await act(async () => {
      await result.current[1]('accepted')
    })

    expect(stored[entryKey]).toBe('{"gamma":"accepted"}')
  })

  test('shows its confirmed value once a write fails, not a change nobody reported', async () => {
    const failure = new Error('set failed')
    const { entryKey, stored, readEntry, result } = await renderWithFailingSet(failure, { a: 5 })

    // Another writer changes the entry without a report. Only a read could tell the hook 6.
    stored[entryKey] = JSON.stringify({ a: 6 })

    await act(async () => {
      await expect(result.current[1](7)).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe(5)
    expect(readEntry()).toEqual({ a: 6 })
  })

  test('shows the object it decoded when a failed write left the stored item as it was', async () => {
    const failure = new Error('set failed')
    const { entryKey, set, stored, definition } = setupAsync({ a: { n: 5 } }, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<{ n: number }>(definition, 'a', { n: 0 }))

    await flushPendingWork()

    const decoded = result.current[0]

    expect(decoded).toEqual({ n: 5 })

    // Another key changes without a report, so a read of the entry would decode a new object.
    stored[entryKey] = JSON.stringify({ a: { n: 5 }, b: 1 })
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1]({ n: 7 })).rejects.toBe(failure)
    })

    // The item is the one the hook held, so the hook keeps its own object.
    expect(result.current[0]).toBe(decoded)
  })

  test('shows the value from before a failed updater at once, and lands the next updater on it', async () => {
    const failure = new Error('set failed')
    const { readEntry, result } = await renderWithFailingSet(failure, { a: 10 })

    await act(async () => {
      await expect(result.current[1](previous => previous + 1)).rejects.toBe(failure)
    })

    // No flush in between: a handled rejection finds the screen already rolled back.
    expect(result.current[0]).toBe(10)

    await landIncrement(result.current[1])

    expect(result.current[0]).toBe(11)
    expect(readEntry()).toEqual({ a: 11 })
  })

  test('starts an updater given after a failed set from the value it shows, not from a change nobody reported', async () => {
    // Fails if the failed set drops the confirmed value, so the updater starts from what storage holds: it stores 51.
    // Below, storage moves to 50 while the hook shows 10, so the two starting points give different results.
    const failure = new Error('set failed')
    const { entryKey, stored, readEntry, result } = await renderWithFailingSet(failure, { a: 10 })

    await act(async () => {
      await expect(result.current[1](7)).rejects.toBe(failure)
    })

    // Another writer changes the entry without a report.
    stored[entryKey] = JSON.stringify({ a: 50 })

    await landIncrement(result.current[1])

    expect(result.current[0]).toBe(11)
    expect(readEntry()).toEqual({ a: 11 })
  })

  test('shows a change nobody reported once a later report of the entry brings it, after a failed write', async () => {
    // Fails if the failed write keeps the hook from applying a later report: it stays on 5.
    const failure = new Error('set failed')
    const { entryKey, stored, writeExternally, result } = await renderWithFailingSet(failure, { a: 5 })

    // Repeats the steps of 'shows its confirmed value once a write fails, not a change nobody reported' above.
    // jscpd:ignore-start
    stored[entryKey] = JSON.stringify({ a: 6 })

    await act(async () => {
      await expect(result.current[1](7)).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe(5)
    // jscpd:ignore-end

    // Another writer's report of another key carries the whole entry, `a` included.
    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 6, b: 1 }) })
    })
    await flushPendingWork()

    expect(result.current[0]).toBe(6)
  })

  test("shows another writer's value that equals the one its failed write carried", async () => {
    // Fails if the report of that value is taken for the failed write's own: the hook stays on 5.
    const failure = new Error('set failed')
    const { entryKey, writeExternally, result } = await renderWithFailingSet(failure, { a: 5 })

    await act(async () => {
      await expect(result.current[1](7)).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe(5)

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 7 }) })
    })
    await flushPendingWork()

    expect(result.current[0]).toBe(7)
  })

  test('shows a change nobody reported once the next load reads it, after a failed write', async () => {
    // Fails if the hook does not read the entry again when it is shown: it stays on 5.
    const failure = new Error('set failed')
    const { entryKey, set, stored, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const { held, hide, show } = renderInActivity(definition)

    await flushPendingWork()

    stored[entryKey] = JSON.stringify({ a: 6 })
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(held.setter(7)).rejects.toBe(failure)
    })

    expect(held.shown).toBe(5)

    // Showing the hook again starts a load.
    hide()
    show()
    await flushPendingWork()

    expect(held.shown).toBe(6)
  })

  test('takes a waiting updater off the screen when its write fails after the load showed it', async () => {
    // Fails if the failed write leaves its updater on the screen: it stays on 11.
    const failure = new Error('set failed')
    const { set, releaseAndSettle, readEntry, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    let failWrite: () => void = () => undefined

    await flushPendingWork()
    set.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          failWrite = () => reject(failure)
        }),
    )

    const write = startWrite(() => result.current[1](previous => previous + 1)).catch((error: unknown) => error)

    // The load is held, so the updater waits for a value. Its write reads 10, and its `set` stays pending.
    await flushPendingWork()

    expect(result.current[0]).toBe(0)

    await releaseAndSettle()

    expect(result.current[0]).toBe(11)

    await act(async () => {
      failWrite()
      expect(await write).toBe(failure)
    })

    expect(result.current[0]).toBe(10)
    expect(readEntry()).toEqual({ a: 10 })
  })

  test.each([
    ['a value', 7],
    ['an updater, which waits for the load', (previous: number) => previous + 1],
  ])(
    'shows the initial value once the write of %s fails while the load is held, then the load',
    async (_name, newState) => {
      const failure = new Error('set failed')
      const { readEntry, releaseAndSettle, result } = await renderWithFailingSet(
        failure,
        { a: 10 },
        { deferredReads: 1 },
      )

      await act(async () => {
        await expect(result.current[1](newState)).rejects.toBe(failure)
      })

      // Nothing confirmed a value, so the failed set leaves the hook on its initial value.
      expect(result.current[0]).toBe(0)

      await releaseAndSettle()

      // A failed write confirms nothing, so the held load still applies.
      expect(result.current[0]).toBe(10)
      expect(readEntry()).toEqual({ a: 10 })
    },
  )

  test('replays the sets made after a failed write on its confirmed value', async () => {
    const failure = new Error('set failed')
    const { entryKey, stored, readEntry, result } = await renderWithFailingSet(failure, { a: 5 })

    // Another writer changes the entry without a report, so a read after the failure would start the updater from 50.
    stored[entryKey] = JSON.stringify({ a: 50 })

    await act(async () => {
      const failedWrite = result.current[1](7)
      const laterWrite = result.current[1](previous => previous + 1)

      await expect(failedWrite).rejects.toBe(failure)
      await laterWrite
    })

    // The updater no longer starts from the failed 7, and the change nobody reported is no base for it.
    expect(result.current[0]).toBe(6)
    expect(readEntry()).toEqual({ a: 6 })
  })

  test('keeps showing a later plain value when the write of an earlier waiting updater fails', async () => {
    const failure = new Error('set failed')
    const { holdWrites, releaseWrites, readEntry, releaseAndSettle, result } = await renderWithFailingSet(
      failure,
      { a: 10 },
      { deferredReads: 1 },
    )

    // `renderWithFailingSet` set the next `set` to reject, so the first write below fails. The later writes are
    // held, so nothing changes the screen between the failure and the assertion after it.
    holdWrites()

    // The load is held, so the updaters wait for a value, and the plain 5 shows at once.
    const failedWrite = startWrite(() => result.current[1](previous => previous + 1)).catch((error: unknown) => error)
    const laterWrites = [
      startWrite(() => result.current[1](previous => previous + 10)),
      startWrite(() => result.current[1](5)),
    ]

    expect(result.current[0]).toBe(5)

    await act(async () => {
      expect(await failedWrite).toBe(failure)
    })

    // The 5 is still pending, so the hook does not go back to its initial value.
    expect(result.current[0]).toBe(5)

    await act(async () => {
      releaseWrites()
      await Promise.all(laterWrites)
    })
    await releaseAndSettle()

    expect(result.current[0]).toBe(5)
    expect(readEntry()).toEqual({ a: 5 })
  })

  test('lets an earlier write land when a pending updater throws on the value that write confirms', async () => {
    const { readEntry, definition } = setupAsync({ a: 1 }, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<number | null>(definition, 'a', 0))

    await flushPendingWork()

    // JSON stores `NaN` as `null`. The updater accepts the `NaN` it is shown on, and throws on the `null` that the
    // landed write confirms, so the replay at that landing meets the error before the updater's own turn.
    const failure = new Error('updater failed')
    const updater = (previous: number | null): number => {
      if (previous === null) throw failure

      return 2
    }

    await act(async () => {
      const earlierWrite = result.current[1](Number.NaN)
      const updaterWrite = result.current[1](updater)

      await expect(earlierWrite).resolves.toBeUndefined()
      await expect(updaterWrite).rejects.toBe(failure)
    })

    expect(result.current[0]).toBeNull()
    expect(readEntry()).toEqual({ a: null })
  })

  test('rejects with the write error and shows its confirmed value when the failed write left a corrupt entry', async () => {
    const failure = new Error('set failed')
    const { entryKey, stored, set, get, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const readsBefore = get.mock.calls.length

    // The write's own read finds a good entry. The write then corrupts it and fails, and nothing reads the entry after.
    set.mockImplementationOnce(async () => {
      stored[entryKey] = '{"a":5'

      throw failure
    })

    await act(async () => {
      await expect(result.current[1](7)).rejects.toBe(failure)
    })
    await flushPendingWork()

    // Only the write's own read: a read after the failure would find the corrupt entry.
    expect(get.mock.calls.length - readsBefore).toBe(1)
    expect(result.current[0]).toBe(5)
    expect(consoleError).not.toHaveBeenCalled()
  })

  test('keeps the object it shows after a failed write when another hook writes', async () => {
    const failure = new Error('set failed')
    const { set, definition } = setupAsync({ a: { n: 5 } })
    const hookA = renderHook(() => useAsyncPersistedState<{ n: number }>(definition, 'a', { n: 0 }))
    const hookB = renderHook(() => useAsyncPersistedState<number>(definition, 'b', 0))

    await flushPendingWork()

    const loaded = hookA.result.current[0]

    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(hookA.result.current[1]({ n: 7 })).rejects.toBe(failure)
    })

    expect(hookA.result.current[0]).toBe(loaded)

    // This backend reports its own writes, and the report of an unchanged item must not give the hook a new object.
    await act(async () => {
      await hookB.result.current[1](60)
    })
    await flushPendingWork()

    expect(hookA.result.current[0]).toBe(loaded)
  })

  test('shows the initial value the hook now has when a failed write follows a removal', async () => {
    const failure = new Error('set failed')
    const { entryKey, remove, rejectNextSet, definition } = setupAsync({ a: 'stored' })
    const { result, rerender } = renderHook(
      ({ initialValue }) => useAsyncPersistedState<string>(definition, 'a', initialValue),
      { initialProps: { initialValue: 'x' } },
    )

    await flushPendingWork()

    expect(result.current[0]).toBe('stored')

    // The record keeps the `initialValue` it started with, 'x'. A removal resets the hook to the one passed now.
    rerender({ initialValue: 'y' })
    await act(async () => {
      await remove(entryKey)
    })
    await flushPendingWork()

    expect(result.current[0]).toBe('y')

    rejectNextSet(failure)

    await act(async () => {
      await expect(result.current[1]('z')).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe('y')
  })

  test('keeps what a later visit of the key shows when a write of an earlier visit fails late', async () => {
    const failure = new Error('set failed')
    const { entryKey, set, stored, holdReads, releaseReads, readEntry, definition } = setupAsync(
      { a: 5 },
      { ownChanges: 'unreported' },
    )
    const hook = renderHook(({ itemKey }) => useAsyncPersistedState<number>(definition, itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })
    let failWrite = (): void => undefined

    await flushPendingWork()

    set.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => {
        failWrite = resolve
      })

      throw failure
    })

    const failedWrite = startWrite(() => hook.result.current[1](7)).catch((error: unknown) => error)

    await flushPendingWork()

    // The loads of the next visits read behind the failing write. They stay held after it, so the screen shows what
    // the failure leaves on the later visit of `a`.
    stored[entryKey] = JSON.stringify({ a: 6 })
    holdReads()
    await visit(hook, 'b')
    await visit(hook, 'a')

    expect(hook.result.current[0]).toBe(0)

    await act(async () => {
      failWrite()
      expect(await failedWrite).toBe(failure)
    })

    // The earlier visit's confirmed 5 must not reach the later visit, which has the same key.
    expect(hook.result.current[0]).toBe(0)

    await act(async () => {
      releaseReads()
    })
    await flushPendingWork()

    expect(hook.result.current[0]).toBe(6)

    await landIncrement(hook.result.current[1])

    expect(readEntry()).toEqual({ a: 7 })
  })

  test('keeps the next updater waiting on reveal after a failed waiting set under <Activity>', async () => {
    const failure = new Error('set failed')
    const { set, holdReads, releaseReads, readEntry, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { held, hide, show } = renderInActivity(definition)

    // The load is held, so the hook has no value and an updater waits for one.
    await flushPendingWork()
    hide()
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(held.setter(previous => previous + 1)).rejects.toBe(failure)
    })

    // Showing the hook starts a load, which stays held. The failed write confirmed nothing, so the hook still has no
    // value, and the next updater waits as the first one did.
    holdReads()
    show()

    expect(held.shown).toBe(0)

    const write = startWrite(() => held.setter(previous => previous + 1))

    expect(held.shown).toBe(0)

    await act(async () => {
      releaseReads()
      await write
    })

    expect(held.shown).toBe(11)
    expect(readEntry()).toEqual({ a: 11 })
  })

  test('shows the landed set when a later one fails, after <Activity> hid the hook during two waiting sets', async () => {
    const { set, rejectNextSet, holdReads, releaseReads, readEntry, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { held, hide, show } = renderInActivity(definition)
    const writeAsUsual = set.getMockImplementation()

    if (!writeAsUsual) throw new Error('the fake has no set implementation')

    // The load is held, so both updaters wait. The first write lands 11, and the second write fails.
    await flushPendingWork()
    hide()
    set.mockImplementationOnce(writeAsUsual)
    const failure = new Error('set failed')

    rejectNextSet(failure)

    const first = startWrite(() => held.setter(previous => previous + 1))
    const second = startWrite(() => held.setter(previous => previous + 1))

    await act(async () => {
      await first
      await expect(second).rejects.toBe(failure)
    })

    // Showing the hook starts a load, which stays held. The landed write confirmed 11 while the hook was hidden.
    holdReads()
    show()

    expect(held.shown).toBe(11)

    const write = startWrite(() => held.setter(previous => previous + 1))

    expect(held.shown).toBe(12)

    await act(async () => {
      releaseReads()
      await write
    })

    expect(readEntry()).toEqual({ a: 12 })
  })

  test('shows its confirmed value when the hook is shown again after <Activity> hid it during a failed set', async () => {
    const failure = new Error('set failed')
    const { entryKey, set, stored, holdReads, releaseAndSettle, releaseReads, definition } = setupAsync(
      { a: 10 },
      { ownChanges: 'unreported' },
    )
    const { held, hide, show } = renderInActivity(definition)

    await flushPendingWork()

    // The write's own read is held, so the hook can be hidden before the write fails.
    holdReads()
    set.mockRejectedValueOnce(failure)

    const write = startWrite(() => held.setter(7))

    expect(held.shown).toBe(7)

    hide()
    // Another writer changes the entry without a report.
    stored[entryKey] = JSON.stringify({ a: 6 })

    await act(async () => {
      releaseReads()
      await expect(write).rejects.toBe(failure)
    })

    // Showing the hook starts a load, which stays held. The failure reached the hidden hook, so it no longer shows 7, and
    // the change nobody reported is not confirmed.
    holdReads()
    show()

    expect(held.shown).toBe(10)

    await releaseAndSettle()
  })

  test.each(['get', 'remove'] as const)(
    'rejects a clear whose %s fails, removes nothing, and recovers the queue',
    async method => {
      const failure = new Error(`${method} failed`)
      const persistedEntry = '{"gamma":"kept"}'
      const { entryKey, stored, definition, ...fake } = setupAsync({ gamma: 'kept' })

      fake[method].mockRejectedValueOnce(failure)

      await act(async () => {
        await expect(clearPersistedState(definition)).rejects.toBe(failure)
      })

      expect(stored[entryKey]).toBe(persistedEntry)

      await act(async () => {
        await clearPersistedState(definition)
      })

      expect(stored[entryKey]).toBeUndefined()
    },
  )
})
