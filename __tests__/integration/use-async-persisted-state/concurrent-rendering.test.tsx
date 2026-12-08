import { useAsyncPersistedState } from '../../../src'
import React, { Suspense, startTransition, useLayoutEffect, useState } from 'react'
import { act, render, screen } from '@testing-library/react'
import type { AsyncPersistedStateDefinition, UsePersistedState } from '../../../src/@types/hook'
import {
  Suspender,
  type SuspenseGate,
  createSuspenseGate,
  flushPendingWork,
  renderWithHeldBackKeyChange,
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
    releaseReads(1)
    await flushPendingWork()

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

    expect(screen.getByTestId('value').textContent).toBe('a:1')

    holdReads()

    act(() => {
      rerender(<LayoutCallHolder definition={definition} itemKey="b" call={call} />)
    })

    expect(screen.getByTestId('value').textContent).toBe('b:0')
    expect(readEntry()).toEqual({ a: 1, b: 10 })

    // The released read is one round trip and the write it starts is a second.
    releaseReads()
    await flushPendingWork()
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
