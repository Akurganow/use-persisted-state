import type { Storage, AsyncStorage, StorageChange, StorageChangeEvent, StorageChangeListener } from '../@types/storage'
import { createChangeNotifier, markHookListener } from './change-notifier'

/**
 * The changes of one definition's entry, for that definition's hooks. A backend may skip reports of its own writes
 * (`docs/storage-api.md`), so the feed delivers each write and removal the definition makes itself. When the backend
 * reports that write as well, the feed passes the change to the hooks once. The exception is two own writes that land
 * before the backend reports the first: the hooks then show the first value again, then the second.
 */
export interface EntryFeed {
  /** What the definition's hooks subscribe to. It passes on only the changes of the definition's entry. */
  readonly changes: StorageChangeEvent
  /**
   * Runs `write`, a backend call that leaves `written` in the entry, `undefined` for a removal. After `write` returns,
   * the feed delivers that change to its hooks. It delivers nothing when `write` throws, when no hook listens, or when
   * a backend report of the entry carried `written` during the call. `write` must store exactly `written`, or the feed
   * cannot match the backend's report of it. The feed throws what the hooks threw while it delivered, after `write` has
   * landed. By the invariant `createStorageHandler` keeps, only a removal makes the library's hooks throw, so a set's
   * caller never takes such an error for a failed write.
   */
  writeSync: (written: string | undefined, write: () => void) => void
  /** As `writeSync`, for a backend call that settles later: the feed delivers after the call resolves. */
  writeAsync: (written: string | undefined, write: () => Promise<void>) => Promise<void>
}

/** An own write whose backend call is under way. A report of the value it leaves makes its delivery unnecessary. */
interface PendingWrite {
  readonly written: string | undefined
  isReported: boolean
}

/** Both an absent and a `null` `newValue` report a removal, which the feed writes down as `undefined`. */
function toEntryValue(change: StorageChange): string | undefined {
  return change.newValue ?? undefined
}

/** The change an own write leaves, in the shape a backend reports it: no `newValue` for a removal. */
function toChange(written: string | undefined): StorageChange {
  return written === undefined ? {} : { newValue: written }
}

/**
 * Builds the feed of one definition. It is per definition, not shared through a registry, because separate
 * definitions of one entry are not coordinated.
 */
export function createEntryFeed(storage: Storage | AsyncStorage, entryKey: string): EntryFeed {
  // A notifier keeps write order: a change delivered while another one is being delivered waits for it.
  const hooks = createChangeNotifier()
  const pendingWrites = new Set<PendingWrite>()
  // The last own write the feed delivered, until the next report of the entry. Boxed, because `undefined` is a removal.
  // A report of that value is taken for the backend's echo of the write and dropped. Should another writer have stored
  // the same value, dropping the report is harmless: while the slot is set, it holds the value the hooks show.
  // One slot, not a list of every write awaiting its echo. An older entry of a list is not what the hooks show. On a
  // backend that never reports its own writes, a list could drop a later outside change to that value, and the hooks
  // would stay stale for good. The cost of one slot: when two own writes land before the first echo, the hooks show the
  // first value again, then the second.
  let awaitingEcho: { readonly written: string | undefined } | undefined

  const onStorageChanged: StorageChangeListener = changes => {
    if (!Object.hasOwn(changes, entryKey)) return

    const change = changes[entryKey]
    const reported = toEntryValue(change)

    for (const pending of pendingWrites) if (pending.written === reported) pending.isReported = true

    const isEcho = awaitingEcho !== undefined && awaitingEcho.written === reported

    awaitingEcho = undefined

    if (!isEcho) hooks.fire({ [entryKey]: change })
  }

  // The feed's storage listener stands for every hook of the definition, so a bundled notifier delivers to it before
  // the storage's other listeners.
  markHookListener(onStorageChanged)

  const deliverOwnWrite = (pending: PendingWrite): void => {
    if (pending.isReported || !hooks.hasListeners()) return

    awaitingEcho = { written: pending.written }

    // A clear passes on what the hooks throw while they reset. A set's delivery never throws, by the invariant at
    // `createStorageHandler`; should it break, the synchronous setter would roll back a write that has landed.
    hooks.fire({ [entryKey]: toChange(pending.written) })
  }

  const begin = (written: string | undefined): PendingWrite => {
    const pending: PendingWrite = { written, isReported: false }

    pendingWrites.add(pending)

    return pending
  }

  return {
    changes: {
      addListener(listener) {
        if (!hooks.hasListeners()) storage.onChanged.addListener(onStorageChanged)

        hooks.onChanged.addListener(listener)
      },
      removeListener(listener) {
        if (!hooks.onChanged.hasListener(listener)) return

        hooks.onChanged.removeListener(listener)

        if (hooks.hasListeners()) return

        storage.onChanged.removeListener(onStorageChanged)
        // Reports went unheard while no hook listened, so a later report of the same value is no echo.
        awaitingEcho = undefined
      },
      hasListener: listener => hooks.onChanged.hasListener(listener),
    },
    writeSync(written, write) {
      const pending = begin(written)

      try {
        write()
      } finally {
        pendingWrites.delete(pending)
      }

      deliverOwnWrite(pending)
    },
    async writeAsync(written, write) {
      const pending = begin(written)

      try {
        await write()
      } finally {
        pendingWrites.delete(pending)
      }

      deliverOwnWrite(pending)
    },
  }
}
