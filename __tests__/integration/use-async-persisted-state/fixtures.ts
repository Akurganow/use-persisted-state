import { act } from '@testing-library/react'
import { definePersistedState } from '../../../src'
import type { UseAsyncPersistedState } from '../../../src/@types/hook'
import type { AsyncStorage, StorageChange } from '../../../src/@types/storage'
import { createChangeListeners } from '../../helpers/create-change-listeners'
import { flushPendingWork } from '../../helpers/render-harness'

export type DeferredResolve = () => void

/** A read the fake holds back; `release` settles it wherever it now sits among the held reads. */
type HeldRead = { release: () => void }

type OwnChanges = 'immediate' | number | 'queued' | 'unreported'

/** When a call settles: after a macrotask, or within microtasks. */
type Timing = 'macrotask' | 'microtask'

interface FakeAsyncStorageOptions {
  /** What the backend holds at the start. */
  entries?: { [key: string]: string }
  /**
   * Holds back that many leading `get` calls until `releaseReads`, as a slow backend does; the setter's own
   * later read stays fast, so its change event cannot mask a late load.
   */
  deferredReads?: number
  /**
   * How the fake reports its own `set` and `remove`: `'immediate'` inside the call, a number of microtasks after the
   * call takes effect (`0` is `'immediate'`), `'queued'` until `deliverChanges`, after the write settled, and
   * `'unreported'` never. `docs/storage-api.md` requires no order between a write and its report, nor that a backend
   * report its own writes at all.
   */
  ownChanges?: OwnChanges
  /**
   * When a call takes effect and settles. By default `get` settles a macrotask after it was called or released,
   * with what it read at the call. `set` lands a macrotask after it was called, or after `releaseWrites` when
   * `holdWrites` holds it, and `remove` lands a macrotask after it was called. `'microtask'` answers within
   * microtasks.
   */
  timing?: Timing
}

/**
 * An `AsyncStorage` backed by a plain object, so the async hook can be driven without depending on how
 * the extension mock schedules its promises.
 */
export function createFakeAsyncStorage({
  entries = {},
  deferredReads = 0,
  ownChanges = 'immediate',
  timing = 'macrotask',
}: FakeAsyncStorageOptions = {}) {
  const stored: { [key: string]: string } = { ...entries }
  const { listeners, onChanged } = createChangeListeners()
  const heldResolves: DeferredResolve[] = []
  const resolveByHandle = new WeakMap<HeldRead, DeferredResolve>()
  const queuedChanges: { [key: string]: StorageChange }[] = []
  const heldWrites: DeferredResolve[] = []
  let isHoldingWrites = false
  let isHoldingReads = false
  let readCount = 0

  const dispatch = (changes: { [key: string]: StorageChange }): void => {
    for (const listener of [...listeners]) {
      listener(changes)
    }
  }
  const report = (changes: { [key: string]: StorageChange }): void => {
    if (ownChanges === 'queued') {
      queuedChanges.push(changes)

      return
    }

    dispatch(changes)
  }
  const reportAfter = (microtasks: number, changes: { [key: string]: StorageChange }): void => {
    if (microtasks === 0) report(changes)
    else queueMicrotask(() => reportAfter(microtasks - 1, changes))
  }
  const fire = (changes: { [key: string]: StorageChange }): void => {
    if (ownChanges === 'unreported') return

    reportAfter(typeof ownChanges === 'number' ? ownChanges : 0, changes)
  }
  const applyItems = (items: { [key: string]: string }): { [key: string]: StorageChange } => {
    const changes: { [key: string]: StorageChange } = {}

    for (const [key, value] of Object.entries(items)) {
      changes[key] = { oldValue: stored[key] ?? null, newValue: value }
      stored[key] = value
    }

    return changes
  }
  const answerLater = async (): Promise<void> => {
    if (timing === 'macrotask') await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
  const toKeyList = (keys: string | string[]): string[] => (Array.isArray(keys) ? keys : [keys])
  const get = vi.fn(async (keys: string | string[]) => {
    // The empty key is only the kind probe of isAsyncStorage, so it must not count as a read or take a deferred slot.
    if (keys === '') return {}

    const result: { [key: string]: string } = {}

    for (const key of toKeyList(keys)) {
      if (key in stored) result[key] = stored[key]
    }

    readCount += 1

    // A slow backend settles with what it read when the call was made, not with
    // whatever the storage holds by the time the promise resolves.
    if (readCount <= deferredReads || isHoldingReads) {
      await new Promise<void>(resolve => {
        heldResolves.push(resolve)
      })
    }

    await answerLater()

    return result
  })
  const set = vi.fn(async (items: { [key: string]: string }) => {
    if (isHoldingWrites) {
      await new Promise<void>(resolve => {
        heldWrites.push(resolve)
      })
    }

    await answerLater()
    fire(applyItems(items))
  })
  const remove = vi.fn(async (keys: string | string[]) => {
    await answerLater()

    const changes: { [key: string]: StorageChange } = {}

    for (const key of toKeyList(keys)) {
      // As the bundled adapters do: a key that held nothing is not reported removed.
      if (!(key in stored)) continue

      changes[key] = { oldValue: stored[key], newValue: null }
      delete stored[key]
    }

    if (Object.keys(changes).length > 0) fire(changes)
  })
  const asyncStorage: AsyncStorage = {
    get,
    set,
    remove,
    onChanged,
  }
  const releaseReads = (count?: number): void => {
    if (count === undefined) isHoldingReads = false

    for (const release of heldResolves.splice(0, count ?? heldResolves.length)) release()
  }

  const writeExternally = (items: { [key: string]: string }): void => {
    report(applyItems(items))
  }
  const deliverChanges = (count = queuedChanges.length): void => {
    for (const changes of queuedChanges.splice(0, count)) {
      dispatch(changes)
    }
  }

  return {
    asyncStorage,
    get,
    set,
    remove,
    /** Settles the oldest `count` held reads; with no count, stops holding and settles them all. */
    releaseReads,
    /** Releases reads as `releaseReads` does, then flushes one round trip. */
    releaseAndSettle: async (count?: number): Promise<void> => {
      releaseReads(count)
      await flushPendingWork()
    },
    /** The backing object itself, so a case can read what actually reached storage. */
    stored,
    /** Another tab writing the same backend; reported as `ownChanges` says for `'queued'`, else at once. */
    writeExternally,
    /** Hands out queued reports in the order they happened. */
    deliverChanges,
    /** Hands out queued reports as `deliverChanges` does, then flushes the check each one starts. */
    deliverAndSettle: async (count?: number): Promise<void> => {
      deliverChanges(count)
      await flushPendingWork()
    },
    /** Holds back every later `get` until it is released. */
    holdReads: () => {
      isHoldingReads = true
    },
    /** Makes the next `set` reject with `error`. */
    rejectNextSet: (error: Error): void => {
      set.mockRejectedValueOnce(error)
    },
    /** Keeps every later `set` from landing until `releaseWrites`, so a case can act while a write is pending. */
    holdWrites: () => {
      isHoldingWrites = true
    },
    releaseWrites: () => {
      isHoldingWrites = false

      for (const release of heldWrites.splice(0)) release()
    },
    listenerCount: () => listeners.size,
    heldReadCount: () => heldResolves.length,
    /** A handle to the read held at `index` now; its `release` settles that read however the list shifts. */
    heldRead: (index: number): HeldRead => {
      const resolve = heldResolves[index]

      if (!resolve) throw new Error(`no held read at ${index}`)

      const read: HeldRead = {
        release: () => {
          const position = heldResolves.indexOf(resolve)

          if (position === -1) throw new Error('held read already released')

          heldResolves.splice(position, 1)
          resolve()
        },
      }

      resolveByHandle.set(read, resolve)

      return read
    },
    /** Settles every held read but `kept`. */
    releaseAllBut: (...kept: HeldRead[]): void => {
      const keptResolves = new Set(kept.map(read => resolveByHandle.get(read)))

      for (const resolve of heldResolves.splice(0)) {
        if (keptResolves.has(resolve)) heldResolves.push(resolve)
        else resolve()
      }
    },
  }
}

/**
 * A definition on a fresh fake, seeded with `item` when given; a fresh fake lets every case share one name.
 * The options are passed to `createFakeAsyncStorage`. The calls are cleared after the definition is made, so `get`
 * counts exclude the kind probe.
 */
export function setupAsync(item?: object, options: Omit<FakeAsyncStorageOptions, 'entries'> = {}) {
  const entryKey = 'persisted_state_hook:fixture'
  const fake = createFakeAsyncStorage({ ...options, entries: item ? { [entryKey]: JSON.stringify(item) } : {} })
  const definition = definePersistedState('fixture', fake.asyncStorage)

  fake.get.mockClear()

  return { ...fake, entryKey, definition, readEntry: (): unknown => JSON.parse(fake.stored[entryKey]) }
}

/**
 * Makes the next `set` store its items at once without a report, and settle once the returned function is called. So a
 * case can act after an own write took effect and before it settles.
 */
export function holdNextSettlement({ set, stored }: Pick<ReturnType<typeof setupAsync>, 'set' | 'stored'>): () => void {
  const { promise: held, resolve: settle } = Promise.withResolvers<void>()

  set.mockImplementationOnce(async items => {
    Object.assign(stored, items)
    await held
  })

  return settle
}

/** Rerenders a keyed hook with `itemKey`, then flushes the work that starts, such as the load of that key. */
export async function visit(hook: { rerender: (props: { itemKey: string }) => void }, itemKey: string): Promise<void> {
  hook.rerender({ itemKey })
  await flushPendingWork()
}

/** Calls `setter` inside `act` with an updater that adds one, and waits for its write to land. */
export async function landIncrement(setter: UseAsyncPersistedState<number>[1]): Promise<void> {
  await act(async () => {
    await setter(previous => previous + 1)
  })
}
