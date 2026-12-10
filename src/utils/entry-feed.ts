import type { Storage, AsyncStorage, StorageChange, StorageChangeEvent, StorageChangeListener } from '../@types/storage'
import { createChangeNotifier, markHookListener } from './change-notifier'

/**
 * The changes of one definition's entry, for that definition's hooks. A backend may skip reports of its own writes
 * (`docs/storage-api.md`), so the feed delivers each write and removal the definition makes itself. When the backend
 * reports that write as well, the feed passes the change to the hooks once. Two exceptions: when two own writes land
 * before the backend reports the first, the hooks show the first value again, then the second; and after `forgetEcho`,
 * the backend's report of the last delivered write reaches the hooks a second time, which they skip as unchanged.
 */
export interface EntryFeed {
  /** What the definition's hooks subscribe to. It passes on only the changes of the definition's entry. */
  readonly changes: StorageChangeEvent
  /**
   * Runs `write`, a backend call that leaves `written` in the entry, `undefined` for a removal. After `write` returns,
   * the feed delivers that change to its hooks. It delivers nothing when `write` throws, when no hook listens, or when
   * a backend report that carried `written` reached the hooks during the call. `write` must store exactly `written`,
   * or the feed cannot match the backend's report of it. The feed throws what the hooks threw while it delivered,
   * after `write` has landed. By the invariant `createStorageHandler` keeps, only a removal makes the library's hooks
   * throw, so a set's caller never takes such an error for a failed write.
   */
  writeSync: (written: string | undefined, write: () => void) => void
  /** As `writeSync`, for a backend call that settles later: the feed delivers after the call resolves. */
  writeAsync: (written: string | undefined, write: () => Promise<void>) => Promise<void>
  /**
   * Runs `remove`, a backend call that removes the entry, as `writeSync` runs a write of `undefined`. After `remove`
   * returns, the feed delivers the removal only if its hooks last received a value. It judges that by the value it
   * last passed to them, as that value stands when the removal lands. When it has passed nothing since its hooks
   * subscribed, it judges by `readEntry`, which it calls before `remove` only then. A report that reaches the hooks
   * before the removal lands takes the place of that read. A backend that reports its own writes reports no removal
   * of an absent entry, so the feed delivers none either. A failed `readEntry` removes nothing. The feed throws what
   * the hooks threw while they reset, after `remove` has landed.
   */
  clearSync: (readEntry: () => string | undefined, remove: () => void) => void
  /** As `clearSync`, for backend calls that settle later: the feed delivers after `remove` resolves. */
  clearAsync: (readEntry: () => Promise<string | undefined>, remove: () => Promise<void>) => Promise<void>
  /**
   * Lets the next report of the entry through, even when it carries the value the feed delivered last. The async hook
   * calls it whenever a check read fails, so the backend's later report of a delivered write can reach the hook again.
   * When the failed check was about another change, the report still passes, and the hooks that hold its value skip it
   * as unchanged. When the feed dropped the report before the read failed, the hook waits for the next change.
   */
  forgetEcho: () => void
}

/** An own write under way. A report of its value that reaches the hooks makes its delivery unnecessary. */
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
  // The last own write the feed delivered. The next report of the entry, the last hook leaving, `forgetEcho` and the
  // next delivery each clear or replace it. Boxed, because `undefined` is a removal.
  // A report of that value is taken for the backend's echo of the write and dropped. Should another writer have stored
  // the same value, dropping the report is harmless: while the slot is set, it holds the value the hooks show.
  // One slot, not a list of every write awaiting its echo. An older entry of a list is not what the hooks show. On a
  // backend that never reports its own writes, a list could drop a later outside change to that value, and the hooks
  // would stay stale for good. The cost of one slot: when two own writes land before the first echo, the hooks show the
  // first value again, then the second.
  let awaitingEcho: { readonly written: string | undefined } | undefined
  // The value the feed last passed to its hooks, boxed because `undefined` is a removal. Absent while the feed has
  // passed nothing since its hooks subscribed. A dropped echo leaves it as it is, because it already holds the echoed
  // value.
  let lastPassed: { readonly value: string | undefined } | undefined

  // Records the value before the hooks run, so a hook that throws leaves the record current.
  const pass = (value: string | undefined, change: StorageChange): void => {
    lastPassed = { value }
    hooks.fire({ [entryKey]: change })
  }

  const onStorageChanged: StorageChangeListener = changes => {
    if (!Object.hasOwn(changes, entryKey)) return

    const change = changes[entryKey]
    const reported = toEntryValue(change)
    const isEcho = awaitingEcho !== undefined && awaitingEcho.written === reported

    awaitingEcho = undefined

    if (isEcho) return

    // Only a report that reaches the hooks makes a pending write's delivery unnecessary. A dropped one did not deliver
    // that write's value, even when an earlier own write left the same entry.
    for (const pending of pendingWrites) if (pending.written === reported) pending.isReported = true

    pass(reported, change)
  }

  // The feed's storage listener stands for every hook of the definition, so a bundled notifier delivers to it before
  // the storage's other listeners.
  markHookListener(onStorageChanged)

  const deliverOwnWrite = (pending: PendingWrite): void => {
    if (pending.isReported || !hooks.hasListeners()) return

    awaitingEcho = { written: pending.written }

    // A clear passes on what the hooks throw while they reset. A set's delivery never throws, by the invariant at
    // `createStorageHandler`; should it break, the synchronous setter would roll back a write that has landed.
    pass(pending.written, toChange(pending.written))
  }

  const begin = (written: string | undefined): PendingWrite => {
    const pending: PendingWrite = { written, isReported: false }

    pendingWrites.add(pending)

    return pending
  }

  const runSync = (written: string | undefined, write: () => void): PendingWrite => {
    const pending = begin(written)

    try {
      write()
    } finally {
      pendingWrites.delete(pending)
    }

    return pending
  }

  const runAsync = async (written: string | undefined, write: () => Promise<void>): Promise<PendingWrite> => {
    const pending = begin(written)

    try {
      await write()
    } finally {
      pendingWrites.delete(pending)
    }

    return pending
  }

  // Called once the removal has landed, so a report that reached the hooks during the call takes the place of the
  // read. `read` holds what the read before the removal found. It is absent when the feed skipped the read, because it
  // had passed its hooks a change.
  const deliverRemoval = (pending: PendingWrite, read: { readonly value: string | undefined } | undefined): void => {
    const received = lastPassed ?? read

    if (received?.value !== undefined) deliverOwnWrite(pending)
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
        // Reports went unheard while no hook listened, so a later report of the same value is no echo, and the feed no
        // longer knows what the next hooks hold.
        awaitingEcho = undefined
        lastPassed = undefined
      },
      hasListener: listener => hooks.onChanged.hasListener(listener),
    },
    writeSync(written, write) {
      deliverOwnWrite(runSync(written, write))
    },
    async writeAsync(written, write) {
      deliverOwnWrite(await runAsync(written, write))
    },
    clearSync(readEntry, remove) {
      const read = lastPassed === undefined ? { value: readEntry() } : undefined

      deliverRemoval(runSync(undefined, remove), read)
    },
    async clearAsync(readEntry, remove) {
      const read = lastPassed === undefined ? { value: await readEntry() } : undefined

      deliverRemoval(await runAsync(undefined, remove), read)
    },
    forgetEcho() {
      awaitingEcho = undefined
    },
  }
}
