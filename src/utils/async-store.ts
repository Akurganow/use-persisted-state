import type { AsyncStorage } from '../@types/storage'
import { EMPTY_MEMORY, type EntryMemory, type Item, withItem, withText } from './entry-memory'
import { createStoreLookup, createSubscribers, nextItem, type SetRequest, type Store } from './store'

interface AsyncStore extends Store<Promise<void>> {
  readonly isLoading: () => boolean
}

/**
 * A set whose write has not landed. `computed` holds the item of the set and the item it started from. `isComputing` is
 * true while its updater runs. An updater that calls a setter makes the hooks read again inside that call. The flag
 * keeps that read from running the updater again.
 */
interface PendingSet {
  readonly request: SetRequest
  computed?: { readonly from: Item | undefined; readonly item: Item }
  isComputing?: boolean
}

/**
 * Computes the item of a set once per starting item. React needs the same object on every read, and the write has to
 * store the object that the hooks show.
 */
function apply(pendingSet: PendingSet, from: Item | undefined): Item {
  if (pendingSet.computed && pendingSet.computed.from === from) return pendingSet.computed.item

  pendingSet.isComputing = true

  try {
    const item = nextItem(pendingSet.request, from)

    pendingSet.computed = { from, item }

    return item
  } finally {
    pendingSet.isComputing = false
  }
}

const MAX_READS_PER_SET = 5

function createAsyncStore(storage: AsyncStorage, entryKey: string): AsyncStore {
  /** `undefined` until a read has succeeded. Until then only a pending plain value gives an updater a start. */
  let memory: EntryMemory | undefined
  /** Whether the first read has ended, also with an error. */
  let hasFirstReadEnded = false
  // A hook subscribes to its value and to `isLoading`, and hooks mount together. This joins the reads they ask for.
  let isReadQueued = false
  /** Whether the entry can have changed since a set last started a read. */
  let isReadStale = false
  let lastTask: Promise<unknown> = Promise.resolve()
  /** By hook key, so a hook looks only at the sets of its own key. */
  const pendingByKey = new Map<string, Set<PendingSet>>()

  // Reads and writes run one after another, so each write starts from what the one before it stored.
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = lastTask.then(task)

    lastTask = run.catch(() => undefined)

    return run
  }
  /** Does not notify the hooks. The task that calls it does, once it has finished. */
  const refresh = async (): Promise<EntryMemory> => {
    const items = await storage.get(entryKey)

    memory = withText(memory ?? EMPTY_MEMORY, items[entryKey])

    return memory
  }
  const { subscribe, notify } = createSubscribers(storage, entryKey, () => {
    isReadStale = true

    // A read that has not started yet will see this change too.
    if (isReadQueued) return

    isReadQueued = true
    enqueue(async () => {
      isReadQueued = false
      await refresh()
    })
      .catch(error => {
        console.error("use-persisted-state: Can't read value from storage", error)
      })
      .finally(() => {
        hasFirstReadEnded = true
        notify()
      })
  })

  /** Shows a pending set over `from`. */
  const show = (pendingSet: PendingSet, from: Item | undefined): Item | undefined => {
    const hasNoStart = typeof pendingSet.request.action === 'function' && !from && !memory

    if (hasNoStart || pendingSet.isComputing) return from

    try {
      return apply(pendingSet, from)
    } catch {
      // The updater threw. Its write calls it again, and the promise of the set rejects if that call throws too.
      return from
    }
  }

  return {
    subscribe,
    isLoading: () => !hasFirstReadEnded,
    getItem(key) {
      let item = memory?.items.get(key)

      for (const pendingSet of pendingByKey.get(key) ?? []) item = show(pendingSet, item)

      return item
    },
    set(request) {
      const pendingSet: PendingSet = { request }
      const pendingOfKey = pendingByKey.get(request.key) ?? new Set()

      pendingByKey.set(request.key, pendingOfKey.add(pendingSet))
      notify()

      return enqueue(async () => {
        try {
          let held: EntryMemory
          let readCount = 0

          // A change reported during the read can be newer than its answer, and the write would overwrite it. After the
          // last allowed read the write goes ahead all the same, so a writer that never stops cannot block the queue.
          do {
            isReadStale = false
            readCount += 1
            held = await refresh()
          } while (isReadStale && readCount < MAX_READS_PER_SET)

          const next = withItem(held, request.key, apply(pendingSet, held.items.get(request.key)))

          await storage.set({ [entryKey]: next.text })
          memory = next
        } catch (error) {
          // A write can land and still reject, so storage says what it holds. If this read fails too, the hooks keep
          // the last value read, and the caller gets the first error.
          await refresh().catch(() => undefined)

          throw error
        } finally {
          pendingOfKey.delete(pendingSet)
          notify()
        }
      })
    },
    clear: () =>
      enqueue(async () => {
        await storage.remove(entryKey)

        // Another tab can write before the first read succeeds, so an updater still waits for that read.
        if (memory) memory = EMPTY_MEMORY

        notify()
      }),
  }
}

export const getAsyncStore = createStoreLookup(createAsyncStore)
