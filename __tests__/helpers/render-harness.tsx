import React, { type ReactNode, Suspense, startTransition, useState } from 'react'
import { act, render, screen } from '@testing-library/react'

/** Rows for `test.each` that run a case once plainly and once under `<StrictMode>`; the title takes `%s`. */
export const STRICT_MODES = [
  ['without StrictMode', false],
  ['under StrictMode', true],
] as const

/**
 * Runs queued promise callbacks and their renders inside `act`, then one macrotask more: a hook's read starts
 * behind the write queue, and a backend such as `chrome.storage` answers in a macrotask, not a microtask. The
 * macrotask is queued after the microtasks, so it follows a read that they start.
 */
export const flushPendingWork = async (): Promise<void> => {
  await act(async () => {})
  await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)))
}

/**
 * A promise and whether it has settled. `Suspender` takes the gate as a prop and reads the flag during
 * render, so one component at module scope serves every gate and React never sees a new component type.
 */
export interface SuspenseGate {
  readonly promise: Promise<unknown>
  readonly isSettled: boolean
}

/** The settle handlers attach at this call, so the flag flips on the promise's own turn, not on the first render. */
export function createSuspenseGate(promise: Promise<unknown>): SuspenseGate {
  // Mutable in here only: the exported type is read-only, so a test cannot flip the flag by hand.
  const gate = { promise, isSettled: false }
  const markSettled = (): void => {
    gate.isSettled = true
  }

  promise.then(markSettled, markSettled)

  return gate
}

/**
 * A component that suspends by throwing the gate's promise until it settles.
 */
export function Suspender({ gate }: { gate: SuspenseGate }): null {
  if (!gate.isSettled) throw gate.promise

  return null
}

/**
 * Mounts `Consumer` on `alpha` under a parent whose transition to `beta` is held back by `promise`: React
 * renders `beta`, throws that render away and keeps `alpha` committed. React also retries the held-back
 * render on its own, and those renders get `beta`, so a consumer that records what is on screen has to
 * record its `alpha` renders only. By default `promise` never settles; pass one that does to let the
 * transition commit.
 */
export function renderWithHeldBackKeyChange(
  Consumer: (props: { itemKey: string }) => ReactNode,
  promise: Promise<unknown> = new Promise<never>(() => undefined),
): {
  holdBackKeyChange: () => Promise<void>
} {
  const gate = createSuspenseGate(promise)
  let setItemKey: (itemKey: string) => void = () => undefined
  // Counts the renders that reach the suspender; each suspends, as the gate has not settled by then.
  let suspendedRenders = 0
  // The two components below close over this call's `suspendedRenders` and `setItemKey`, so they stay in here.
  const CountedSuspender = () => {
    suspendedRenders += 1

    return <Suspender gate={gate} />
  }
  const Parent = () => {
    const [itemKey, setKey] = useState('alpha')

    setItemKey = setKey

    return (
      <Suspense fallback={<span data-testid="fallback" />}>
        <Consumer itemKey={itemKey} />
        {itemKey === 'beta' && <CountedSuspender />}
      </Suspense>
    )
  }

  render(<Parent />)

  return {
    holdBackKeyChange: async (): Promise<void> => {
      await act(async () => {
        startTransition(() => setItemKey('beta'))
      })

      // The transition has to have rendered `beta` and been held back, or nothing after this is about a
      // render React discarded.
      expect(suspendedRenders).toBeGreaterThan(0)
      expect(screen.queryByTestId('fallback')).toBeNull()
    },
  }
}
