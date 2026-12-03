import type React from 'react'
import { useCallback, useEffect } from 'react'
import { isFunction } from '@plq/is'

import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState, { type KeyRecord } from './utils/use-key-record-state'
import getNewItem from './utils/get-new-item'
import parsePersistedEntry, { hasOwnPersistedKey } from './utils/parse-persisted-entry'
import { INITIAL_SOURCE, readPersistedValue, resolveStoredUpdate, type ValueSource } from './utils/get-persisted-value'

import type { AsyncStorage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

/** A run of a visit's passive effects; work it started applies nothing once it has ended. */
type VisitRun = { isActive: boolean }

/** A key record with what asynchronous work needs to tell whether it is still current. */
interface AsyncKeyRecord<T> extends KeyRecord<T> {
  // Resolved once, so the visit and its fallbacks agree on it.
  readonly initialValue: T
  // Counters rather than flags: work in flight compares them with what it saw when it started, so
  // starting new work never has to clear a mark that something earlier in the same commit raised.
  appliedCount: number
  writeCount: number
  // Updates queued to wait for storage that have not landed yet; while any waits, later sets wait too.
  waitingCount: number
  // Opened by the visit's run effect and ended by its cleanup: on unmount, on a key change, when
  // `<Activity>` hides the hook, and when StrictMode runs the effects again.
  run: VisitRun | undefined
}

/** Whether `entry` still holds what a storage report described for `key`. */
function holdsReportedState(key: string, entry: string | undefined, reported: ValueSource): boolean {
  let parsed: ReturnType<typeof parsePersistedEntry>

  try {
    parsed = parsePersistedEntry(entry)
  } catch {
    // Deliberately not reported here: the write that left this entry has a report of its own, and the
    // listener logs the entry when that report arrives. It matches no state a report could describe.
    return false
  }

  if (!hasOwnPersistedKey(parsed, key)) return reported.from === 'initial'

  return reported.from === 'storage' && reported.serialized === JSON.stringify(parsed[key])
}

/**
 * Whether a report a visit started checking, against an entry read behind the writes queued before the
 * check, is still one to apply. A report can arrive after newer writes of this hook have settled, as
 * extension storage delivers them, and a backend that does not report its own writes makes a report of
 * another writer's change look the same; the entry tells which state is current.
 */
function isReportStillCurrent<T>(
  record: AsyncKeyRecord<T>,
  run: VisitRun | undefined,
  writesBeforeRead: number,
  entry: string | undefined,
  source: ValueSource,
): boolean {
  // The run the check started in: once it has ended, the hook no longer listens for this record.
  if (!run?.isActive) return false

  // `writeCount`: a write issued after the read was queued is newer than anything the read could confirm.
  if (record.writeCount !== writesBeforeRead) return false

  // Storage has moved past this report; the change that moved it is reported in turn.
  if (!holdsReportedState(record.key, entry, source)) return false

  const current = record.valueSource.current

  // An earlier report may have applied this item already; decoding it again changes its identity.
  return !(source.from === 'storage' && current.from === 'storage' && current.serialized === source.serialized)
}

/** Whether a load a visit started, whose read was queued behind the writes before it, is still one to apply. */
function isLoadStillCurrent<T>(
  record: AsyncKeyRecord<T>,
  run: VisitRun | undefined,
  appliedBeforeLoad: number,
): boolean {
  // The run the load started in: a load from an earlier run, such as one started before `<Activity>` hid
  // the hook, can settle after the current one with an older snapshot.
  if (!run?.isActive) return false

  // `appliedCount`: a value applied after the load began is newer than what it read; one applied before
  // it, such as a child's mount effect setting a value in the same commit, is already part of that read.
  return record.appliedCount === appliedBeforeLoad
}

/**
 * Whether an update that waited for storage may still apply what it resolved. The run it was queued in, if
 * the visit had one yet, must not have ended; its write lands either way.
 */
function isWaitingUpdateStillCurrent(run: VisitRun | undefined): boolean {
  return run?.isActive ?? true
}

export default function createAsyncPersistedState<S extends AsyncStorage>(
  storageKey: string,
  storage: S,
): [PersistedState, () => Promise<void>] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`

  // Storing is read-merge-write on one shared entry, so overlapping writers would drop each other's keys.
  let entryWrites: Promise<unknown> = Promise.resolve()

  const clear = (): Promise<void> => {
    // In the same chain as writes, or a queued write lands after the removal and restores what was cleared.
    const removal = entryWrites.then(() => storage.remove(safeStorageKey))

    entryWrites = removal.catch(() => undefined)

    return removal
  }

  // Reads the entry behind every write queued before it and replaces it with what `toNewItem` makes of it,
  // before any write queued after it starts. `toNewItem` may apply a value.
  const queueEntryWrite = (toNewItem: (entry: string | undefined) => string): Promise<void> => {
    const write = entryWrites.then(async () => {
      const persistedItem = await storage.get(safeStorageKey)

      await storage.set({ [safeStorageKey]: toNewItem(persistedItem[safeStorageKey]) })
    })

    // The chain must outlive a failed write; the rejection still reaches the caller through `write`.
    entryWrites = write.catch(() => undefined)

    return write
  }

  const commitEntry = <T>(key: string, newValue: T): Promise<void> =>
    queueEntryWrite(entry => getNewItem<T>(key, entry, newValue))

  // Starts on the initial value: an asynchronous read cannot supply the first render, so the visit's load
  // does.
  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): AsyncKeyRecord<T> => {
    const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

    return {
      key,
      initialValue: resolvedInitialValue,
      latestValue: resolvedInitialValue,
      valueSource: { current: INITIAL_SOURCE },
      appliedCount: 0,
      writeCount: 0,
      waitingCount: 0,
      run: undefined,
    }
  }

  /*
   * What each route moves, on the record a setter acts on:
   * - `persist`: the value applies at call time, which moves `appliedCount` (`onApply`); `writeCount` moves
   *   at call time too.
   * - `queuedUpdates.persist`: `writeCount` and `waitingCount` move at call time, `appliedCount` when the
   *   value applies, at its turn in the queue, and `waitingCount` back once the write has landed or failed.
   *   The value applies before `storage.set`, so what is shown follows the order setters were called in,
   *   and a failing write keeps it, as everywhere else.
   * - `persistUncommitted`: neither moves. No record this visit holds gets the value, so no load or report
   *   check of this visit has to yield to it.
   * A report check yields to a write counted after it started; a load yields to a value applied after it
   * started.
   */
  const persist = <T>(target: AsyncKeyRecord<T>, value: T): Promise<void> => {
    target.writeCount += 1

    return commitEntry<T>(target.key, value)
  }

  // Being queued, a write the updater makes to another key lands after this one.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(entry =>
      getNewItem<T>(record.key, entry, resolveStoredUpdate<T>(record.key, record.initialValue, newState, entry)),
    )

  const persistWaiting = <T>(
    target: AsyncKeyRecord<T>,
    newState: React.SetStateAction<T>,
    apply: (value: T) => void,
  ): Promise<void> => {
    const run = target.run

    target.writeCount += 1
    target.waitingCount += 1

    const write = queueEntryWrite(entry => {
      const newValue = resolveStoredUpdate<T>(target.key, target.initialValue, newState, entry)

      if (isWaitingUpdateStillCurrent(run)) apply(newValue)

      return getNewItem<T>(target.key, entry, newValue)
    })

    return write.finally(() => {
      target.waitingCount -= 1
    })
  }

  const persistence = {
    persist,
    persistUncommitted,
    queuedUpdates: {
      hasAppliedValue: (record: AsyncKeyRecord<unknown>): boolean => record.appliedCount > 0,
      hasWaitingUpdate: (record: AsyncKeyRecord<unknown>): boolean => record.waitingCount > 0,
      persist: persistWaiting,
    },
    onApply: (record: AsyncKeyRecord<unknown>): void => {
      record.appliedCount += 1
    },
  }

  // Behind every operation already queued, so the entry it returns is no older than any of them. It does
  // not join the chain: a write queued after it is newer than what it read, and readers check for that.
  const readEntry = async (): Promise<string | undefined> => {
    await entryWrites

    const items = await storage.get(safeStorageKey)

    return items[safeStorageKey]
  }

  const usePersistedState = <T>(key: string, initialValue: T | (() => T)): UsePersistedState<T> => {
    const { visitRecord, value, applyVisitValue, setValue } = useKeyRecordState(
      key,
      () => createKeyRecord<T>(key, initialValue),
      persistence,
    )

    // Asynchronous throughout, so an updater that throws rejects the promise as a failed write does.
    const setPersistedState = useCallback(
      async (newState: React.SetStateAction<T>): Promise<void> => {
        await setValue(newState)
      },
      [setValue],
    )

    // Applied only while storage still holds what the report describes; see `isReportStillCurrent`.
    const applyReportedValue = useCallback(
      (reportedValue: T, source: ValueSource): void => {
        const run = visitRecord.run
        const writesBeforeRead = visitRecord.writeCount

        readEntry().then(
          entry => {
            if (isReportStillCurrent(visitRecord, run, writesBeforeRead, entry, source)) {
              applyVisitValue(reportedValue, source)
            }
          },
          (err: unknown) => {
            // Nothing awaits a report, so an unclaimed rejection would surface as an uncaught error.
            console.error("use-persisted-state: Can't read value from storage", err)
          },
        )
      },
      [visitRecord, applyVisitValue],
    )

    // Declared first, so the run is open before the subscription and the load below start any work.
    useEffect(() => {
      const run: VisitRun = { isActive: true }

      visitRecord.run = run

      return () => {
        run.isActive = false
      }
    }, [visitRecord])

    // Subscribed before the load: effects run in declaration order, and reading first would lose writes in
    // between. The `initialValue` passed now, not the record's: a removal resets the hook to what its
    // consumer passes at that time.
    useStorageHandler<T>(
      visitRecord.key,
      safeStorageKey,
      applyReportedValue,
      storage,
      initialValue,
      visitRecord.valueSource,
    )

    useEffect(() => {
      const run = visitRecord.run
      const appliedBeforeLoad = visitRecord.appliedCount

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          if (!isLoadStillCurrent(visitRecord, run, appliedBeforeLoad)) return

          const persisted = readPersistedValue<T>(visitRecord.key, visitRecord.initialValue, entry)

          applyVisitValue(persisted.value, persisted.source)
        } catch (err) {
          // Nothing awaits this load, so an unclaimed rejection would surface as an uncaught error.
          console.error("use-persisted-state: Can't read value from storage", err)
        }
      }

      loadPersistedValue()
    }, [visitRecord, applyVisitValue])

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
