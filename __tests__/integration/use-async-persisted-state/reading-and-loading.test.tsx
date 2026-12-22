import { definePersistedState, useAsyncPersistedState } from '../../../src'
import React from 'react'
import { renderHook, act, render, screen, waitFor } from '@testing-library/react'
import type { AsyncStorage } from '../../../src/@types/storage'
import type { AsyncPersistedStateDefinition } from '../../../src/@types/hook'
import { flushPendingWork, renderUnderActivity } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { createFakeAsyncStorage, setupAsync } from './fixtures'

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
  test.each<[string, number | boolean | null, number | boolean]>([
    // Repeats the table rows of '%s is shown in every render, from the first' in use-persisted-state/reading.test.tsx.
    // jscpd:ignore-start
    ['0', 0, 7],
    ['false', false, true],
    ['null', null, 7],
    // jscpd:ignore-end
  ])('%s is shown once the load completes', async (_label, stored, initial) => {
    const { definition } = setupAsync({ flag: stored })
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'flag', initial)[0])

    await flushPendingWork()

    expect(result.current).toBe(stored)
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

describe('pending loads', () => {
  test('does not overwrite a value set before the initial load resolved', async () => {
    // Unreported, so no report check can restore the set value after a load replaced it; only the load's
    // own guard stands.
    const { releaseAndSettle, definition } = setupAsync(
      { foo: 'persisted' },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'foo', 'initial'))

    await act(async () => {
      result.current[1]('set by the user')
    })
    // The set's write lands before the load settles, so a load that applied anyway would replace the set value.
    await flushPendingWork()

    await releaseAndSettle()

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

  test('keeps showing a plain value set while the load is in flight, so it wins over the value the load lands', async () => {
    // Fails if the load shows its value without replaying the pending set on it: it shows 5.
    const { holdWrites, releaseWrites, releaseAndSettle, readEntry, definition } = setupAsync(
      { count: 5 },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'count', 0))

    await flushPendingWork()
    // Holds the next write, so the set below is still pending when the load lands.
    holdWrites()

    const write = startWrite(() => result.current[1](9))

    // The load confirms 5 while the write of 9 is held, so 9 replays on the loaded value.
    await releaseAndSettle()

    expect(result.current[0]).toBe(9)

    await act(async () => {
      releaseWrites()
      await write
    })

    expect(readEntry()).toEqual({ count: 9 })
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
    ['an adapter that reports its own writes', 'immediate', false, 2],
    ['an adapter that reports its own writes, under StrictMode', 'immediate', true, 4],
    ['an adapter that does not report its own writes', 'unreported', false, undefined],
    ['an adapter that does not report its own writes, under StrictMode', 'unreported', true, undefined],
  ] as const)('survives the load (%s)', async (_, ownChanges, reactStrictMode, readsInAll) => {
    const { get, readEntry, holdReads, heldReadCount, releaseAndSettle, definition } = setupAsync(undefined, {
      ownChanges,
    })

    holdReads()
    render(<MountSetterParent definition={definition} />, { reactStrictMode })
    await flushPendingWork()

    // Only the write's own read is out; the load's read waits behind the write. A load that read at once would
    // be held too, so the count would be 2.
    expect(heldReadCount()).toBe(1)

    // Each load reads only after the write ahead of it lands, and StrictMode adds reads. Settle until three rounds in a
    // row start no read, so no load is left in flight.
    await releaseAndSettle()

    for (let quietRounds = 0; quietRounds < 3; ) {
      const readsBefore = get.mock.calls.length

      await flushPendingWork()
      quietRounds = get.mock.calls.length === readsBefore ? quietRounds + 1 : 0
    }

    // The adapter reports the write before it lands. The hook takes that report as its definition's own write, so it
    // reads nothing to check it.
    if (readsInAll !== undefined) expect(get).toHaveBeenCalledTimes(readsInAll)

    expect(readEntry()).toEqual({ k: 42 })
    expect(screen.getByRole('status').textContent).toBe('42')
  })
})

const ShownEntry = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [value] = useAsyncPersistedState(definition, 'k', 'initial')

  return <div role="status">{value}</div>
}

/** Renders `ShownEntry` inside `<Activity>`, so a case can hide it, change storage unseen, and show it again. */
function renderInActivity(definition: AsyncPersistedStateDefinition): {
  hide: () => Promise<void>
  show: () => Promise<void>
} {
  const rerenderIn = renderUnderActivity(() => <ShownEntry definition={definition} />, 'visible')

  return {
    hide: async () => {
      rerenderIn('hidden')
      await flushPendingWork()
    },
    show: async () => {
      rerenderIn('visible')
      await flushPendingWork()
    },
  }
}

const shownText = (): string | null => screen.getByRole('status', { hidden: true }).textContent

describe('a hook hidden by Activity', () => {
  test('reads the entry again when it is shown, having missed changes while hidden', async () => {
    const { entryKey, listenerCount, writeExternally, definition } = setupAsync({ k: 'before' })
    const { hide, show } = renderInActivity(definition)

    await flushPendingWork()

    expect(shownText()).toBe('before')

    await hide()

    // Hidden, the hook keeps its state but has no subscription, so this change reaches nobody.
    expect(listenerCount()).toBe(0)

    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })
    await show()

    expect(shownText()).toBe('while hidden')
  })
})

describe('a hook shown again while its earlier load is still in flight', () => {
  test('ignores the earlier load in favour of the one started when it was shown', async () => {
    const { entryKey, get, releaseAndSettle, writeExternally, definition } = setupAsync(
      { k: 'before' },
      { deferredReads: 2 },
    )
    const { hide, show } = renderInActivity(definition)

    await flushPendingWork()
    await hide()
    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })
    await show()

    // Both loads are held: the first read what storage held before it was hidden, and it settles first.
    expect(get).toHaveBeenCalledTimes(2)

    await releaseAndSettle()

    expect(shownText()).toBe('while hidden')
  })
})

/**
 * Delivers another writer's report of `entry` inside `act`, then flushes pending work. The flush waits one timer
 * tick, so the report's check has settled when the call returns, unless reads are held.
 */
async function reportExternalWrite(
  { entryKey, writeExternally }: Pick<ReturnType<typeof setupAsync>, 'entryKey' | 'writeExternally'>,
  entry: string,
): Promise<void> {
  act(() => {
    writeExternally({ [entryKey]: entry })
  })
  await flushPendingWork()
}

describe('a load whose read predates a report', () => {
  /**
   * Shows `ShownEntry` over `item`, hides it, writes `hiddenEntry`, then shows it again with every read held, so the
   * load that showing starts stays in flight.
   */
  async function showAfterHiddenWrite(item: object, hiddenEntry: string) {
    const fixture = setupAsync(item)
    const { hide, show } = renderInActivity(fixture.definition)

    await flushPendingWork()
    await hide()
    // A hidden hook has no subscription, so the load that showing it starts is all that brings this change in.
    fixture.writeExternally({ [fixture.entryKey]: hiddenEntry })
    fixture.holdReads()
    await show()

    return { ...fixture, hide }
  }

  test.each([
    { change: 'loses the item', laterEntry: JSON.stringify({ other: 1 }) },
    { change: 'holds an entry that does not parse', laterEntry: 'not json' },
  ])('shows the initial value when storage $change while the first load is in flight', async ({ laterEntry }) => {
    // An entry that does not parse is logged; these cases are about what the hook shows.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fixture = setupAsync({ k: 'stored' }, { deferredReads: 1 })
    const { heldReadCount, releaseAndSettle, definition } = fixture

    render(<ShownEntry definition={definition} />)
    await flushPendingWork()

    expect(heldReadCount()).toBe(1)

    await reportExternalWrite(fixture, laterEntry)
    // The held read settles with the entry as it stood when the read began. The report sends the load to read again.
    await releaseAndSettle()
    await flushPendingWork()

    expect(shownText()).toBe('initial')
  })

  test('shows what it read, not the older entry that a check passes on during the read', async () => {
    // Fails if the load takes every value confirmed during its read for a newer one: the hook shows 'older', and its
    // next updater replaces 'newer'. The change to 'newer' is not reported yet.
    const { entryKey, stored, holdReads, heldRead, releaseAndSettle, writeExternally, definition } = setupAsync({
      k: 'before',
    })

    renderHook(() => useAsyncPersistedState(definition, 'k', 'initial'))
    await flushPendingWork()
    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 'older' }) })
    })
    await flushPendingWork()
    stored[entryKey] = JSON.stringify({ k: 'newer' })
    render(<ShownEntry definition={definition} />)
    await flushPendingWork()

    // The check began to read before the load, and its read settles first.
    heldRead(0).release()
    await flushPendingWork()
    await releaseAndSettle()
    await flushPendingWork()

    expect(shownText()).toBe('newer')
  })

  test('keeps the shown item once storage returns to it', async () => {
    const fixture = await showAfterHiddenWrite({ k: 'before' }, JSON.stringify({ k: 'while hidden' }))
    const { heldReadCount, releaseAndSettle } = fixture

    // The load started when the hook was shown holds 'while hidden'. The hook still shows 'before', so the report of the
    // return to it changes nothing.
    expect(heldReadCount()).toBe(1)

    await reportExternalWrite(fixture, JSON.stringify({ k: 'before' }))
    await releaseAndSettle()
    await flushPendingWork()

    expect(shownText()).toBe('before')
  })

  // Dropping the load on the later report would leave the value from before the hook was hidden, in every row.
  test.each([
    {
      hiddenChange: 'lost the item',
      hiddenEntry: JSON.stringify({ other: 1 }),
      laterChange: 'changed another key',
      laterEntry: JSON.stringify({ other: 2 }),
    },
    {
      hiddenChange: 'changed the item',
      hiddenEntry: JSON.stringify({ k: 'while hidden' }),
      laterChange: 'lost the item',
      laterEntry: JSON.stringify({ other: 1 }),
    },
    {
      hiddenChange: 'changed the item',
      hiddenEntry: JSON.stringify({ k: 'while hidden' }),
      laterChange: 'held an entry that does not parse',
      laterEntry: 'not json',
    },
  ])(
    'shows the initial value when storage $hiddenChange while the hook was hidden, then $laterChange',
    async ({ hiddenEntry, laterEntry }) => {
      // An entry that does not parse is logged; these cases are about what the hook shows.
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const fixture = await showAfterHiddenWrite({ k: 'before' }, hiddenEntry)
      const { heldReadCount, releaseAndSettle } = fixture

      expect(heldReadCount()).toBe(1)

      await reportExternalWrite(fixture, laterEntry)
      await releaseAndSettle()
      await flushPendingWork()

      expect(shownText()).toBe('initial')
    },
  )

  test('drops a second read that a report overtook', async () => {
    const fixture = await showAfterHiddenWrite({ k: 'before' }, JSON.stringify({ k: 'while hidden' }))
    const { releaseAndSettle } = fixture

    await reportExternalWrite(fixture, JSON.stringify({ other: 1 }))
    // The load's first read settles with 'while hidden', and its second, held, reads the entry without the item.
    await releaseAndSettle(1)

    await reportExternalWrite(fixture, JSON.stringify({ k: 'before' }))
    // The check of the first report and the load's second read settle. The check of the second report stays held.
    await releaseAndSettle(2)

    // Fails if the load applies its second read: the hook shows 'initial'.
    expect(shownText()).toBe('before')
  })

  test('keeps a value set while it reads again', async () => {
    const fixture = setupAsync({ k: 'stored' }, { deferredReads: 1, ownChanges: 'unreported' })
    const { holdReads, releaseReads, releaseAndSettle, readEntry, definition } = fixture
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'k', 'initial'))

    await flushPendingWork()
    await reportExternalWrite(fixture, JSON.stringify({ other: 1 }))
    holdReads()
    await releaseAndSettle(1)

    // Not awaited: its write reads the entry first, and that read is held too.
    const write = startWrite(() => result.current[1]('set by the user'))

    // The load's second read settles, and the write's read stays held. Fails if the hook then shows what the load read,
    // without the pending set: it shows 'initial'.
    await releaseAndSettle(1)

    expect(result.current[0]).toBe('set by the user')

    await act(async () => {
      releaseReads()
      await write
    })
    await flushPendingWork()

    expect(result.current[0]).toBe('set by the user')
    expect(readEntry()).toEqual({ other: 1, k: 'set by the user' })
  })

  test('still applies a load that starts after a report that changed nothing', async () => {
    const fixture = setupAsync({ k: 'before' })
    const { entryKey, writeExternally, definition } = fixture
    const { hide, show } = renderInActivity(definition)

    await flushPendingWork()

    // Leaves the item as it was, before any load of the next showing begins.
    await reportExternalWrite(fixture, JSON.stringify({ k: 'before' }))
    await hide()
    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })
    await show()

    expect(shownText()).toBe('while hidden')
  })

  test('applies nothing once the hook is hidden while the load reads again', async () => {
    const fixture = await showAfterHiddenWrite({ k: 'before' }, JSON.stringify({ k: 'while hidden' }))
    const { heldReadCount, releaseAndSettle, hide } = fixture

    await reportExternalWrite(fixture, JSON.stringify({ other: 1 }))
    // The load's first read settles with 'while hidden', and the report sends the load to read again.
    await releaseAndSettle(1)

    // The report's check, and the load's second read.
    expect(heldReadCount()).toBe(2)

    await hide()
    await releaseAndSettle()
    await flushPendingWork()

    expect(shownText()).toBe('before')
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
