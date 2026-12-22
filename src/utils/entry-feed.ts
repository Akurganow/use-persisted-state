import type { Storage, AsyncStorage, StorageChange, StorageChangeEvent, StorageChangeListener } from '../@types/storage'
import { createChangeNotifier, markFeedListener } from './change-notifier'

/**
 * The changes of one internal definition's entry, for that definition's hooks. A backend may skip reports of its own
 * writes (`docs/storage-api.md`), so the feed delivers each write and removal the definition makes itself. When the
 * backend reports that write as well, the feed passes the change to the hooks once. It also passes a late report of a
 * write when another report arrived after the write began, or when the first hook subscribed during the write. When
 * two own writes land before the backend reports the first, a synchronous hook shows the first value again, then the
 * second. An asynchronous hook checks the late report of the first write and drops it. It does the same when that
 * report arrives while the second write is under way and the second write changes its item.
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
  /**
   * As `writeSync`, for a backend call that settles later: the feed delivers after the call resolves. A backend report
   * that carries `written` and arrives during the call is held on the write, because it may be a late report of an
   * earlier write. When the call resolves, the delivery stands for it. When the call rejects, the feed passes the held
   * report to the hooks as a report of another writer, so they check it.
   */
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
   * Whether `change` is one the feed delivered for a write or removal of its own definition. It reaches the hooks
   * during that write's turn in the definition's queue, so no newer write of the definition has landed yet. The feed
   * recognises such a change by the identity of the change object, which the notifier passes to every listener as it
   * is.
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
  /** Whether the call settles later, so a report that matches it is held until it settles. */
  readonly isAsync: boolean
  /** A matching report that arrived during the call: passed at once for a synchronous call, else held. */
  report: StorageChange | undefined
  /**
   * Whether another writer's change may have crossed the write: a report arrived during the call, or the first hook
   * subscribed during it. A hook's check or load may then still read that change after the write lands. So the feed
   * takes no later report for the echo of this write. The cost: a real echo reaches the hooks, and the echo of a
   * removal resets them again.
   */
  isCrossed: boolean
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
 * Builds the feed of one internal definition. No registry shares it by storage and name, because separate definitions
 * of one entry are not coordinated.
 */
export function createEntryFeed(storage: Storage | AsyncStorage, entryKey: string): EntryFeed {
  // A notifier keeps write order: a change delivered while another one is being delivered waits for it.
  const hooks = createChangeNotifier()
  const pendingWrites = new Set<PendingWrite>()
  // The delivered own write whose echo the feed awaits. The next report of the entry, the last hook leaving and the
  // start of the next asynchronous own write each clear it. Boxed, because `undefined` is a removal.
  // A report of that value is taken for the backend's echo of the write and dropped. Should another writer have stored
  // the same value, dropping the report is harmless: while the slot is set, it holds the value the hooks show, and no
  // check or load under way brings back an older one. A write that another change may have crossed (`isCrossed`) does
  // not set the slot.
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

  const markPendingWritesCrossed = (): void => {
    for (const pending of pendingWrites) pending.isCrossed = true
  }

  /**
   * Passes the backend's reports of the entry to the hooks. A report that matches an own write still under way stands
   * in for that write's delivery. The hooks confirm it without a check, as they confirm the feed's own delivery of a
   * write, because both reach them during the write's turn in the definition's queue.
   */
  const onStorageChanged: StorageChangeListener = changes => {
    if (!Object.hasOwn(changes, entryKey)) return

    const change = changes[entryKey]
    const reported = toEntryValue(change)
    const isEcho = awaitingEcho !== undefined && awaitingEcho.written === reported

    awaitingEcho = undefined

    if (isEcho) return

    markPendingWritesCrossed()

    // A dropped echo was an earlier write's report, so it never stands in for a write under way.
    for (const pending of pendingWrites) {
      if (pending.written !== reported || pending.report) continue

      pending.report = change

      // A report during an asynchronous call may be a late report of an earlier write of the same entry. Held until
      // the call settles: the delivery stands for it if the write lands, and the hooks check it if the write fails.
      if (pending.isAsync) return

      // During a synchronous call only its own write can be reported. It stands in for the delivery.
      break
    }

    pass(reported, change)
  }

  // The feed's storage listener stands for every hook of the definition, so a bundled notifier delivers to it before
  // the storage's other listeners.
  markFeedListener(onStorageChanged)

  // The caller of a failed write must handle the backend's error, so a hook's error does not replace it. Only a
  // removal makes the library's hooks throw: a reset that runs a functional initial value, after a write that did
  // not happen. So that error is logged.
  const passAfterFailure = (written: string | undefined, report: StorageChange): void => {
    try {
      pass(written, report)
    } catch (deliveryError) {
      console.error('use-persisted-state: A hook threw on a report held on a write that failed', deliveryError)
    }
  }

  const deliverOwnWrite = (pending: PendingWrite): void => {
    if ((pending.report && !pending.isAsync) || !hooks.hasListeners()) return

    if (!pending.isCrossed) awaitingEcho = { written: pending.written }

    const change = toChange(pending.written)

    ownWrites.add(change)

    // A clear passes on what the hooks throw while they reset. A set's delivery never throws, by the invariant at
    // `createStorageHandler`; should it break, the synchronous setter would roll back a write that has landed.
    pass(pending.written, change)
  }

  const begin = (written: string | undefined, isAsync: boolean): PendingWrite => {
    const pending: PendingWrite = { written, isAsync, report: undefined, isCrossed: false }

    pendingWrites.add(pending)

    return pending
  }

  // Both helpers run `deliver` as soon as the write is no longer pending. In `runAsync` that is the same continuation,
  // so a report that reaches the feed after the write settles either marks the write as reported or finds it
  // delivered. `runSync` takes `deliver` too, so the two helpers keep one shape.
  const runSync = (written: string | undefined, write: () => void, deliver: (pending: PendingWrite) => void): void => {
    const pending = begin(written, false)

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

    const pending = begin(written, true)

    try {
      await write()
    } catch (error) {
      pendingWrites.delete(pending)

      // The write stored nothing the feed can vouch for. A report held on it may be another writer's, or a late report
      // of an earlier own write, so the hooks check it like any report.
      if (pending.report && hooks.hasListeners()) passAfterFailure(pending.written, pending.report)

      throw error
    }

    pendingWrites.delete(pending)
    deliver(pending)
  }

  // Called once the removal has landed. `hasReadValue` is false when the read found nothing, and when the feed skipped
  // the read because the hooks had last received a value.
  const deliverRemoval = (pending: PendingWrite, hasReadValue: boolean): void => {
    if (pending.report || hasPassedValue || hasReadValue) deliverOwnWrite(pending)
  }

  return {
    changes: {
      addListener(listener) {
        if (!hooks.hasListeners()) {
          markPendingWritesCrossed()
          storage.onChanged.addListener(onStorageChanged)
        }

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
