import { clearPersistedState, useAsyncPersistedState } from '../../../src'
import React, { useLayoutEffect, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { renderHook, act, render, screen } from '@testing-library/react'
import type { AsyncPersistedStateDefinition, UseAsyncPersistedState } from '../../../src/@types/hook'
import { type ActivityMode, flushPendingWork, renderUnderActivity } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { holdNextSettlement, landIncrement, setupAsync, visit } from './fixtures'

describe('an update that waits for storage, for a visit that has ended or never ran', () => {
  test('does not reach a later visit of the same key', async () => {
    // Fails if the update applies once its visit has ended: 11 shown while storage holds the 7 set after it.
    const { heldRead, heldReadCount, holdReads, releaseReads, readEntry, definition } = setupAsync(
      { a: 10 },
      { ownChanges: 'unreported' },
    )

    holdReads()

    const hook = renderHook(({ itemKey }) => useAsyncPersistedState<number>(definition, itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })

    await flushPendingWork()

    const writes = [startWrite(() => hook.result.current[1](previous => previous + 1))]

    await visit(hook, 'b')

    await visit(hook, 'a')

    writes.push(startWrite(() => hook.result.current[1](7)))

    await flushPendingWork()

    await act(async () => {
      // Settle the newest held read first. A write that skips the queue holds a read of its own, so its write
      // lands first and the earlier write then overwrites it. A queued write has no read yet, so the newest held
      // read belongs to the earlier write.
      heldRead(heldReadCount() - 1).release()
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
  itemKey = 'a',
  held,
}: {
  definition: AsyncPersistedStateDefinition
  itemKey?: string
  held: { setter: UseAsyncPersistedState<number>[1] }
}) => {
  const [count, setCount] = useAsyncPersistedState<number>(definition, itemKey, 0)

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

describe('an update that waits for storage while StrictMode runs the effects again', () => {
  test('is shown and stored after an effect gave it only in the first run', async () => {
    const { readEntry, definition } = setupAsync({ visits: 5 }, { ownChanges: 'unreported' })

    render(<VisitCounter definition={definition} />, { reactStrictMode: true })

    // The update's read is one round trip and its write a second.
    await flushPendingWork()
    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toBe('6')
    expect(readEntry()).toEqual({ visits: 6 })
  })
})

const FirstLayoutSetter = ({
  setCount,
  order,
  progress,
}: {
  setCount: UseAsyncPersistedState<number>[1]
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

/**
 * Gives two `+1` updaters from its first layout effect. It records when each write settles and when its passive effect
 * runs, so a test can check that both writes took their turn before the passive effects.
 */
const TwoLayoutUpdaters = ({ definition, order }: { definition: AsyncPersistedStateDefinition; order: string[] }) => {
  const [count, setCount] = useAsyncPersistedState<number>(definition, 'a', 0)
  const hasSet = React.useRef(false)

  useLayoutEffect(() => {
    if (hasSet.current) return

    hasSet.current = true
    void setCount(previous => previous + 1).then(() => order.push('first write settled'))
    void setCount(previous => previous + 1).then(() => order.push('second write settled'))
  }, [setCount, order])
  useEffect(() => {
    order.push('passive effect')
  }, [order])

  return <span>{count}</span>
}

describe('an updater whose hook has stopped listening, or listens again', () => {
  /** Renders a hook of key `a` inside `<Activity>`. Returns the holder of its latest setter and a way to hide and show it. */
  const renderHideable = (definition: AsyncPersistedStateDefinition) => {
    const held: { setter: UseAsyncPersistedState<number>[1] } = { setter: async () => undefined }
    const rerenderIn = renderUnderActivity(() => <SetterHolder definition={definition} held={held} />, 'visible')
    const setMode = (mode: ActivityMode): void => {
      act(() => {
        rerenderIn(mode)
      })
    }

    return { held, setMode }
  }

  test('starts from what storage holds when it is given while <Activity> hides the hook', async () => {
    const { entryKey, stored, readEntry, definition } = setupAsync({ a: 10 })
    const { held, setMode } = renderHideable(definition)

    await flushPendingWork()

    setMode('hidden')

    // Storage moved on while the hidden hook did not listen. An updater that started from the value the hook holds
    // would store 11.
    stored[entryKey] = JSON.stringify({ a: 40 })

    await landIncrement(held.setter)

    expect(readEntry()).toEqual({ a: 41 })

    setMode('visible')

    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toBe('41')
  })

  test('starts from what storage holds when <Activity> shows the hook again and its turn comes before the load lands', async () => {
    // Fails if the updater starts from the value the hook held before it was hidden: storage then holds 11.
    const { entryKey, stored, heldRead, heldReadCount, holdReads, releaseReads, readEntry, definition } = setupAsync({
      a: 10,
    })
    const { held, setMode } = renderHideable(definition)

    await flushPendingWork()

    setMode('hidden')

    stored[entryKey] = JSON.stringify({ a: 40 })
    holdReads()

    setMode('visible')

    const write = startWrite(() => held.setter(previous => previous + 1))

    await flushPendingWork()

    // The load, then the update's turn in the write queue.
    expect(heldReadCount()).toBe(2)

    await act(async () => {
      // The write's read settles first, so its turn comes before the load lands.
      heldRead(1).release()
      await write
      releaseReads()
    })

    expect(readEntry()).toEqual({ a: 41 })
    expect(screen.getByTestId('value').textContent).toBe('41')
  })

  test('starts from the confirmed value once <Activity> has shown the hook again and its load has landed', async () => {
    // Fails if a hook that was hidden once never counts as listening again: the updater then starts from the change
    // nobody reported, and storage holds 41.
    const { entryKey, stored, readEntry, definition } = setupAsync({ a: 10 })
    const { held, setMode } = renderHideable(definition)

    await flushPendingWork()

    setMode('hidden')
    setMode('visible')

    await flushPendingWork()

    stored[entryKey] = JSON.stringify({ a: 40 })

    await landIncrement(held.setter)

    expect(readEntry()).toEqual({ a: 11 })
  })

  // The first row fails if the updater starts from the value the hook held, 'ann'. The second fails if the updater
  // takes a stored `null` for an absent item.
  test.each([
    { start: 'its initial value after a clear', item: { name: 'ann' }, isCleared: true, stored: 'from guest' },
    { start: 'a stored null', item: { name: null }, isCleared: false, stored: 'from null' },
  ])('starts from $start when its hook has unmounted', async ({ item, isCleared, stored }) => {
    const { readEntry, definition } = setupAsync(item)
    const { result, unmount } = renderHook(() => useAsyncPersistedState<string | null>(definition, 'name', 'guest'))

    await flushPendingWork()
    unmount()
    if (isCleared) await clearPersistedState(definition)

    await result.current[1](previous => `from ${previous}`)

    expect(readEntry()).toEqual({ name: stored })
  })

  test("starts from another hook's write of the same key when its own hook moves to another key before that write lands", async () => {
    // Fails if the updater starts from the value its hook held when it stopped listening: storage then holds 2, and
    // the 10 is lost.
    const { holdWrites, releaseWrites, readEntry, definition } = setupAsync({ a: 1 })
    const first: { setter: UseAsyncPersistedState<number>[1] } = { setter: async () => undefined }
    const second: { setter: UseAsyncPersistedState<number>[1] } = { setter: async () => undefined }
    const view = (firstKey: string) => (
      <>
        <SetterHolder definition={definition} itemKey={firstKey} held={first} />
        <SetterHolder definition={definition} held={second} />
      </>
    )

    const { rerender } = render(view('a'))

    await flushPendingWork()

    holdWrites()

    const writes = [startWrite(() => second.setter(10)), startWrite(() => first.setter(previous => previous + 1))]

    act(() => {
      rerender(view('b'))
    })

    await flushPendingWork()

    await act(async () => {
      releaseWrites()
      await Promise.all(writes)
    })

    expect(readEntry()).toEqual({ a: 11 })
  })

  test("starts from another writer's change when the hook mounts after it, before an own write settles", async () => {
    // Fails if the landing of the 3 keeps the load, which reads the 9 later, from applying. The hook then shows 3, and
    // its updater stores 4.
    const fixture = setupAsync({ a: 0 }, { ownChanges: 'unreported' })
    const { entryKey, writeExternally, readEntry, definition } = fixture
    const writer = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    const settle = holdNextSettlement(fixture)
    const write = startWrite(() => writer.result.current[1](3))

    await flushPendingWork()
    writeExternally({ [entryKey]: JSON.stringify({ a: 9 }) })

    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await act(async () => {
      settle()
      await write
    })
    await flushPendingWork()

    expect(result.current[0]).toBe(9)

    await landIncrement(result.current[1])

    expect(readEntry()).toEqual({ a: 10 })
  })

  test.each([
    ['given after the load', false],
    ['whose write is already queued', true],
  ])(
    "starts from another writer's change when <Activity> shows the hook after it, before an own write settles: an updater %s",
    async (_, isQueued) => {
      // Fails if the landed 3 keeps the later load from applying, or if the queued write starts from that 3. Storage
      // then holds 4.
      const fixture = setupAsync({ a: 0 }, { ownChanges: 'unreported' })
      const { entryKey, writeExternally, readEntry, definition } = fixture
      const { held, setMode } = renderHideable(definition)

      await flushPendingWork()

      const settle = holdNextSettlement(fixture)
      const writes = [startWrite(() => held.setter(3))]

      if (isQueued) writes.push(startWrite(() => held.setter(previous => previous + 1)))

      await flushPendingWork()
      setMode('hidden')
      writeExternally({ [entryKey]: JSON.stringify({ a: 9 }) })
      setMode('visible')

      await act(async () => {
        settle()
        await Promise.all(writes)
      })
      await flushPendingWork()

      if (!isQueued) await landIncrement(held.setter)

      expect(readEntry()).toEqual({ a: 10 })
      expect(screen.getByTestId('value').textContent).toBe('10')
    },
  )
})

// The scenario needs a backend that answers within microtasks: only then does the queued write settle before the
// visit's passive effects run, so the fake answers in microtasks here and in a macrotask everywhere else.
describe('an update whose queued write runs before its visit has run its effects', () => {
  test('resolves, and is shown when it lands, before the load the visit starts afterwards', async () => {
    // Off `act`, which would flush passive effects before the write queue settles.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const wasActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT
    const fixture = setupAsync({ a: 10 }, { ownChanges: 'unreported', timing: 'microtask' })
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

      // Polls every millisecond: a 50 ms interval would add that much to this test on every run.
      await vi.waitFor(
        () => {
          expect(order).toEqual(['write settled', 'holder passive effect, after 1 write'])
          expect(fixture.heldReadCount()).toBe(1)
        },
        { interval: 1 },
      )
      // The poll stops at the first match, so a late render or a third entry in `order` needs these extra turns.
      // They are plain timer turns: no `act` is used here, and `flushPendingWork` would run inside one.
      await new Promise(resolve => setTimeout(resolve, 0))
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(order).toEqual(['write settled', 'holder passive effect, after 1 write'])
      // The landed write confirmed what it stored, so it shows while the load is still held.
      expect(container.textContent).toBe('11')

      fixture.releaseReads()
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(container.textContent).toBe('11')
      expect(fixture.readEntry()).toEqual({ a: 11 })
    } finally {
      root.unmount()
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment
    }
  })

  test("starts a later updater's write from what storage holds, though an earlier write landed and confirmed a value", async () => {
    // Fails if the write starts from the confirmed 11 before the passive effects have run: it stores 12.
    // This test runs outside `act`, because `act` would flush the passive effects before the write queue settles.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const wasActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT
    const fixture = setupAsync({ a: 10 }, { ownChanges: 'unreported', timing: 'microtask' })
    const landWrite = fixture.set.getMockImplementation()

    if (!landWrite) throw new Error('the fake has no set implementation')

    const order: string[] = []
    const container = document.createElement('div')
    const root = createRoot(container)

    fixture.set.mockImplementationOnce(async items => {
      await landWrite(items)
      // Another writer moves `a` without a report right after the first write stores 11. The hook then confirms 11, and
      // the second write takes its turn after that.
      fixture.stored[fixture.entryKey] = JSON.stringify({ a: 50 })
    })
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false

    try {
      root.render(<TwoLayoutUpdaters definition={fixture.definition} order={order} />)

      // The passive effect comes last, so both writes took their turn before the hook's passive effects ran.
      await vi.waitFor(() => expect(order).toEqual(['first write settled', 'second write settled', 'passive effect']), {
        interval: 1,
      })

      expect(fixture.readEntry()).toEqual({ a: 51 })
    } finally {
      root.unmount()
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment
    }
  })
})

describe('a plain value set before the load', () => {
  test("lets a later updater show on the plain value until that value's write fails", async () => {
    const { holdWrites, rejectNextSet, releaseWrites, releaseAndSettle, definition } = setupAsync(
      { a: 1 },
      { deferredReads: 1 },
    )
    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const failure = new Error('set failed')

    await flushPendingWork()
    holdWrites()
    rejectNextSet(failure)

    // The load is held. The plain 7 gives the hook a value, so the updater shows on it at once.
    const failedWrite = startWrite(() => hook.result.current[1](7)).catch((error: unknown) => error)
    const laterWrite = startWrite(() => hook.result.current[1](previous => previous + 1))

    expect(hook.result.current[0]).toBe(8)

    await act(async () => {
      expect(await failedWrite).toBe(failure)
    })

    // Without the 7 the hook has no value again, so the updater waits for one, and the hook shows its initial value.
    expect(hook.result.current[0]).toBe(0)

    await act(async () => {
      releaseWrites()
      await laterWrite
    })
    await releaseAndSettle()
  })
})

describe("an updater called while an earlier updater's write is under way, before the load", () => {
  test('waits for a value, and is not shown on the initial value', async () => {
    // Fails if the hook counts the first updater's computed value as a value to start from: it shows 1 between the calls.
    const { holdWrites, releaseWrites, releaseAndSettle, readEntry, definition } = setupAsync(
      { a: 5 },
      { deferredReads: 1 },
    )
    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()
    holdWrites()

    // The load is held. The first write's turn reads 5 and computes 6, and its `set` is held.
    const writes = [startWrite(() => hook.result.current[1](previous => previous + 1))]

    await flushPendingWork()
    writes.push(startWrite(() => hook.result.current[1](previous => previous + 1)))
    await flushPendingWork()

    expect(hook.result.current[0]).toBe(0)

    await act(async () => {
      releaseWrites()
      await Promise.all(writes)
    })
    await releaseAndSettle()

    expect(readEntry()).toEqual({ a: 7 })
    expect(hook.result.current[0]).toBe(7)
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

    // Repeats the closing steps of 'does not reach a later visit of the same key' above.
    // jscpd:ignore-start
    await act(async () => {
      releaseReads()
      await Promise.all(writes)
    })
    await flushPendingWork()

    expect(readEntry()).toEqual({ a: 7 })
    expect(hook.result.current[0]).toBe(7)
    // jscpd:ignore-end
  })
})

describe("updaters given before the load, queued around a sibling hook's sets", () => {
  test.each([
    ['an adapter that does not report its own writes', 'unreported'],
    ['an adapter that reports its own writes before they land', 'immediate'],
  ] as const)(
    'each start from what storage holds at their turn, so the sets apply in call order (%s)',
    async (_name, ownChanges) => {
      const { heldRead, holdReads, releaseReads, readEntry, definition } = setupAsync({ a: 10 }, { ownChanges })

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

      // The load applies its read before any of those turns come. It gives the hook a value, so both updaters show on it.
      load.release()
      await flushPendingWork()

      expect(hook.result.current[0]).toBe(12)

      await act(async () => {
        releaseReads()
        await Promise.all(writes)
      })
      await flushPendingWork()

      expect(firstUpdater).toHaveBeenCalledWith(20)
      expect(secondUpdater).toHaveBeenCalledWith(30)
      expect(readEntry()).toEqual({ a: 31 })
      expect(hook.result.current[0]).toBe(31)
    },
  )
})

describe('an updater queued behind one that waits for storage', () => {
  test('starts from what storage holds, not from a value the earlier one failed to write', async () => {
    // The `1` holds the mount's load, so the record has taken nothing and both updaters wait.
    const { releaseAndSettle, set, readEntry, definition } = setupAsync(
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

    await releaseAndSettle()

    expect(hook.result.current[0]).toBe(11)
  })
})

describe('a report checked while an updater waits for storage', () => {
  test.each([
    [
      'applies if the updater throws',
      (): number => {
        throw new Error('updater failed')
      },
      { stored: 50, shown: 20 },
      expect.any(Error),
    ],
    [
      'is the base of the updater, whose write waits for the check',
      (previous: number) => previous + 1,
      { stored: 21, shown: 21 },
      undefined,
    ],
  ])('%s', async (_, updater, expected, outcome) => {
    const {
      entryKey,
      stored,
      heldRead,
      heldReadCount,
      holdReads,
      releaseAllBut,
      readEntry,
      writeExternally,
      definition,
    } = setupAsync({ a: 10 }, { ownChanges: 'unreported' })

    holdReads()

    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 20 }) })
    })

    await flushPendingWork()

    const settled = startWrite(() => hook.result.current[1](updater)).catch((err: unknown) => err)

    await flushPendingWork()

    // Two reads are held: the load and the report check. The check's read is a turn in the write queue, so the
    // updater's write has not read yet.
    expect(heldReadCount()).toBe(2)

    const load = heldRead(0)
    const reportCheck = heldRead(1)

    // The check's read has taken its snapshot of 20. Storage then moves on without a report, so an updater that started
    // from what its write reads would store 51. The check confirms 20 before the updater's turn comes.
    stored[entryKey] = JSON.stringify({ a: 50 })
    reportCheck.release()
    await flushPendingWork()

    await act(async () => {
      releaseAllBut(load)
      await settled
    })

    // The load read storage before the updater took its value, and settles after it, as a slow backend's would.
    load.release()
    await flushPendingWork()

    expect(await settled).toEqual(outcome)
    expect(readEntry()).toEqual({ a: expected.stored })
    expect(hook.result.current[0]).toBe(expected.shown)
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

    const later = startWrite(() => hook.result.current[1](5))

    expect(hook.result.current[0]).toBe(5)

    // The write's own report updates the hook once it has landed, and that update belongs in `act` too.
    await act(async () => {
      await later
    })
  })
})
