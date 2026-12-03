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

/** A run of a visit's passive effects; work it began applies nothing once it has ended. */
type VisitRun = { isActive: boolean }

/** A key record with what asynchronous work needs to tell whether it is still current. */
interface AsyncKeyRecord<T> extends KeyRecord<T> {
  // Resolved once, so the visit and its fallbacks agree on it.
  readonly initialValue: T
  // Numbers that only grow, rather than flags. Work in flight compares them with what it saw when it began.
  // Starting new work then never has to clear a mark that something earlier in the same commit raised.
  // Values the record has taken, shown or not; moved by `onTake`, which the shared hook's `takeValue` calls.
  takenCount: number
  // Reports the record has taken, a subset of `takenCount`.
  reportsTaken: number
  // Sets that act on this record (see `findSetterTarget`), each numbered by this count when it is made.
  setsMade: number
  // The number of the latest set that has a value. Sets get their values in the order they were made.
  // The waiting route enforces that: while one waits, every later set waits behind it (see
  // `shouldWaitForStorage`).
  lastValuedSetNumber: number
  // Updates that wait for storage, each counted from the call until its write settles.
  waitingCount: number
  // Opened by the visit's run effect and ended by its cleanup: on unmount, on a key change, when
  // `<Activity>` hides the hook, and when StrictMode runs the effects again. Unset until that effect runs,
  // and for good on a visit React discards.
  run: VisitRun | undefined
}

/**
 * Whether a set for `record` waits for storage instead of applying at once. Until the record has taken a
 * value, it holds only its starting value, which need not be what the key stores, so an updater, from
 * whichever setter, has nothing to start from and waits; a plain value needs no base. While an earlier
 * update waits, until its write settles, every later set waits behind it, so the record takes values, and
 * storage holds them, in the order the setters were called; see `resolveWaitingUpdate` for what one starts
 * from at its turn. A record React discarded takes nothing from a set that waits, so its first take can only
 * come from a plain value set while nothing waits. While its setter still acts on it (see
 * `findSetterTarget`), nothing from that setter waits after that, and its next updater starts from the last
 * value it took.
 */
function shouldWaitForStorage<T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): boolean {
  return record.waitingCount > 0 || (record.takenCount === 0 && isFunction(newState))
}

/**
 * The value a set that waited resolves to at its turn, with `entry` read then. Storage is the base only until
 * the record takes a value: an update queued ahead may have failed to write, or another writer's change may
 * be unapplied, so storage need not hold what the hook has. From then on an updater starts from the last
 * value the record took.
 */
function resolveWaitingUpdate<T>(
  record: AsyncKeyRecord<T>,
  newState: React.SetStateAction<T>,
  entry: string | undefined,
): T {
  if (!isFunction(newState)) return newState

  if (record.takenCount > 0) return newState(record.latestValue)

  return resolveStoredUpdate<T>(record.key, record.initialValue, newState, entry)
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

/** What a report check does with the entry it read: apply the report, drop it, or read again. */
type ReportDecision = 'apply' | 'drop' | 'recheck'

/**
 * What a report check that a visit began, and that has just read `entry`, does with the report. Every read
 * comes behind the writes queued before it. A report can arrive after newer writes of this hook have
 * settled, as extension storage delivers them, and a backend that does not report its own writes makes a
 * report of another writer's change look the same; the entry tells which state is current.
 */
function decideReport<T>(
  record: AsyncKeyRecord<T>,
  run: VisitRun | undefined,
  setsBeforeCheck: number,
  entry: string | undefined,
  source: ValueSource,
): ReportDecision {
  // The run the check began in. It is always set, since the run effect is declared before the
  // subscription; the optional check is only for the type. Once it has ended, the hook no longer listens
  // for this record.
  if (!run?.isActive) return 'drop'

  // A set made after the check began that has a value is newer than anything the check read. A set made
  // before it, whenever it gets its value, was queued ahead of the check's first read.
  if (record.lastValuedSetNumber > setsBeforeCheck) return 'drop'

  // An update still waiting now was set after this read was queued, so after the check began. An earlier
  // one drops the count inside its queued operation, before this read starts (see `queueEntryWrite`). The
  // update may yet get a value newer than the report, or fail without one. Read again behind it.
  if (record.waitingCount > 0) return 'recheck'

  // Storage has moved past this report; the change that moved it is reported in turn.
  if (!holdsReportedState(record.key, entry, source)) return 'drop'

  const current = record.valueSource.current

  // An earlier report may have applied this item already; decoding it again changes its identity.
  if (source.from === 'storage' && current.from === 'storage' && current.serialized === source.serialized) {
    return 'drop'
  }

  return 'apply'
}

/** Whether a load a visit began, whose read was queued behind the writes before it, is still one to apply. */
function isLoadStillCurrent<T>(
  record: AsyncKeyRecord<T>,
  run: VisitRun | undefined,
  setsBeforeLoad: number,
  reportsBeforeLoad: number,
): boolean {
  // The run the load began in. It is always set, since the run effect is declared before the load; the
  // optional check is only for the type. A load from an earlier run, such as one begun before
  // `<Activity>` hid the hook, can settle after the current one with an older snapshot.
  if (!run?.isActive) return false

  // A set made after the load began that has a value is newer than what the load read. A set made before
  // it, such as one from a child's mount effect in the same commit, is queued ahead of the load's read.
  // That holds whenever the set gets its value. A plain value is taken at once; an updater waits and takes
  // its value at its turn. Either way the load reads what that set stored, or what storage held if its
  // write failed.
  if (record.lastValuedSetNumber > setsBeforeLoad) return false

  // A report taken after the load began comes from a read queued no earlier than the load's.
  return record.reportsTaken === reportsBeforeLoad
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
  // before any write queued after it starts. `toNewItem` may make a record take a value. `onSettled` runs
  // inside the operation once its write has settled either way. What it changes is then in place before
  // anything queued behind the operation starts.
  const queueEntryWrite = (toNewItem: (entry: string | undefined) => string, onSettled?: () => void): Promise<void> => {
    const write = entryWrites.then(async () => {
      try {
        const persistedItem = await storage.get(safeStorageKey)

        await storage.set({ [safeStorageKey]: toNewItem(persistedItem[safeStorageKey]) })
      } finally {
        onSettled?.()
      }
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
      takenCount: 0,
      reportsTaken: 0,
      setsMade: 0,
      lastValuedSetNumber: 0,
      waitingCount: 0,
      run: undefined,
    }
  }

  /*
   * What each route moves, on the record a setter acts on:
   * - `persist`: `takenCount` (`onTake`) just before the call. At call time, `setsMade`, and
   *   `lastValuedSetNumber` to the new count.
   * - `waitingUpdates.persistWaiting`: `setsMade` and `waitingCount` at call time. At the update's turn,
   *   once it has a value, `lastValuedSetNumber` to its number, and `takenCount` if the record takes the
   *   value (see `persistWaiting`). `waitingCount` drops back once the write settles. An update that fails
   *   before it has a value moves neither `lastValuedSetNumber` nor `takenCount`.
   * - `persistUncommitted`: none of them. No record this visit holds gets the value, so no load or report
   *   check of this visit has to yield to it.
   * A report check yields to a set made after it began that has a value. It reads again while an update set
   * after it began still waits (see `decideReport`). A load yields to such a set too, and to a report taken
   * after it began (see `isLoadStillCurrent`).
   */
  const persist = <T>(target: AsyncKeyRecord<T>, value: T): Promise<void> => {
    target.setsMade += 1
    target.lastValuedSetNumber = target.setsMade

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
    take: (value: T, shouldShow: boolean) => void,
  ): Promise<void> => {
    target.setsMade += 1
    target.waitingCount += 1

    const setNumber = target.setsMade

    return queueEntryWrite(
      entry => {
        // Only an updater that starts from storage needs the entry for its value. A plain value, or an updater
        // on a value the record took, is used even when the entry cannot be read: the record takes it as below,
        // and `getNewItem` then rejects, as on the route that applies at once.
        const newValue = resolveWaitingUpdate<T>(target, newState, entry)

        // Marked only once the update has a value. An updater that throws, or an entry it cannot start from,
        // leaves no value. A report that storage still holds must not yield to such an update.
        target.lastValuedSetNumber = setNumber

        // The run is read at the turn, not when the update was set, so a visit `<Activity>` hid and showed
        // again in between shows the value. By the state of the run:
        // - open: the record takes the value and shows it;
        // - ended (see `run`): it takes the value without showing it, since `<Activity>` can show the visit
        //   again and a setter kept past unmount still acts on the record;
        // - unset: it takes nothing, and the record's next storage read comes behind this write: its load
        //   once its run opens, or an updater that waits because the record has taken nothing. A record React
        //   discarded stays unset, so it takes nothing from a waiting set, a plain value queued behind an
        //   updater included, and only a setter that escaped its render reaches it (see `findSetterTarget`).
        const run = target.run

        if (run) take(newValue, run.isActive)

        return getNewItem<T>(target.key, entry, newValue)
      },
      () => {
        // Inside the operation, so a report check reading behind it finds the count already dropped (see
        // `decideReport`).
        target.waitingCount -= 1
      },
    )
  }

  const persistence = {
    persist,
    persistUncommitted,
    waitingUpdates: { shouldWait: shouldWaitForStorage, persistWaiting },
    onTake: (record: AsyncKeyRecord<unknown>): void => {
      record.takenCount += 1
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

    // Applied only while storage still holds what the report describes; see `decideReport`.
    const applyReportedValue = useCallback(
      (reportedValue: T, source: ValueSource): void => {
        const run = visitRecord.run
        const setsBeforeCheck = visitRecord.setsMade

        const checkReport = (): void => {
          readEntry().then(
            entry => {
              const decision = decideReport(visitRecord, run, setsBeforeCheck, entry, source)

              if (decision === 'recheck') {
                checkReport()
              } else if (decision === 'apply') {
                visitRecord.reportsTaken += 1
                applyVisitValue(reportedValue, source)
              }
            },
            (err: unknown) => {
              // Nothing awaits a report, so an unclaimed rejection would surface as an uncaught error.
              console.error("use-persisted-state: Can't read value from storage", err)
            },
          )
        }

        checkReport()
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
      const setsBeforeLoad = visitRecord.setsMade
      const reportsBeforeLoad = visitRecord.reportsTaken

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          if (!isLoadStillCurrent(visitRecord, run, setsBeforeLoad, reportsBeforeLoad)) return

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
