import React, { type ReactNode, Suspense, startTransition, useState } from 'react'
import { act, render, screen } from '@testing-library/react'

/** Rows for `test.each` that run a case once plainly and once under `<StrictMode>`; the title takes `%s`. */
export const STRICT_MODES = [
  ['without StrictMode', false],
  ['under StrictMode', true],
] as const

/** Runs queued promise callbacks and their renders inside `act`; a hook's read starts behind the write queue. */
export const flushPendingWork = (): Promise<void> => act(async () => {})

/**
 * A component that suspends by throwing `gate` until it settles. React 18 and 19 both support a thrown
 * promise; `use()` exists only in 19, and the transition cases have to run on both.
 */
export function createSuspender(gate: Promise<unknown>): () => null {
  let isSettled = false
  const markSettled = (): void => {
    isSettled = true
  }

  gate.then(markSettled, markSettled)

  return function Suspender(): null {
    if (!isSettled) throw gate

    return null
  }
}

/**
 * Mounts `Consumer` on `alpha` under a parent whose transition to `beta` a never-settling promise holds
 * back: React renders `beta`, throws that render away and keeps `alpha` committed. React also retries the
 * held-back render on its own, and those renders get `beta`, so a consumer that records what is on
 * screen has to record its `alpha` renders only.
 */
export function renderWithHeldBackKeyChange(Consumer: (props: { itemKey: string }) => ReactNode): {
  holdBackKeyChange: () => Promise<void>
} {
  const Suspender = createSuspender(new Promise<never>(() => undefined))
  let setItemKey: (itemKey: string) => void = () => undefined
  // Counts the renders that reach the suspender; each suspends, as the gate has not settled by then.
  let suspendedRenders = 0
  const CountedSuspender = () => {
    suspendedRenders += 1

    return <Suspender />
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
