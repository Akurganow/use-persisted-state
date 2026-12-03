import { act } from '@testing-library/react'

/**
 * Calls `set` inside a synchronous `act` and hands back its write unawaited, so a case can act while the
 * write is pending. A rejection is passed on; a case that expects one chains its own `catch`.
 */
export function startWrite(set: () => Promise<void> | void): Promise<void> {
  let write: Promise<void> | void = Promise.resolve()

  act(() => {
    write = set()
  })

  return Promise.resolve(write)
}

/** Returns what `call` threw, or `undefined`, so a case can assert on the error object itself. */
export function catchThrown(call: () => unknown): unknown {
  try {
    call()
  } catch (error) {
    return error
  }

  return undefined
}
