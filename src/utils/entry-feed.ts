import type { Storage, AsyncStorage, StorageChange, StorageChangeEvent, StorageChangeListener } from '../@types/storage'
import { createChangeNotifier, markHookListener } from './change-notifier'

/**
 * The changes of one definition's entry, for that definition's hooks. A backend may skip reports of its own writes
 * (`docs/storage-api.md`), so the feed delivers each write and removal the definition makes itself. When the backend
 * reports that write as well, the feed passes the change to the hooks once. The exception: when two own writes land
 * before the backend reports the first, a synchronous hook shows the first value again, then the second. An
 * asynchronous hook checks the late report of the first write and drops it. It does the same when that report arrives
 * while the second write is under way and the second write changes its item.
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
   * Runs `remove`, a backend call that removes the entry, as `writeSync` runs a write of `undefined`. Unless the last
   * change the feed passed to its hooks was a value, the feed first calls `readEntry` to learn whether the hooks may
   * show a value. After `remove` returns, the feed delivers the removal if the last change it passed is a value by
   * then, or if `readEntry` found one. Otherwise it delivers nothing, as a backend that reports its own writes reports
   * no removal of an absent entry. A failed `readEntry` removes nothing. The feed throws what the hooks threw while
   * they reset, after `remove` has landed.
   */
  clearSync: (readEntry: () => string | undefined, remove: () => void) => void
  /** As `clearSync`, for backend calls that settle later: the feed delivers after `remove` resolves. */
  clearAsync: (readEntry: () => Promise<string | undefined>, remove: () => Promise<void>) => Promise<void>
  /**
   * Whether `change` is one the feed delivered for a write or removal of its own definition. A backend report of such a
   * write that arrived while the write was under way counts too. Either reaches the hooks during that write's turn in
   * the definition's queue, so no newer write of the definition has landed yet. The feed recognises such a change by
   * the identity of the change object, which the notifier passes to every listener as it is.
   */
  isOwnWrite: (change: StorageChange) => boolean
  /**
   * The entries that the definition's writes and removals under way leave, `undefined` for a removal. A write is under
   * way from the start of its backend call until the call returns or settles.
   */
  writesUnderWay: () => (string | undefined)[]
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
  // The last own write the feed delivered. The next report of the entry, the last hook leaving and the start of the
  // next asynchronous own write each clear it. Boxed, because `undefined` is a removal.
  // A report of that value is taken for the backend's echo of the write and dropped. Should another writer have stored
  // the same value, dropping the report is harmless: while the slot is set, it holds the value the hooks show.
  // One slot, not a list of every write awaiting its echo. An older entry of a list is not what the hooks show. On a
  // backend that never reports its own writes, a list could drop a later outside change to that value, and the hooks
  // would stay stale for good. The cost of one slot: when two own writes land before the first echo, a synchronous hook
  // shows the first value again, then the second. An asynchronous hook's check drops the late report of the first.
  let awaitingEcho: { readonly written: string | undefined } | undefined
  // The changes `isOwnWrite` names. Weak, so a delivered change goes once no listener holds it.
  const ownWrites = new WeakSet<StorageChange>()
  // Whether the last change the feed passed to its hooks was a value. False after a removal, and while the feed has
  // passed nothing since its hooks subscribed. A dropped echo leaves it as it is, because the echoed change was passed
  // already.
  let hasPassedValue = false

  // Records the value before the hooks run, so a hook that throws leaves the record current.
  const pass = (value: string | undefined, change: StorageChange): void => {
    hasPassedValue = value !== undefined
    hooks.fire({ [entryKey]: change })
  }

  /**
   * Passes the backend's reports of the entry to the hooks. A report that matches an own write still under way stands
   * in for that write's delivery. The hooks confirm it without a check, as they confirm the feed's own delivery of a
   * write, because both reach them during the write's turn in the definition's queue.
   */
  const onStorageChanged: StorageChangeListener = changes => {
    if (!Object.hasOwn(changes, entryKey)) return

    // A copy for each delivery, so a backend that reuses its change object cannot carry the own-write mark to a later
    // report.
    const change = { ...changes[entryKey] }
    const reported = toEntryValue(change)
    const isEcho = awaitingEcho !== undefined && awaitingEcho.written === reported

    awaitingEcho = undefined

    if (isEcho) return

    // Only a report that reaches the hooks makes a pending write's delivery unnecessary. A dropped one did not deliver
    // that write's value, even when an earlier own write left the same entry. Such a report stands in for the write's
    // delivery, so it counts as an own write too: it arrives during the write's turn.
    for (const pending of pendingWrites) {
      if (pending.written !== reported) continue

      pending.isReported = true
      ownWrites.add(change)
    }

    pass(reported, change)
  }

  // The feed's storage listener stands for every hook of the definition, so a bundled notifier delivers to it before
  // the storage's other listeners.
  markHookListener(onStorageChanged)

  const deliverOwnWrite = (pending: PendingWrite): void => {
    if (pending.isReported || !hooks.hasListeners()) return

    awaitingEcho = { written: pending.written }

    const change = toChange(pending.written)

    ownWrites.add(change)

    // A clear passes on what the hooks throw while they reset. A set's delivery never throws, by the invariant at
    // `createStorageHandler`; should it break, the synchronous setter would roll back a write that has landed.
    pass(pending.written, change)
  }

  const begin = (written: string | undefined): PendingWrite => {
    const pending: PendingWrite = { written, isReported: false }

    pendingWrites.add(pending)

    return pending
  }

  // Both helpers run `deliver` as soon as the write is no longer pending. In `runAsync` that is the same continuation,
  // so a report that reaches the feed after the write settles either marks the write as reported or arrives as the
  // echo of its delivery. `runSync` takes `deliver` too, so the two helpers keep one shape.
  const runSync = (written: string | undefined, write: () => void, deliver: (pending: PendingWrite) => void): void => {
    const pending = begin(written)

    try {
      write()
    } finally {
      pendingWrites.delete(pending)
    }

    deliver(pending)
  }

  const runAsync = async (
    written: string | undefined,
    write: () => Promise<void>,
    deliver: (pending: PendingWrite) => void,
  ): Promise<void> => {
    // The write changes the entry, and its landing reaches the hooks without a check. So another writer's store of the
    // value the hooks show must reach them during the write, not be dropped as the earlier write's echo. The cost: a
    // late echo that arrives during the write reaches the hooks too. Each asynchronous hook whose item the write
    // changes checks it with one read, and drops it. A synchronous write keeps the slot: during its call only its own
    // report can arrive, and a write that throws must leave the earlier echo awaited.
    awaitingEcho = undefined

    const pending = begin(written)

    try {
      await write()
    } finally {
      pendingWrites.delete(pending)
    }

    deliver(pending)
  }

  // Called once the removal has landed. `hasReadValue` is false when the read found nothing, and when the feed skipped
  // the read because the hooks had last received a value.
  const deliverRemoval = (pending: PendingWrite, hasReadValue: boolean): void => {
    if (hasPassedValue || hasReadValue) deliverOwnWrite(pending)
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
        hasPassedValue = false
      },
      hasListener: listener => hooks.onChanged.hasListener(listener),
    },
    writeSync(written, write) {
      runSync(written, write, deliverOwnWrite)
    },
    writeAsync(written, write) {
      return runAsync(written, write, deliverOwnWrite)
    },
    clearSync(readEntry, remove) {
      // After a removal the clear still reads, because a hook may hold a value the feed never passed. An async hook
      // can confirm another writer's report after the removal, once its check reads behind the clear. A hook that
      // mounted later may have read a write the backend did not report.
      const hasReadValue = !hasPassedValue && readEntry() !== undefined

      runSync(undefined, remove, pending => {
        deliverRemoval(pending, hasReadValue)
      })
    },
    async clearAsync(readEntry, remove) {
      // Reads in the same cases as `clearSync`, for the same reason.
      const hasReadValue = !hasPassedValue && (await readEntry()) !== undefined

      await runAsync(undefined, remove, pending => {
        deliverRemoval(pending, hasReadValue)
      })
    },
    isOwnWrite: change => ownWrites.has(change),
    writesUnderWay: () => [...pendingWrites].map(pending => pending.written),
  }
}
