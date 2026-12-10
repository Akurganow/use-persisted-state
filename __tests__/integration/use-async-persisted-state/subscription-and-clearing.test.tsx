import { clearPersistedState, useAsyncPersistedState } from '../../../src'
import React from 'react'
import { renderHook, act, render, screen } from '@testing-library/react'
import type { AsyncPersistedStateDefinition } from '../../../src/@types/hook'
import { STRICT_MODES, flushPendingWork } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { setupAsync, visit } from './fixtures'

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
    const { entryKey, writeExternally, definition } = setupAsync({ a: 5 }, { ownChanges: 'unreported' })
    const first = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const setter = first.result.current[1]

    first.unmount()
    await act(async () => {
      await setter(7)
    })
    writeExternally({ [entryKey]: JSON.stringify({ a: 8 }) })

    const second = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    await act(async () => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 7 }) })
    })
    await flushPendingWork()

    expect(second.result.current[0]).toBe(7)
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

    await act(async () => {
      await a.result.current[1](previous => previous + 1)
    })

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

    await act(async () => {
      await result.current[1](previous => previous + 1)
    })

    expect(result.current[0]).toBe(1)
    expect(readEntry()).toEqual({ a: 1 })
  })

  test("skips a rollback whose read a sibling's later write overtook", async () => {
    const failure = new Error('set failed')
    const { entryKey, stored, rejectNextSet, releaseReads, readEntry, definition } = setupAsync(
      { a: 5 },
      { ownChanges: 'unreported' },
    )
    const a = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const b = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    // Another writer stores 6 without a report. Hook `a`'s set fails, and the read that rolls it back reads 6 and is
    // held.
    stored[entryKey] = JSON.stringify({ a: 6 })
    rejectNextSet(failure, 'hold')

    const failedWrite = startWrite(() => a.result.current[1](7))

    await flushPendingWork()
    await act(async () => {
      await b.result.current[1](20)
    })
    await act(async () => {
      releaseReads()
      await expect(failedWrite).rejects.toBe(failure)
    })

    expect(a.result.current[0]).toBe(20)

    await act(async () => {
      await a.result.current[1](previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 21 })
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
    // Another writer stores 9 after the removal took effect. The hook's check of the delivered removal reads 9, so it
    // keeps 9.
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

describe('an outside report of the entry an own write leaves, while that write is under way', () => {
  // `null` and `NaN` serialize to the same entry, so the outside report matches both the first write's echo slot and
  // the pending second write.
  test("still delivers the write when the report was dropped as an earlier write's echo", async () => {
    const { entryKey, holdWrites, releaseWrites, writeExternally, definition } = setupAsync(
      { a: 5 },
      { ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState<number | null>(definition, 'a', 0))

    await flushPendingWork()
    await act(async () => {
      await result.current[1](null)
    })
    await flushPendingWork()

    holdWrites()

    const secondWrite = startWrite(() => result.current[1](Number.NaN))

    await flushPendingWork()
    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: null }) })
    })
    await act(async () => {
      releaseWrites()
      await secondWrite
    })
    await flushPendingWork()

    // The writer holds the value decoded from storage, not the `NaN` it was given.
    expect(result.current[0]).toBeNull()
  })
})

// The hook reads the entry once to check each change it receives, so its reads count the deliveries.
describe('a write or removal through the definition, on an adapter that reports its own writes', () => {
  test('reaches the hook once when the adapter reports it inside the call', async () => {
    const { get, definition } = setupAsync({ a: 5 })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const readsBefore = get.mock.calls.length

    await act(async () => {
      await result.current[1](6)
    })
    await flushPendingWork()

    // The write reads the entry once, and the hook reads it once to check the delivered write.
    expect(get.mock.calls.length - readsBefore).toBe(2)

    await act(async () => {
      await clearPersistedState(definition)
    })
    await flushPendingWork()

    // The hook last received a value, so the clear removes the entry without reading it. The hook checks the removal
    // once.
    expect(get.mock.calls.length - readsBefore).toBe(3)
    expect(result.current[0]).toBe(0)
  })

  // The fake settles in microtasks. With this fake, a report at depth 2 lands between the write settling and its
  // delivery. Depths 1 and 3 border it, so a shift by one microtask still leaves a depth in that window.
  test.each([1, 2, 3])(
    'reaches the hook once when the adapter reports the change %i microtasks after the call',
    async depth => {
      const { get, definition } = setupAsync({ a: 5 }, { ownChanges: depth, timing: 'microtask' })
      const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

      await flushPendingWork()

      let readsBefore = get.mock.calls.length

      await act(async () => {
        await clearPersistedState(definition)
      })
      await flushPendingWork()

      // The hook has received nothing yet, so the clear reads the entry. The hook checks the removal once.
      expect(get.mock.calls.length - readsBefore).toBe(2)

      readsBefore = get.mock.calls.length

      await act(async () => {
        await result.current[1](6)
      })
      await flushPendingWork()

      // The write reads the entry once, and the hook reads it once to check the delivered write.
      expect(get.mock.calls.length - readsBefore).toBe(2)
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

  test("lets the adapter's later report through to a hook whose check of the delivered write failed", async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const { get, deliverChanges, definition } = setupAsync({ a: 1 }, { ownChanges: 'queued' })
    const writer = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const sibling = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    expect(sibling.result.current[0]).toBe(1)

    // From here, the first read is the write's own, and it passes. The next two are the checks of the delivered write,
    // and they fail.
    const read = get.getMockImplementation()
    let readCount = 0

    get.mockImplementation(async keys => {
      readCount += 1

      if (readCount === 2 || readCount === 3) throw new Error('read failed')
      if (!read) throw new Error('no get implementation')

      return read(keys)
    })

    await act(async () => {
      await writer.result.current[1](2)
    })
    await flushPendingWork()

    expect(consoleError).toHaveBeenCalledTimes(2)
    expect(sibling.result.current[0]).toBe(1)

    await act(async () => {
      deliverChanges()
    })
    await flushPendingWork()

    expect(sibling.result.current[0]).toBe(2)
  })

  test('reaches the hook once when the adapter reports it after the call settles', async () => {
    const { get, deliverChanges, definition } = setupAsync({ a: 5 }, { ownChanges: 'queued' })
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const readsBefore = get.mock.calls.length

    // The backend's report arrives before the hook has finished checking the delivered write. A hook that received
    // both would read the entry twice.
    await act(async () => {
      await result.current[1](6)
      deliverChanges()
    })
    await flushPendingWork()

    // The write reads the entry once, and the hook reads it once to check the delivered write.
    expect(get.mock.calls.length - readsBefore).toBe(2)

    await act(async () => {
      await clearPersistedState(definition)
      deliverChanges()
    })
    await flushPendingWork()

    // The hook last received a value, so the clear removes the entry without reading it. The hook checks the removal
    // once.
    expect(get.mock.calls.length - readsBefore).toBe(3)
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
    await flushPendingWork()

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 2 }) })
    })
    await flushPendingWork()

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
