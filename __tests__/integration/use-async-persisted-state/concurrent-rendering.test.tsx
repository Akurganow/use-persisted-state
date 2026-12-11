import { useAsyncPersistedState } from '../../../src'
import React, { Suspense, startTransition, useLayoutEffect, useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import type { AsyncPersistedStateDefinition, UseAsyncPersistedState, UsePersistedState } from '../../../src/@types/hook'
import {
  Suspender,
  type SuspenseGate,
  createSuspenseGate,
  flushPendingWork,
  notMountedWarnings,
  renderWithHeldBackKeyChange,
  renderWithHeldBackMount,
} from '../../helpers/render-harness'
import { setupAsync } from './fixtures'

// Key changes made under a transition, during a render, in a layout effect of the committing render, or in a render
// React discards go here. One stays in key-changes.test.tsx with its describe: "changing key › keeps the committed key
// initial value while a new key render is suspended", which changes the key under a transition.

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

    expect(screen.getByTestId('value').textContent).toBe('5')

    const setterBeforeTransition = committedSetter

    await holdBackKeyChange()

    const subscriptionsBeforeWrite = addListener.mock.calls.length

    await act(async () => {
      await setterBeforeTransition(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ alpha: 6, beta: 50 })
    expect(screen.getByTestId('value').textContent).toBe('6')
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
    expect(screen.getByTestId('value').textContent).toBe('5')
  })

  test('starts an updater from what storage holds, though the discarded render set a plain value through it', async () => {
    const { entryKey, stored, readEntry, definition } = setupAsync({ alpha: 5, beta: 50 }, { ownChanges: 'unreported' })
    let escapedSetter: UsePersistedState<number>[1] | undefined
    let hasSetWhileRendering = false
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useAsyncPersistedState<number>(definition, itemKey, 0)

      if (itemKey === 'beta') {
        escapedSetter = setCount

        if (!hasSetWhileRendering) {
          hasSetWhileRendering = true
          void setCount(7)
        }
      }

      return <span data-testid="value">{count}</span>
    })

    await flushPendingWork()
    await holdBackKeyChange()
    // The render's write queues behind the load of `alpha`, so the number of round trips before it lands is not fixed.
    await waitFor(() => expect(readEntry()).toEqual({ alpha: 5, beta: 7 }), { interval: 1 })

    // Another writer moves `beta` without a report, so only a read at the updater's turn can see 80.
    stored[entryKey] = JSON.stringify({ alpha: 5, beta: 80 })

    await act(async () => {
      await escapedSetter?.(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ alpha: 5, beta: 81 })
    expect(screen.getByTestId('value').textContent).toBe('5')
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
    const { asyncStorage, get, holdReads, releaseAndSettle, definition } = setupAsync(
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

    // The write lands, and the definition delivers it, so the screen shows the stored value while the transition
    // stays held back. Once it shows, the delivery's check has read the entry, so the counts below hold only the
    // key change's work.
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('{"n":9}'))

    // The transition has to be held back, or the key change below is not made while it is pending.
    expect(suspendedRenders).toBeGreaterThan(0)

    holdReads()

    const readsBeforeKeyChange = get.mock.calls.length
    const subscriptionsBeforeKeyChange = addListener.mock.calls.length

    act(() => {
      controls.setItemKey('b')
    })

    await flushPendingWork()
    await releaseAndSettle(1)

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
    const { holdReads, releaseAndSettle, readEntry, definition } = setupAsync(
      { a: 1, b: 10 },
      { ownChanges: 'unreported' },
    )
    const call = (setCount: UsePersistedState<number>[1]): void => {
      void setCount(previous => previous + 1)
    }
    const { rerender } = render(<LayoutCallHolder definition={definition} itemKey="a" call={call} />)

    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toBe('a:1')

    holdReads()

    act(() => {
      rerender(<LayoutCallHolder definition={definition} itemKey="b" call={call} />)
    })

    expect(screen.getByTestId('value').textContent).toBe('b:0')
    expect(readEntry()).toEqual({ a: 1, b: 10 })

    // The released read is one round trip and the write it starts is a second.
    await releaseAndSettle()
    await flushPendingWork()

    expect(screen.getByTestId('value').textContent).toBe('b:11')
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

let setterFromDiscardedMount: ((value: number) => Promise<void>) | undefined

// React logs the warning once per component name, so this component serves no other test that asserts it.
const DiscardedMountConsumer = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [count, setCount] = useAsyncPersistedState<number>(definition, 'beta', 0)

  setterFromDiscardedMount ??= setCount

  return <span data-testid="value">{count}</span>
}

let updaterFromDiscardedMount: UseAsyncPersistedState<number>[1] | undefined

// A component of its own, because React logs the not-mounted warning once per component name.
const DiscardedMountUpdaterConsumer = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [count, setCount] = useAsyncPersistedState<number>(definition, 'beta', 0)

  updaterFromDiscardedMount ??= setCount

  return <span data-testid="value">{count}</span>
}

describe('a setter kept from a mount React discarded', () => {
  beforeEach(() => {
    setterFromDiscardedMount = undefined
    updaterFromDiscardedMount = undefined
  })

  test('writes a plain value without a warning that the component has not mounted', async () => {
    const consoleError = vi.spyOn(console, 'error')
    const { readEntry, definition } = setupAsync({ beta: 50 })
    const { holdBackMount, commitMount } = renderWithHeldBackMount(<DiscardedMountConsumer definition={definition} />)

    await holdBackMount()
    await commitMount()

    await act(async () => {
      await setterFromDiscardedMount?.(77)
    })

    expect(readEntry()).toEqual({ beta: 77 })
    expect(notMountedWarnings(consoleError)).toEqual([])
  })

  test("starts an updater from what storage holds and logs no warning, when called after that render's first microtask", async () => {
    // Fails if the setter still acts as during the render once that render has settled, so React warns. Fails too if
    // the updater starts from the discarded mount's value: it stores 1.
    const consoleError = vi.spyOn(console, 'error')
    const { entryKey, stored, readEntry, definition } = setupAsync({ beta: 50 }, { ownChanges: 'unreported' })
    const { holdBackMount, commitMount } = renderWithHeldBackMount(
      <DiscardedMountUpdaterConsumer definition={definition} />,
    )

    await holdBackMount()
    await commitMount()

    // Written past the fake's reports, so only a read of storage finds 80.
    stored[entryKey] = JSON.stringify({ beta: 80 })

    await act(async () => {
      await updaterFromDiscardedMount?.(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ beta: 81 })
    expect(notMountedWarnings(consoleError)).toEqual([])
  })
})

const MountSetter = ({ definition, committed }: { definition: AsyncPersistedStateDefinition; committed: number[] }) => {
  const [count, setCount] = useAsyncPersistedState<number>(definition, 'beta', 0)
  const [hasSet, setHasSet] = useState(false)

  if (!hasSet) {
    setHasSet(true)
    void setCount(60)
  }

  useLayoutEffect(() => {
    committed.push(count)
  })

  return null
}

describe('a setter called while rendering the mount', () => {
  test('commits only the value it sets', async () => {
    const { readEntry, definition } = setupAsync({ beta: 50 })
    const committed: number[] = []

    render(<MountSetter definition={definition} committed={committed} />)
    // The write waits behind the load's read, so the number of round trips before it lands is not fixed.
    await waitFor(() => expect(readEntry()).toEqual({ beta: 60 }), { interval: 1 })
    await flushPendingWork()

    expect(committed).toEqual([60])
  })
})

/** Keeps the render busy long enough that React yields to other tasks before it renders the next sibling. */
const SlowSibling = () => {
  const until = performance.now() + 10

  while (performance.now() < until) {
    // Busy on purpose: a time-sliced render yields only between components.
  }

  return null
}

let hasSetWhileRendering = false
let setRejection: unknown
let committedAtRejection: number[] | undefined

/**
 * Sets 3 once per test while rendering, keeps the rejection in `setRejection`, and records commits in `committed`.
 * `committedAtRejection` holds the commits made by the time the setter rejected.
 */
function useSetWhileRendering(definition: AsyncPersistedStateDefinition, committed?: number[]): number {
  const [count, setCount] = useAsyncPersistedState<number>(definition, 'beta', 0)

  if (!hasSetWhileRendering) {
    hasSetWhileRendering = true
    setCount(3).catch((error: unknown) => {
      // The test makes this write fail; it asserts the rejection itself.
      setRejection = error
      committedAtRejection = committed && [...committed]
    })
  }

  useLayoutEffect(() => {
    committed?.push(count)
  })

  return count
}

// React logs a warning once per component name, so each test renders its own component.
const SlicedMountSetter = ({
  definition,
  committed,
}: {
  definition: AsyncPersistedStateDefinition
  committed: number[]
}) => {
  useSetWhileRendering(definition, committed)

  return null
}

const DiscardedMountSetter = ({ definition }: { definition: AsyncPersistedStateDefinition }) => (
  <span data-testid="value">{useSetWhileRendering(definition)}</span>
)

describe('a failed write made while rendering the mount', () => {
  beforeEach(() => {
    hasSetWhileRendering = false
    setRejection = undefined
    committedAtRejection = undefined
  })

  test('shows at the commit what a write that failed between two time slices left', async () => {
    // Outside `act`, so React slices the transition across tasks as it does in a browser. React yields about every
    // 5 ms, so each slow sibling ends a slice.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const wasActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT
    // Answered in microtasks, so the write fails between two slices, before the commit.
    const { set, holdReads, definition } = setupAsync({ beta: 9 }, { ownChanges: 'unreported', timing: 'microtask' })
    const committed: number[] = []
    const root = createRoot(document.createElement('div'))

    set.mockImplementationOnce(async () => {
      // The load reads in a passive effect, after the first commit. Holding it keeps it from correcting the screen.
      holdReads()

      throw new Error('quota exceeded')
    })
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false

    try {
      startTransition(() => {
        root.render(
          <>
            <SlicedMountSetter definition={definition} committed={committed} />
            <SlowSibling />
            <SlowSibling />
            <SlowSibling />
          </>,
        )
      })

      // The hook had no confirmed value, so the failed set leaves it on its initial value.
      await vi.waitFor(() => expect(committed).toEqual([3, 0]), { timeout: 1000, interval: 5 })

      // The setter rejected before the mount committed, so its failure was handled before any commit.
      expect(committedAtRejection).toEqual([])
      expect(setRejection).toEqual(new Error('quota exceeded'))
    } finally {
      root.unmount()
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment
    }
  })

  test('never reaches a mount React discarded', async () => {
    const consoleError = vi.spyOn(console, 'error')
    const { rejectNextSet, definition } = setupAsync({ beta: 9 }, { ownChanges: 'unreported', timing: 'microtask' })

    rejectNextSet(new Error('quota exceeded'))

    const { holdBackMount, commitMount } = renderWithHeldBackMount(<DiscardedMountSetter definition={definition} />)

    // The discarded render made the set, and its failure found no committed record to show what it left on.
    await holdBackMount()

    expect(setRejection).toEqual(new Error('quota exceeded'))

    await commitMount()
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('9'), { interval: 1 })

    expect(notMountedWarnings(consoleError)).toEqual([])
  })
})
