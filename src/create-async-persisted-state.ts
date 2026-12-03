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
  // Whether the record has taken a value, shown or not; set by `onTake`, which the shared hook's `takeValue`
  // calls.
  hasTakenValue: boolean
  // The four numbers below only grow. Work in flight compares them with what it saw when it began (see
  // `beginRead`), so starting new work never has to clear a mark that earlier work in the same commit raised.
  // Sets that act on this record (see `findSetterTarget`), each numbered by this count when it is made.
  setsMade: number
  // The number of the latest set that has a value. Sets get their values in the order they were made.
  // The waiting route enforces that: while one waits, every later set waits behind it (see
  // `shouldWaitForStorage`).
  lastValuedSetNumber: number
  // Report checks begun for this record, each numbered by this count when it begins.
  reportChecksBegun: number
  // The number of the latest report check whose report the record took.
  lastTakenReportNumber: number
  // Updates that wait for storage and have not settled yet. A live count, only ever compared with 0.
  updatesWaiting: number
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
  return record.updatesWaiting > 0 || (!record.hasTakenValue && isFunction(newState))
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

  if (record.hasTakenValue) return newState(record.latestValue)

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

/** What a read that a visit began saw of the record then; see `isSuperseded`. */
interface ReadStart {
  readonly run: VisitRun | undefined
  readonly setsMade: number
  readonly reportChecksBegun: number
}

function beginRead<T>(record: AsyncKeyRecord<T>): ReadStart {
  return { run: record.run, setsMade: record.setsMade, reportChecksBegun: record.reportChecksBegun }
}

/**
 * Whether something newer than what a read saw has reached the record since the read began, so what the
 * read saw must not be applied. Every read comes behind the writes queued before it began.
 */
function isSuperseded<T>(record: AsyncKeyRecord<T>, start: ReadStart): boolean {
  // The run the read began in. It is always set, since the run effect is declared before the subscription
  // and the load; the optional check is only for the type. Once it has ended, nothing the read saw applies.
  // A load from an earlier run, such as one begun before `<Activity>` hid the hook, can settle after the
  // current one with an older snapshot.
  if (!start.run?.isActive) return true

  // A set made after the read began that has a value is newer than what the read saw. A set made before it
  // was queued ahead of the read. A set that applies at once takes its value then; one that waits takes it
  // at its turn. Either way the read sees what that set stored, or what storage held if its write failed.
  if (record.lastValuedSetNumber > start.setsMade) return true

  // A report whose check began after the read began describes a later change: a backend reports changes in
  // the order they happen. A check begun earlier can settle later, with an older report.
  return record.lastTakenReportNumber > start.reportChecksBegun
}

/** What a report check does with the entry it read: apply the report, drop it, or read again. */
type ReportDecision = 'apply' | 'drop' | 'recheck'

/**
 * What a report check that a visit began, and that has just read `entry`, does with the report. A report can
 * arrive after newer writes of this hook have settled, as extension storage delivers them, and a backend
 * that does not report its own writes makes a report of another writer's change look the same; the entry
 * tells which state is current.
 */
function decideReport<T>(
  record: AsyncKeyRecord<T>,
  start: ReadStart,
  entry: string | undefined,
  source: ValueSource,
): ReportDecision {
  if (isSuperseded(record, start)) return 'drop'

  // An update still waiting now was set after this read was queued, so after the check began. An earlier
  // one drops the count inside its queued operation, before this read starts (see `queueEntryWrite`). The
  // update may yet get a value newer than the report, or fail without one. Read again behind it.
  if (record.updatesWaiting > 0) return 'recheck'

  // Storage has moved past this report; the change that moved it is reported in turn.
  if (!holdsReportedState(record.key, entry, source)) return 'drop'

  const current = record.valueSource.current

  // An earlier report may have applied this item already; decoding it again changes its identity.
  if (source.from === 'storage' && current.from === 'storage' && current.serialized === source.serialized) {
    return 'drop'
  }

  return 'apply'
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
  // inside the operation once it has settled either way, including when the read or `toNewItem` fails and
  // nothing is written. What it changes is then in place before anything queued behind the operation starts.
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
      hasTakenValue: false,
      setsMade: 0,
      lastValuedSetNumber: 0,
      reportChecksBegun: 0,
      lastTakenReportNumber: 0,
      updatesWaiting: 0,
      run: undefined,
    }
  }

  /*
   * What each route moves, on the record a setter acts on:
   * - `persist`: `hasTakenValue` (`onTake`) just before the call. At call time, `setsMade`, and
   *   `lastValuedSetNumber` to the new count.
   * - `waitingUpdates.persistWaiting`: `setsMade` and `updatesWaiting` at call time. At the update's turn,
   *   once it has a value, `lastValuedSetNumber` to its number, and `hasTakenValue` if the record takes the
   *   value (see `persistWaiting`). `updatesWaiting` drops back once the write settles. An update that fails
   *   before it has a value moves neither `lastValuedSetNumber` nor `hasTakenValue`.
   * - `persistUncommitted`: none of them. No record this visit holds gets the value, so no load or report
   *   check of this visit has to yield to it.
   * A load or a report check yields to a set made after it began that has a value, and to a report whose
   * check began after it (see `isSuperseded`). A report check also reads again while an update set after it
   * began still waits (see `decideReport`).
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
    target.updatesWaiting += 1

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
        target.updatesWaiting -= 1
      },
    )
  }

  const persistence = {
    persist,
    persistUncommitted,
    waitingUpdates: { shouldWait: shouldWaitForStorage, persistWaiting },
    onTake: (record: AsyncKeyRecord<unknown>): void => {
      record.hasTakenValue = true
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
        // Taken once, before this check is numbered, and kept across its reads.
        const start = beginRead(visitRecord)

        visitRecord.reportChecksBegun += 1

        const checkNumber = visitRecord.reportChecksBegun

        const checkReport = (): void => {
          readEntry().then(
            entry => {
              const decision = decideReport(visitRecord, start, entry, source)

              if (decision === 'recheck') {
                checkReport()
              } else if (decision === 'apply') {
                visitRecord.lastTakenReportNumber = checkNumber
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
      const start = beginRead(visitRecord)

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          // Unlike a report check, the load never reads again. An update still waiting was set after the
          // load began, so its value, if it gets one, is shown at its turn; if it fails, the load's value
          // stands.
          if (isSuperseded(visitRecord, start)) return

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
