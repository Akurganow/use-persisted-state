import type { Storage, AsyncStorage, StorageChange, StorageChangeEvent, StorageChangeListener } from '../@types/storage'
import { createChangeNotifier, markFeedListener } from './change-notifier'

/**
 * The changes of one internal definition's entry, for that definition's hooks. A backend may skip reports of its own
 * writes (`docs/storage-api.md`), so the feed delivers each write and removal the definition makes itself. When the
 * backend reports that write as well, the feed passes the change to the hooks once. It also passes a late report of a
 * write when another report arrived after the write began, or when the first hook subscribed during the write. A report
 * can be older than the entry, so the hooks take what the storage holds, unless the report is of a write under way.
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
   *
   * `write` can throw after it stored `written`: a bundled web adapter rethrows what its listeners threw. When a report
   * of `written` reached the hooks during the call, the feed calls `onReported`, even if `write` throws.
   */
  writeSync: (written: string | undefined, write: () => void, onReported?: () => void) => void
  /**
   * As `writeSync`, for a backend call that settles later: the feed delivers after the call resolves. A backend report
   * that carries `written` and arrives during the call is held on the write, because it may be a late report of an
   * earlier write. When the call resolves, the delivery stands for it. When the call rejects, the feed hands the held
   * report to `checkReport`, as a report of another writer.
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
   * Passes to the hooks what a read for a waiting report found: `value` is the entry, or `undefined` for a reported
   * removal. What a hook throws while it resets is logged, because in a write's read the error would reject a
   * set that has not been written.
   */
  passChecked: (value: string | undefined) => void
  /**
   * How many changes the feed has learned of while hooks listen: each backend report but an echo, and each own write
   * it delivers. A load compares two counts to tell that its read may be older than such a change.
   */
  changeCount: () => number
  /**
   * How many asynchronous own writes and removals have landed. It counts while no hook listens too, because a hook can
   * mount before a check's read ends. A read that such a write overtook settles no report.
   */
  ownWriteCount: () => number
}

/** An own write under way. A report of its value that reaches the hooks makes its delivery unnecessary. */
interface PendingWrite {
  readonly written: string | undefined
  /** Whether the call settles later, so a report that matches it is held until it settles. */
  readonly isAsync: boolean
  /** Whether a matching report arrived during the call: passed at once for a synchronous call, else held. */
  isReported: boolean
  /**
   * Whether another writer's change may have crossed the write: a report arrived during the call, or the first hook
   * subscribed during it. A check or a load may then still read that change after the write lands. So the feed
   * takes no later report for the echo of this write. The cost: a real echo reaches the hooks, and the echo of a
   * removal resets them again.
   */
  isCrossed: boolean
}

/**
 * How a definition handles a report. A report can arrive after newer writes have landed, so the definition reads the
 * entry and passes on what it holds.
 */
export interface ReportChecks {
  /**
   * Gets the entry that a backend report carries, `undefined` for a removal. `pass` hands an entry or a removal to the
   * hooks, and throws what they throw. A check that settles later uses `EntryFeed.passChecked`,
   * which logs it.
   */
  checkReport: (reported: string | undefined, pass: (value: string | undefined) => void) => void
  /**
   * Called when the last hook stops listening. The reports that wait by then must pass nothing to a hook that mounts
   * later. Their queued checks may still read. A definition whose checks end at once has none waiting.
   */
  dropWaitingReports?: () => void
}

/** Both an absent and a `null` `newValue` report a removal, which the feed writes down as `undefined`. */
function toEntryValue(change: StorageChange): string | undefined {
  return change.newValue ?? undefined
}

/** A change in the shape a backend reports it: no `newValue` for a removal. */
function toChange(value: string | undefined): StorageChange {
  return value === undefined ? {} : { newValue: value }
}

/**
 * Builds the feed of one internal definition. No registry shares it by storage and name, because separate definitions
 * of one entry are not coordinated.
 */
export function createEntryFeed(
  storage: Storage | AsyncStorage,
  entryKey: string,
  reportChecks: ReportChecks,
): EntryFeed {
  // A notifier keeps write order: a change delivered while another one is being delivered waits for it.
  const hooks = createChangeNotifier()
  const pendingWrites = new Set<PendingWrite>()
  // The delivered own write whose echo the feed awaits. Four things clear it: the next report of the entry, the last
  // hook leaving, a checked change to another value, and the start of the next asynchronous own write. Boxed, because
  // `undefined` is a removal.
  // A report of that value is taken for the backend's echo of the write and dropped. Should another writer have stored
  // the same value, dropping the report is harmless: while the slot is set, it holds the value the hooks show, and no
  // check or load under way brings back an older one. A write that another change may have crossed (`isCrossed`) does
  // not set the slot.
  // One slot, not a list of every write awaiting its echo. An older entry of a list is not what the hooks show. On a
  // backend that never reports its own writes, a list could drop a later outside change to that value, and the hooks
  // would stay stale for good. When two own writes land before the first echo, `checkReport` finds the second value.
  let awaitingEcho: { readonly written: string | undefined } | undefined
  // Whether the last change the feed passed to its hooks was a value. False after a removal, and while the feed has
  // passed nothing since its hooks subscribed. A dropped echo leaves it as it is, because the echoed change was passed
  // already.
  let hasPassedValue = false
  let changeCount = 0
  let ownWriteCount = 0

  // Records the value before the hooks run, so a hook that throws leaves the record current.
  const pass = (value: string | undefined): void => {
    hasPassedValue = value !== undefined
    hooks.fire({ [entryKey]: toChange(value) })
  }

  const markPendingWritesCrossed = (): void => {
    for (const pending of pendingWrites) pending.isCrossed = true
  }

  /**
   * Hands the backend's reports of the entry to `reportChecks`. A report that matches a synchronous own write still
   * under way goes to the hooks at once, and stands in for that write's delivery. One that matches an asynchronous own
   * write is held on it.
   */
  const onStorageChanged: StorageChangeListener = changes => {
    if (!Object.hasOwn(changes, entryKey)) return

    const reported = toEntryValue(changes[entryKey])
    const isEcho = awaitingEcho !== undefined && awaitingEcho.written === reported

    awaitingEcho = undefined

    if (isEcho) return

    changeCount += 1
    markPendingWritesCrossed()

    // A dropped echo was an earlier write's report, so it never stands in for a write under way.
    for (const pending of pendingWrites) {
      if (pending.written !== reported || pending.isReported) continue

      pending.isReported = true

      // A report during an asynchronous call may be a late report of an earlier write of the same entry. Held until
      // the call settles: the delivery stands for it if the write lands, and it is checked if the write fails.
      if (pending.isAsync) return

      // Passed without a read, because a synchronous backend can report its write before it stores it.
      pass(reported)

      return
    }

    reportChecks.checkReport(reported, pass)
  }

  // The feed's storage listener stands for every hook of the definition, so a bundled notifier delivers to it before
  // the storage's other listeners.
  markFeedListener(onStorageChanged)

  const deliverOwnWrite = (pending: PendingWrite): void => {
    if ((pending.isReported && !pending.isAsync) || !hooks.hasListeners()) return

    if (!pending.isCrossed) awaitingEcho = { written: pending.written }

    changeCount += 1

    // A clear passes on what the hooks throw while they reset. A set's delivery never throws, by the invariant at
    // `createStorageHandler`; should it break, the synchronous setter would roll back a write that has landed.
    pass(pending.written)
  }

  const begin = (written: string | undefined, isAsync: boolean): PendingWrite => {
    const pending: PendingWrite = { written, isAsync, isReported: false, isCrossed: false }

    pendingWrites.add(pending)

    return pending
  }

  // Both helpers run `deliver` as soon as the write is no longer pending. In `runAsync` that is the same continuation,
  // so a report that reaches the feed after the write settles either marks the write as reported or finds it
  // delivered.
  const runSync = (
    written: string | undefined,
    write: () => void,
    deliver: (pending: PendingWrite) => void,
    onReported?: () => void,
  ): void => {
    const pending = begin(written, false)

    try {
      write()
    } finally {
      pendingWrites.delete(pending)

      if (pending.isReported) onReported?.()
    }

    deliver(pending)
  }

  const runAsync = async (
    written: string | undefined,
    write: () => Promise<void>,
    deliver: (pending: PendingWrite) => void,
  ): Promise<void> => {
    // The write changes the entry, and its landing reaches the hooks without a check. So another writer's store of the
    // value the hooks show must be checked during the write, not dropped as the earlier write's echo. The cost: a late
    // echo that arrives during the write is checked too, with one read. A synchronous write keeps the slot, because a
    // write that throws must leave the earlier echo awaited.
    awaitingEcho = undefined

    const pending = begin(written, true)

    try {
      await write()
    } catch (error) {
      pendingWrites.delete(pending)

      // The write stored nothing the feed can vouch for. A report held on it may be another writer's, or a late report
      // of an earlier own write, so it is checked like any report.
      if (pending.isReported && hooks.hasListeners()) reportChecks.checkReport(pending.written, pass)

      throw error
    }

    pendingWrites.delete(pending)
    ownWriteCount += 1
    deliver(pending)
  }

  // Called once the removal has landed. `hasReadValue` is false when the read found nothing, and when the feed skipped
  // the read because the hooks had last received a value.
  const deliverRemoval = (pending: PendingWrite, hasReadValue: boolean): void => {
    if (pending.isReported || hasPassedValue || hasReadValue) deliverOwnWrite(pending)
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
        reportChecks.dropWaitingReports?.()
      },
      hasListener: listener => hooks.onChanged.hasListener(listener),
    },
    writeSync(written, write, onReported) {
      runSync(written, write, deliverOwnWrite, onReported)
    },
    writeAsync(written, write) {
      return runAsync(written, write, deliverOwnWrite)
    },
    clearSync(readEntry, remove) {
      // After a removal the clear still reads, because a hook may hold a value the feed never passed: a hook that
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
    passChecked(value) {
      // The hooks no longer show the own write, so a report of its value may be another writer's.
      if (awaitingEcho?.written !== value) awaitingEcho = undefined

      try {
        pass(value)
      } catch (resetError) {
        console.error(
          'use-persisted-state: An initialValue function threw, so its hook did not reset. Fix that function.',
          resetError,
        )
      }
    },
    changeCount: () => changeCount,
    ownWriteCount: () => ownWriteCount,
  }
}
