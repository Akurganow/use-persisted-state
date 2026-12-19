import { act, renderHook, waitFor } from '@testing-library/react'

import type { AsyncStorage } from '../../src'

const LOOP_GUARD = 50

// A render loop would repeat for as long as the test waits; the guard turns it into a failure.
const countRenders = (): { render: () => void; count: () => number } => {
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
const settle = (): Promise<void> => act(() => new Promise<void>(resolve => setTimeout(resolve, 50)))

const COUNTING_ENTRY = 'persisted_state_hook:x'

/**
 * A storage that holds `{ a: 1 }` under key `k` and counts reads of its entry. `get` is declared `async`, so
 * detecting the storage's kind calls nothing and every counted read is the hook's. The entry belongs to the name
 * `'x'`, so a caller must name its definition or factory `'x'`.
 */
const createCountingStorage = (): { storage: AsyncStorage; reads: () => number } => {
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

/**
 * Renders `readState` over a storage from `createCountingStorage`, and expects the hook to show the stored `{ a: 1 }`
 * after one read and two renders, then to stay settled. `readState` builds its definition or factory in the render,
 * named `'x'`, and reads the key `k`.
 */
export async function expectOneLoadThatSettles(
  readState: (storage: AsyncStorage) => [unknown, unknown],
): Promise<void> {
  const { storage, reads } = createCountingStorage()
  const renders = countRenders()
  const { result } = renderHook(() => {
    renders.render()

    return readState(storage)
  })

  await waitFor(() => expect(result.current[0]).toEqual({ a: 1 }))
  await settle()

  expect(renders.count()).toBe(2)
  expect(reads()).toBe(1)
}
