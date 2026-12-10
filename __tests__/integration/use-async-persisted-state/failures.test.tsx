import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '../../../src'
import React from 'react'
import { renderHook, render, act } from '@testing-library/react'
import type { AsyncPersistedStateDefinition, UseAsyncPersistedState } from '../../../src/@types/hook'
import type { AsyncStorage } from '../../../src/@types/storage'
import type { MockInstance } from 'vitest'
import { flushPendingWork } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { setupAsync, visit } from './fixtures'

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
  const view = (mode: 'visible' | 'hidden') => (
    <React.Activity mode={mode}>
      <ActivityHolder definition={definition} held={held} />
    </React.Activity>
  )
  const { rerender } = render(view('visible'))

  return {
    held,
    hide: () => act(() => rerender(view('hidden'))),
    show: () => act(() => rerender(view('visible'))),
  }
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

    await act(async () => {
      await expect(result.current[1]('requested')).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe('initial')
    expect(stored[entryKey]).toBeUndefined()

    await act(async () => {
      await result.current[1]('accepted')
    })

    expect(stored[entryKey]).toBe('{"gamma":"accepted"}')
  })

  test('shows what storage holds once a write fails, with no report to bring it', async () => {
    const failure = new Error('set failed')
    const { entryKey, set, stored, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    // Another writer changes the entry without a report.
    // The hook still shows 5, and only a read can tell it 6.
    stored[entryKey] = JSON.stringify({ a: 6 })
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1](7)).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe(6)
  })

  test('shows the object it decoded when a failed write left the stored item as it was', async () => {
    const failure = new Error('set failed')
    const { entryKey, set, stored, definition } = setupAsync({ a: { n: 5 } }, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<{ n: number }>(definition, 'a', { n: 0 }))

    await flushPendingWork()

    const decoded = result.current[0]

    expect(decoded).toEqual({ n: 5 })

    // Another key changes without a report, so the rollback read parses the entry again and decodes a new object.
    stored[entryKey] = JSON.stringify({ a: { n: 5 }, b: 1 })
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1]({ n: 7 })).rejects.toBe(failure)
    })

    // The item is the one the hook held, so the hook keeps its own object.
    expect(result.current[0]).toBe(decoded)
  })

  test('starts the next updater from what storage held after a failed one', async () => {
    const failure = new Error('set failed')
    const { set, readEntry, definition } = setupAsync({ a: 10 }, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1](previous => previous + 1)).rejects.toBe(failure)
    })

    // No flush in between: a handled rejection finds the screen already rolled back.
    expect(result.current[0]).toBe(10)

    await act(async () => {
      await result.current[1](previous => previous + 1)
    })

    expect(result.current[0]).toBe(11)
    expect(readEntry()).toEqual({ a: 11 })
  })

  test('keeps a value set while the read behind the failed write also fails', async () => {
    const writeFailure = new Error('set failed')
    const readFailure = new Error('read failed')
    const { entryKey, get, set, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    // The first two reads are one per write. The rollback read behind both is the third, and it fails.
    // `rejectNextSet` would fail the second write's own read instead, because it arms the next read of any kind.
    get
      .mockResolvedValueOnce({ [entryKey]: '{"a":5}' })
      .mockResolvedValueOnce({ [entryKey]: '{"a":5}' })
      .mockRejectedValueOnce(readFailure)
    set.mockRejectedValueOnce(writeFailure)

    await act(async () => {
      const failedWrite = result.current[1](7)
      const laterWrite = result.current[1](8)

      await expect(failedWrite).rejects.toBeInstanceOf(AggregateError)
      await laterWrite
    })

    // Putting back the value held before the failed set would wipe out the later one.
    expect(result.current[0]).toBe(8)
  })

  test('reads behind the writes another hook of the definition has queued', async () => {
    const failure = new Error('set failed')
    const { set, readEntry, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const first = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const second = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    set.mockRejectedValueOnce(failure)

    // The second hook's write is queued behind the first's, which fails.
    // Nothing reports it to the first hook.
    await act(async () => {
      const failedWrite = first.result.current[1](7)
      const queuedWrite = second.result.current[1](9)

      await expect(failedWrite).rejects.toBe(failure)
      await queuedWrite
    })

    expect(first.result.current[0]).toBe(9)
    expect(readEntry()).toEqual({ a: 9 })
  })

  test.each([
    ['a value', 7],
    ['an updater, which waits for the load', (previous: number) => previous + 1],
  ])('shows what storage holds once the write of %s fails while the load is held', async (_name, newState) => {
    const failure = new Error('set failed')
    const { set, readEntry, releaseAndSettle, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1](newState)).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe(10)

    await releaseAndSettle()

    // The held load lands last. It does not override the rollback, which took a value after the load began.
    expect(result.current[0]).toBe(10)
    expect(readEntry()).toEqual({ a: 10 })
  })

  test('rejects with both errors and shows the value held before the set when the rollback read fails too', async () => {
    const writeFailure = new Error('set failed')
    const readFailure = new Error('read failed')
    const { rejectNextSet, definition } = setupAsync({ a: 5 })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    rejectNextSet(writeFailure, readFailure)

    let rejection: unknown

    await act(async () => {
      rejection = await result.current[1](7).catch((error: unknown) => error)
    })

    expect(rejection).toBeInstanceOf(AggregateError)
    expect((rejection as AggregateError).errors).toHaveLength(2)
    expect((rejection as AggregateError).errors[0]).toBe(writeFailure)
    expect((rejection as AggregateError).errors[1]).toBe(readFailure)
    expect(result.current[0]).toBe(5)
  })

  test('lets a load still in flight apply when the write and the rollback read both fail', async () => {
    const writeFailure = new Error('set failed')
    const readFailure = new Error('read failed')
    const { rejectNextSet, releaseAndSettle, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    rejectNextSet(writeFailure, readFailure)

    await act(async () => {
      await expect(result.current[1](7)).rejects.toBeInstanceOf(AggregateError)
    })

    expect(result.current[0]).toBe(0)

    await releaseAndSettle()

    // Putting back the earlier value took no new value, so the load is not overtaken.
    expect(result.current[0]).toBe(10)
  })

  test('keeps a value set while the rollback read is held', async () => {
    const failure = new Error('set failed')
    const { entryKey, stored, rejectNextSet, heldReadCount, releaseReads, readEntry, definition } = setupAsync(
      { a: 5 },
      { ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    // Another writer changes the entry without a report. The held read will return 6, not what the later set stores.
    stored[entryKey] = JSON.stringify({ a: 6 })
    rejectNextSet(failure, 'hold')

    const failedWrite = startWrite(() => result.current[1](7))

    await flushPendingWork()

    expect(heldReadCount()).toBe(1)

    const laterWrite = startWrite(() => result.current[1](8))

    await act(async () => {
      releaseReads()
      await expect(failedWrite).rejects.toBe(failure)
      await laterWrite
    })

    expect(result.current[0]).toBe(8)
    expect(readEntry()).toEqual({ a: 8 })
  })

  test('rejects with the write error and shows the held value when the rollback read finds a corrupt entry', async () => {
    const failure = new Error('set failed')
    const { entryKey, stored, set, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    // The write's own read finds a good entry. The write then corrupts it and fails, so the rollback read cannot parse it.
    set.mockImplementationOnce(async () => {
      stored[entryKey] = '{"a":5'

      throw failure
    })

    await act(async () => {
      await expect(result.current[1](7)).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe(5)
    expect(consoleError).not.toHaveBeenCalled()
  })

  test('keeps the object a rollback showed when another hook writes', async () => {
    const failure = new Error('set failed')
    const { entryKey, stored, set, definition } = setupAsync({ a: { n: 5 } })
    const hookA = renderHook(() => useAsyncPersistedState<{ n: number }>(definition, 'a', { n: 0 }))
    const hookB = renderHook(() => useAsyncPersistedState<number>(definition, 'b', 0))

    await flushPendingWork()

    // Another writer changes the entry without a report, so the rollback shows 6.
    stored[entryKey] = JSON.stringify({ a: { n: 6 } })
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(hookA.result.current[1]({ n: 7 })).rejects.toBe(failure)
    })

    const shownByRollback = hookA.result.current[0]

    expect(shownByRollback).toEqual({ n: 6 })

    // This backend reports its own writes, and the report of an unchanged item must not give the hook a new object.
    await act(async () => {
      await hookB.result.current[1](60)
    })
    await flushPendingWork()

    expect(hookA.result.current[0]).toBe(shownByRollback)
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

  test.each([
    ['cannot parse the entry', '{"a":5'],
    ['finds the item held before the set', undefined],
    ['finds another item', '{"a":9}'],
  ])(
    'keeps what a later visit of the key shows when the rollback read of an earlier visit %s',
    async (_name, entryAtRollbackRead) => {
      const failure = new Error('set failed')
      const { entryKey, set, stored, holdReads, heldRead, releaseAllBut, releaseReads, readEntry, definition } =
        setupAsync({ a: 5 }, { ownChanges: 'unreported' })
      const hook = renderHook(({ itemKey }) => useAsyncPersistedState<number>(definition, itemKey, 0), {
        initialProps: { itemKey: 'a' },
      })

      await flushPendingWork()

      // The rollback read takes its snapshot when the set fails, then stays held until the key is visited again.
      set.mockImplementationOnce(async () => {
        if (entryAtRollbackRead !== undefined) stored[entryKey] = entryAtRollbackRead

        holdReads()

        throw failure
      })

      const failedWrite = startWrite(() => hook.result.current[1](7)).catch((error: unknown) => error)

      await flushPendingWork()

      const rollbackRead = heldRead(0)

      stored[entryKey] = JSON.stringify({ a: 6 })
      await visit(hook, 'b')
      await visit(hook, 'a')
      releaseAllBut(rollbackRead)
      await flushPendingWork()

      expect(hook.result.current[0]).toBe(6)

      await act(async () => {
        releaseReads()
        expect(await failedWrite).toBe(failure)
      })

      expect(hook.result.current[0]).toBe(6)

      await act(async () => {
        await hook.result.current[1](previous => previous + 1)
      })

      expect(readEntry()).toEqual({ a: 7 })
    },
  )

  test('shows what storage holds on reveal, and starts the next updater there, when <Activity> hid the hook during a waiting set', async () => {
    const failure = new Error('set failed')
    const { set, holdReads, releaseReads, readEntry, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { held, hide, show } = renderInActivity(definition)

    // The load is held, so the hook has taken no value and an updater waits.
    await flushPendingWork()
    hide()
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(held.setter(previous => previous + 1)).rejects.toBe(failure)
    })

    // Showing the hook starts a load. That load stays held, so only the rollback makes the next updater start from 10.
    holdReads()
    show()

    // The rollback reached the hidden hook, so the screen and the next updater's base agree before the load lands.
    expect(held.shown).toBe(10)

    const write = startWrite(() => held.setter(previous => previous + 1))

    expect(held.shown).toBe(11)

    await act(async () => {
      releaseReads()
      await write
    })

    expect(held.shown).toBe(11)
    expect(readEntry()).toEqual({ a: 11 })
  })

  test('shows the value held before a failed set when <Activity> hid the hook during two waiting sets', async () => {
    const { set, rejectNextSet, holdReads, releaseReads, readEntry, definition } = setupAsync(
      { a: 10 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { held, hide, show } = renderInActivity(definition)
    const writeAsUsual = set.getMockImplementation()

    if (!writeAsUsual) throw new Error('the fake has no set implementation')

    // The load is held, so both updaters wait. The first write lands 11. The second write fails, and so does its read.
    await flushPendingWork()
    hide()
    set.mockImplementationOnce(writeAsUsual)
    rejectNextSet(new Error('set failed'), new Error('read failed'))

    const first = startWrite(() => held.setter(previous => previous + 1))
    const second = startWrite(() => held.setter(previous => previous + 1))

    await act(async () => {
      await first
      await expect(second).rejects.toBeInstanceOf(AggregateError)
    })

    // Showing the hook starts a load. That load stays held, so only the rollback can show the first set's value.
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

  test('shows what storage holds when the hook is shown again after <Activity> hid it during a failed set', async () => {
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

    // Showing the hook starts a load. That load stays held, so only the rollback can correct the failed value.
    holdReads()
    show()

    expect(held.shown).toBe(6)

    await releaseAndSettle()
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
