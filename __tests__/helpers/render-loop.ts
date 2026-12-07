import { act } from '@testing-library/react'

import type { AsyncStorage } from '../../src'

export const LOOP_GUARD = 50

// A render loop would repeat for as long as the test waits; the guard turns it into a failure.
export const countRenders = (): { render: () => void; count: () => number } => {
  let renders = 0

  return {
    render: () => {
      renders += 1
      if (renders > LOOP_GUARD) throw new Error('render loop')
    },
    count: () => renders,
  }
}

/** Waits 50 ms inside `act`, so promises and state updates the hook started finish before the test asserts. */
export const settle = (): Promise<void> => act(() => new Promise<void>(resolve => setTimeout(resolve, 50)))

const COUNTING_ENTRY = 'persisted_state_hook:x'

/**
 * A storage that holds `{ a: 1 }` under key `k` and counts reads of its entry. `get` is declared `async`, so
 * detecting the storage's kind calls nothing and every counted read is the hook's. The entry belongs to the name
 * `'x'`, so a caller must name its definition or factory `'x'`.
 */
export const createCountingStorage = (): { storage: AsyncStorage; reads: () => number } => {
  let reads = 0
  const storage: AsyncStorage = {
    get: async () => {
      reads += 1

      return { [COUNTING_ENTRY]: JSON.stringify({ k: { a: 1 } }) }
    },
    set: async () => undefined,
    remove: async () => undefined,
    onChanged: { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false },
  }

  return { storage, reads: () => reads }
}
