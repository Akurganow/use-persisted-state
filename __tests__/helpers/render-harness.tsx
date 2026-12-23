import React, { type ReactNode, Suspense, startTransition, useState } from 'react'
import { act, render, screen } from '@testing-library/react'
import type { MockInstance } from 'vitest'

export type ActivityMode = 'visible' | 'hidden'

/**
 * Renders `content()` inside `<Activity>` in `firstMode`. The returned function renders a fresh `content()` in the mode
 * it is given, so the content re-renders on each change of mode.
 */
export function renderUnderActivity(content: () => ReactNode, firstMode: ActivityMode): (mode: ActivityMode) => void {
  const view = (mode: ActivityMode) => <React.Activity mode={mode}>{content()}</React.Activity>
  const { rerender } = render(view(firstMode))

  return mode => rerender(view(mode))
}

/** What React logs in development for a state update on a component that has not mounted yet. */
const NOT_MOUNTED_WARNING = "Can't perform a React state update on a component that hasn't mounted yet"

/** The calls of a `console.error` spy that carry `NOT_MOUNTED_WARNING`. */
export const notMountedWarnings = (consoleError: MockInstance): unknown[][] =>
  consoleError.mock.calls.filter(([message]) => String(message).includes(NOT_MOUNTED_WARNING))

/** Rows for `test.each` that run a case once plainly and once under `<StrictMode>`; the title takes `%s`. */
export const STRICT_MODES = [
  ['without StrictMode', false],
  ['under StrictMode', true],
] as const

/**
 * Runs queued promise callbacks and their renders inside `act`, then waits one macrotask more. That covers at
 * least one backend round trip; round trips that each wait for the one before can need a flush each.
 * `docs/storage-api.md` says only that `AsyncStorage` methods "return `Promise`s", so nothing promises that they
 * settle within microtasks.
 *
 * Flush before asserting that something did not change, or after a known round trip. When the number of round
 * trips is unknown, `waitFor` the exact value instead.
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

interface HeldBackMountProps {
  consumer: ReactNode
  gate: SuspenseGate
  onRender: (show: (isShown: boolean) => void) => void
}

function HeldBackMountParent({ consumer, gate, onRender }: HeldBackMountProps): ReactNode {
  const [isShown, setShown] = useState(false)

  onRender(setShown)

  return (
    <Suspense fallback={<span data-testid="fallback" />}>
      {isShown && consumer}
      {isShown && <Suspender gate={gate} />}
    </Suspense>
  )
}

/**
 * Renders `consumer` for the first time inside a transition that a suspender holds back, so React renders the
 * mount and discards it. `holdBackMount` asserts that nothing of that mount reached the screen. `commitMount` then
 * settles the gate, and React mounts `consumer` afresh.
 */
export function renderWithHeldBackMount(consumer: ReactNode): {
  holdBackMount: () => Promise<void>
  commitMount: () => Promise<void>
} {
  let settle: () => void = () => undefined
  const gate = createSuspenseGate(
    new Promise<void>(resolve => {
      settle = resolve
    }),
  )
  let show: (isShown: boolean) => void = () => undefined

  render(
    <HeldBackMountParent
      consumer={consumer}
      gate={gate}
      onRender={setShown => {
        show = setShown
      }}
    />,
  )

  return {
    holdBackMount: async (): Promise<void> => {
      await act(async () => {
        startTransition(() => show(true))
      })

      // Nothing of the held-back mount reached the screen, not even the fallback.
      expect(screen.queryByTestId('value')).toBeNull()
      expect(screen.queryByTestId('fallback')).toBeNull()
    },
    commitMount: async (): Promise<void> => {
      await act(async () => {
        settle()
      })
      await flushPendingWork()
    },
  }
}
