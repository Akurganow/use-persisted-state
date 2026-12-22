import { clearPersistedState, useAsyncPersistedState } from '../../../src'
import React, { useLayoutEffect } from 'react'
import { renderHook, act, waitFor } from '@testing-library/react'
import { STRICT_MODES, flushPendingWork } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { setupAsync } from './fixtures'

describe('storage round-trips', () => {
  test('applies the storage event emitted by its own write', async () => {
    const { definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState<{ count: number }>(definition, 'own', { count: 0 }))
    const applied = { count: 1 }

    await act(async () => {
      await result.current[1](applied)
    })

    // The hook re-reads after the write, and the decoded copy replaces the applied object.
    await flushPendingWork()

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
      // Settles the check of the last write's report, which would otherwise still be reading during the assertions.
      await flushPendingWork()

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

    await flushPendingWork()

    expect(result.current[0]).toBeNull()

    await act(async () => {
      await result.current[1](Number.NaN)
    })
    await flushPendingWork()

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

  test('keeps undefined in the hook that set it before its load read the entry, and starts an updater from it', async () => {
    // Fails if the load applies the entry the write left, which lacks the key: the hook shows 'initial' again. Fails
    // also if the load leaves the value unverified: the updater then starts from a change nobody reported.
    const { entryKey, stored, definition } = setupAsync()
    const { result } = renderHook(() => {
      const state = useAsyncPersistedState<string | undefined>(definition, 'target', 'initial')
      const [, setTarget] = state

      useLayoutEffect(() => {
        void setTarget(undefined)
      }, [setTarget])

      return state
    })

    // The write reads and lands, then the load reads.
    for (let trip = 0; trip < 3; trip += 1) await flushPendingWork()

    expect(result.current[0]).toBeUndefined()

    stored[entryKey] = JSON.stringify({ target: 'unreported' })
    await act(async () => {
      await result.current[1](previous => `from ${previous}`)
    })

    expect(result.current[0]).toBe('from undefined')
  })
})

describe('changes a backend reports after the write that caused them', () => {
  /** A loaded hook on `c`, on an adapter that queues the reports of its own writes. */
  async function renderOnQueuedReports<T>(initialValue: T) {
    const fixture = setupAsync(undefined, { ownChanges: 'queued' })
    const { result } = renderHook(() => useAsyncPersistedState<T>(fixture.definition, 'c', initialValue))

    await flushPendingWork()

    return { ...fixture, result }
  }

  test.each(STRICT_MODES)(
    'does not roll back to an echo a newer write has superseded (%s)',
    async (_, reactStrictMode) => {
      const { deliverAndSettle, readEntry, definition } = setupAsync(undefined, { ownChanges: 'queued' })
      const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0), { reactStrictMode })

      await flushPendingWork()

      await act(async () => {
        await Promise.all([result.current[1](c => c + 1), result.current[1](c => c + 1)])
      })

      // Both writes have settled; their reports arrive now, one at a time and in order.
      await deliverAndSettle(1)

      expect(result.current[0]).toBe(2)

      await act(async () => {
        await result.current[1](c => c + 1)
      })

      await deliverAndSettle()

      expect(result.current[0]).toBe(3)
      expect(readEntry()).toEqual({ c: 3 })
    },
  )

  test('keeps its own write over a reported value whose check was still running when the write was made', async () => {
    // Fails if the check still applies the 5 it read earlier once the write has landed: the hook shows 5 while storage
    // holds 2.
    const {
      entryKey,
      heldRead,
      holdReads,
      releaseAllBut,
      releaseReads,
      deliverAndSettle,
      writeExternally,
      readEntry,
      result,
    } = await renderOnQueuedReports(0)

    holdReads()
    writeExternally({ [entryKey]: JSON.stringify({ c: 5 }) })
    await deliverAndSettle()

    // The check has read the 5, and its read has not settled.
    const check = heldRead(0)
    const write = startWrite(() => result.current[1](2))

    // Settles every read but the check's, so a write that does not wait for the check lands before that read settles.
    await flushPendingWork()
    releaseAllBut(check)
    await flushPendingWork()
    await flushPendingWork()

    await act(async () => {
      releaseReads()
      await write
    })
    await flushPendingWork()

    expect(result.current[0]).toBe(2)

    await deliverAndSettle()

    expect(result.current[0]).toBe(2)
    expect(readEntry()).toEqual({ c: 2 })
  })

  test('does not reset to a removal that its own later write has replaced', async () => {
    const { deliverAndSettle, readEntry, result, definition } = await renderOnQueuedReports('initial')

    await act(async () => {
      await result.current[1]('before clear')
      await clearPersistedState(definition)
      await result.current[1]('after clear')
    })

    await deliverAndSettle(2)

    expect(result.current[0]).toBe('after clear')

    await deliverAndSettle()

    expect(result.current[0]).toBe('after clear')
    expect(readEntry()).toEqual({ c: 'after clear' })
  })

  test('does not take a value from a report whose entry has since been removed', async () => {
    const { entryKey, deliverChanges, deliverAndSettle, writeExternally, remove, result } =
      await renderOnQueuedReports('initial')

    writeExternally({ [entryKey]: JSON.stringify({ c: 'from a tab' }) })

    await act(async () => {
      await remove(entryKey)
      deliverChanges(1)
    })
    await flushPendingWork()

    expect(result.current[0]).toBe('initial')

    await deliverAndSettle()

    expect(result.current[0]).toBe('initial')
  })

  test('resets on a removal that storage still reflects', async () => {
    const { deliverAndSettle, result, definition } = await renderOnQueuedReports('initial')

    await act(async () => {
      await result.current[1]('set')
      await clearPersistedState(definition)
    })
    await deliverAndSettle()

    expect(result.current[0]).toBe('initial')
  })

  test("keeps showing a plain value set while a report is checked, not the report's value", async () => {
    // Fails if the check shows the report's value without replaying the pending set on it: it shows 20.
    const { entryKey, heldRead, holdReads, releaseReads, writeExternally, readEntry, definition } = setupAsync(
      { c: 10 },
      { ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0))

    await flushPendingWork()
    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ c: 20 }) })
    })

    const write = startWrite(() => result.current[1](7))

    // Lets the check's read start. `holdReads` holds it, and the write of 7 waits behind the check.
    await flushPendingWork()

    // `holdReads` also holds the write's own read once the check is done, so the write of 7 cannot land before the
    // assertion below.
    heldRead(0).release()
    await flushPendingWork()

    expect(result.current[0]).toBe(7)

    await act(async () => {
      releaseReads()
      await write
    })

    expect(readEntry()).toEqual({ c: 7 })
  })

  test('keeps a checked report over the older snapshot of a mount load still in flight', async () => {
    // The mount load's read is held; the check of the report below reads, and settles, first.
    const { entryKey, get, releaseAndSettle, writeExternally, definition } = setupAsync(undefined, {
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

    await flushPendingWork()

    expect(result.current[0]).toBe('from a tab')

    // The load read storage before the tab wrote, so applying it now would step back.
    await releaseAndSettle()

    expect(result.current[0]).toBe('from a tab')
  })

  test('checks a report only once its own pending write has landed', async () => {
    const { set, deliverAndSettle, holdWrites, releaseWrites, readEntry, result } = await renderOnQueuedReports(0)

    await act(async () => {
      await result.current[1](1)
    })

    holdWrites()

    let pendingWrite: void | Promise<void>

    await act(async () => {
      pendingWrite = result.current[1](2)
    })

    // The second write is in `set` and has not landed, so storage still holds 1.
    await flushPendingWork()

    expect(set).toHaveBeenCalledTimes(2)
    expect(readEntry()).toEqual({ c: 1 })

    // Storage holds what the report of the first write describes, and no write follows it; only
    // reading behind the pending write shows that the report is already superseded.
    await deliverAndSettle()

    expect(result.current[0]).toBe(2)

    await act(async () => {
      releaseWrites()
      await pendingWrite
    })
    await flushPendingWork()

    // Repeats the closing steps of
    // 'keeps its own write over a reported value whose check was still running when the write was made' above.
    // jscpd:ignore-start
    expect(result.current[0]).toBe(2)

    await deliverAndSettle()

    expect(result.current[0]).toBe(2)
    expect(readEntry()).toEqual({ c: 2 })
    // jscpd:ignore-end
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
    await flushPendingWork()

    expect(result.current[0]).toBe(8)
  })

  test('decodes its item once when two reports that bring the same item are checked together', async () => {
    const { entryKey, get, holdReads, releaseAndSettle, writeExternally, definition } = setupAsync(undefined, {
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

    // The hook holds its initial value, so the listener lets both reports through to the check.
    const readsBefore = get.mock.calls.length

    holdReads()

    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ c: { n: 1 }, other: 'first' }) })
      writeExternally({ [entryKey]: JSON.stringify({ c: { n: 1 }, other: 'second' }) })
    })

    // Both reports are being checked before either has applied.
    expect(get).toHaveBeenCalledTimes(readsBefore + 2)

    await releaseAndSettle(1)

    const decoded = result.current[0]
    const runsAfterFirst = effectRuns.mock.calls.length

    expect(decoded).toEqual({ n: 1 })

    await releaseAndSettle(1)

    expect(result.current[0]).toBe(decoded)
    expect(effectRuns).toHaveBeenCalledTimes(runsAfterFirst)
  })

  test('does not apply a report when the entry it reads back cannot be parsed', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { entryKey, deliverAndSettle, writeExternally, result } = await renderOnQueuedReports(0)

    writeExternally({ [entryKey]: JSON.stringify({ c: 5 }) })
    writeExternally({ [entryKey]: '{"c":' })

    await deliverAndSettle(1)

    expect(result.current[0]).toBe(0)

    await deliverAndSettle()

    // The unparsable entry is reported when its own change arrives, and leaves the hook alone.
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(SyntaxError))
    expect(result.current[0]).toBe(0)
  })

  test('shows its latest write as the backend stored it once the write lands', async () => {
    const { deliverAndSettle, result } = await renderOnQueuedReports<number | null>(0)

    await act(async () => {
      await result.current[1](1)
      await result.current[1](Number.NaN)
    })

    // JSON stores `NaN` as `null`, and a landed write confirms the stored item.
    expect(result.current[0]).toBeNull()

    await deliverAndSettle()

    expect(result.current[0]).toBeNull()
  })

  test('takes another tab write that lands after its own', async () => {
    const { entryKey, deliverAndSettle, writeExternally, readEntry, result } = await renderOnQueuedReports(0)

    await act(async () => {
      await result.current[1](1)
      await result.current[1](2)
    })

    writeExternally({ [entryKey]: JSON.stringify({ c: 100 }) })

    await deliverAndSettle(1)

    // Storage has moved past the first write, so its report must not take the hook back to it.
    expect(result.current[0]).toBe(2)

    await deliverAndSettle()

    expect(result.current[0]).toBe(100)
    expect(readEntry()).toEqual({ c: 100 })
  })

  test('keeps its own write over another tab write that its write replaced', async () => {
    const { entryKey, deliverAndSettle, writeExternally, readEntry, result } = await renderOnQueuedReports(0)

    await act(async () => {
      await result.current[1](1)
    })

    writeExternally({ [entryKey]: JSON.stringify({ c: 100, other: 'tab' }) })

    await act(async () => {
      await result.current[1](2)
    })

    await deliverAndSettle(2)

    expect(result.current[0]).toBe(2)

    await deliverAndSettle()

    expect(result.current[0]).toBe(2)
    expect(readEntry()).toEqual({ c: 2, other: 'tab' })
  })

  test.each([
    { value: 'an earlier value of its own', ownValues: [1, 2], tabValues: [1] },
    { value: 'its last own value, which another tab has replaced', ownValues: [1], tabValues: [2, 1] },
  ])(
    'on an adapter that does not report its writes, takes another tab write equal to $value',
    async ({ ownValues, tabValues }) => {
      const { entryKey, writeExternally, definition } = setupAsync(undefined, { ownChanges: 'unreported' })
      const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'c', 0))

      await flushPendingWork()

      await act(async () => {
        for (const value of ownValues) await result.current[1](value)
      })

      for (const value of tabValues) {
        act(() => {
          writeExternally({ [entryKey]: JSON.stringify({ c: value }) })
        })
        await flushPendingWork()

        expect(result.current[0]).toBe(value)
      }
    },
  )
})
