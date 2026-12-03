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
  // Updates that wait for storage and have not settled yet. A live count, only ever compared with 0.
  updatesWaiting: number
  // Report checks and loads begun and not yet settled: the reads `isSuperseded` judges. A live count, only
  // ever compared with 0.
  readsPending: number
  // The four numbers below only grow. Work in flight compares them with what it saw when it began (see
  // `readStartOf`), so starting new work never has to clear a mark that earlier work in the same commit raised.
  // Sets that act on this record (see `findSetterTarget`), each numbered by this count when it is made.
  setsMade: number
  // The number of the latest set that has a value. Sets get their values in the order they were made.
  // The waiting route enforces that: while one waits, every later set waits behind it (see
  // `shouldWaitForStorage`).
  lastValuedSetNumber: number
  // Report checks begun for this record, each numbered by this count when it begins.
  reportChecksBegun: number
  // The number of the latest report check whose report the record took.
  lastTakenCheckNumber: number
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
  if (!startsFromStorage(record, newState)) return isFunction(newState) ? newState(record.latestValue) : newState

  return resolveStoredUpdate<T>(record.key, record.initialValue, newState, entry)
}

/** Whether a set that waited needs the entry for its value: an updater while the record has taken nothing. */
function startsFromStorage<T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): boolean {
  return isFunction(newState) && !record.hasTakenValue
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

/** Notes what `record` holds as a read begins, for `isSuperseded` to compare once the read settles. */
function readStartOf<T>(record: AsyncKeyRecord<T>): ReadStart {
  return { run: record.run, setsMade: record.setsMade, reportChecksBegun: record.reportChecksBegun }
}

/** A report check: what the record held as it began, and its number. */
interface ReportCheck {
  readonly start: ReadStart
  readonly checkNumber: number
}

function beginReportCheck<T>(record: AsyncKeyRecord<T>): ReportCheck {
  const start = readStartOf(record)

  record.reportChecksBegun += 1
  record.readsPending += 1

  return { start, checkNumber: record.reportChecksBegun }
}

/** Ends `check`; when its report is taken, every check begun before it yields (see `isSuperseded`). */
function settleReportCheck<T>(record: AsyncKeyRecord<T>, check: ReportCheck, isTaken: boolean): void {
  record.readsPending -= 1

  if (isTaken) record.lastTakenCheckNumber = check.checkNumber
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

  // A report check begun after this read began issued its own read later. It took its report only after
  // finding that report still in storage, so what it took is no older than what this read saw. A check
  // begun earlier can settle later, with an older read.
  return record.lastTakenCheckNumber > start.reportChecksBegun
}

/** Whether `source` is the stored item the record already holds. */
function holdsStoredItem<T>(record: AsyncKeyRecord<T>, source: ValueSource): boolean {
  const current = record.valueSource.current

  return source.from === 'storage' && current.from === 'storage' && current.serialized === source.serialized
}

/** What a report check does with the entry it read: take the report, drop it, or read again. */
type ReportDecision = 'take' | 'drop' | 'recheck'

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

  // Taken even when the record already holds this item: storage confirmed it, so checks begun earlier
  // must yield to it.
  return 'take'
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
  // before any write queued after it starts. `atTurn` runs when the operation's turn comes, before the read,
  // so what it does stands even if the read fails. `atTurn` or `toNewItem` may make a record take a value.
  // `onSettled` runs inside the operation once it has settled either way, including when the read,
  // `atTurn` or `toNewItem` fails and nothing is written. What it changes is then in place before anything
  // queued behind the operation starts.
  const queueEntryWrite = ({
    atTurn,
    toNewItem,
    onSettled,
  }: {
    atTurn?: () => void
    toNewItem: (entry: string | undefined) => string
    onSettled?: () => void
  }): Promise<void> => {
    const write = entryWrites.then(async () => {
      try {
        atTurn?.()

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
    queueEntryWrite({ toNewItem: entry => getNewItem<T>(key, entry, newValue) })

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
      lastTakenCheckNumber: 0,
      updatesWaiting: 0,
      readsPending: 0,
      run: undefined,
    }
  }

  /*
   * What each route moves, on the record a setter acts on:
   * - `persist`: `hasTakenValue` (`onTake`) just before the call. At call time, `setsMade`, and
   *   `lastValuedSetNumber` to the new count.
   * - `waitingUpdates.persistWaiting`: `setsMade` and `updatesWaiting` at call time. At the update's turn,
   *   once it has a value, `lastValuedSetNumber` to its number, and `hasTakenValue` if the record takes the
   *   value (see `persistWaiting`). `updatesWaiting` drops back once its queued operation settles, written
   *   or not. An update that fails before it has a value moves neither `lastValuedSetNumber` nor
   *   `hasTakenValue`.
   * - `persistUncommitted`: none of them. No record this visit holds gets the value, so no load or report
   *   check of this visit has to yield to it.
   * What a load or a report check yields to: see `isSuperseded` and `decideReport`.
   */
  const persist = <T>(target: AsyncKeyRecord<T>, value: T): Promise<void> => {
    target.setsMade += 1
    target.lastValuedSetNumber = target.setsMade

    return commitEntry<T>(target.key, value)
  }

  // Being queued, a write the updater makes to another key lands after this one.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite({
      toNewItem: entry =>
        getNewItem<T>(record.key, entry, resolveStoredUpdate<T>(record.key, record.initialValue, newState, entry)),
    })

  const persistWaiting = <T>(
    target: AsyncKeyRecord<T>,
    newState: React.SetStateAction<T>,
    take: (value: T, shouldShow: boolean) => void,
  ): Promise<void> => {
    target.setsMade += 1
    target.updatesWaiting += 1

    const setNumber = target.setsMade

    // Given once, at the turn: before the read when the value needs nothing from storage, after it otherwise.
    let givenValue: { value: T } | undefined

    const giveValue = (entry: string | undefined): T => {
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

      givenValue = { value: newValue }

      return newValue
    }

    return queueEntryWrite({
      // The route decides only when a value is shown, not whether. A plain value, or an updater on a value
      // the record took, needs nothing from storage, so a read that fails cannot stop it, as on the route
      // that applies at once; the write then rejects.
      atTurn: () => {
        if (!startsFromStorage(target, newState)) giveValue(undefined)
      },
      // An updater that starts from storage runs only on the entry read, and not at all if the read fails.
      toNewItem: entry => getNewItem<T>(target.key, entry, givenValue ? givenValue.value : giveValue(entry)),
      onSettled: () => {
        // Inside the operation, so a report check reading behind it finds the count already dropped (see
        // `decideReport`).
        target.updatesWaiting -= 1
      },
    })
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
        // Every write rewrites the whole entry, so most reports leave this item as the record holds it. With no
        // report check or load in flight there is nothing older for such a report to overtake, so it needs no
        // read.
        if (visitRecord.readsPending === 0 && holdsStoredItem(visitRecord, source)) return

        const check = beginReportCheck(visitRecord)

        const checkReport = (): void => {
          readEntry().then(
            entry => {
              const decision = decideReport(visitRecord, check.start, entry, source)

              if (decision === 'recheck') {
                checkReport()

                return
              }

              // Decoding an item the record already holds again would only change its identity.
              const isNew = decision === 'take' && !holdsStoredItem(visitRecord, source)

              settleReportCheck(visitRecord, check, decision === 'take')

              if (isNew) applyVisitValue(reportedValue, source)
            },
            (err: unknown) => {
              settleReportCheck(visitRecord, check, false)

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
    // No `valueSource`: the handler would skip a report of the item the hook holds, and this hook decides
    // that itself, since such a report can still have to overtake a check or load in flight.
    useStorageHandler<T>(visitRecord.key, safeStorageKey, applyReportedValue, storage, initialValue)

    useEffect(() => {
      const start = readStartOf(visitRecord)

      visitRecord.readsPending += 1

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          // Unlike a report check, the load never reads again. An update still waiting was set after the
          // load began, so its value, if it gets one, is shown at its turn. If it fails before it has a value,
          // the load's value stands.
          if (isSuperseded(visitRecord, start)) return

          const persisted = readPersistedValue<T>(visitRecord.key, visitRecord.initialValue, entry)

          applyVisitValue(persisted.value, persisted.source)
        } catch (err) {
          // Nothing awaits this load, so an unclaimed rejection would surface as an uncaught error.
          console.error("use-persisted-state: Can't read value from storage", err)
        } finally {
          visitRecord.readsPending -= 1
        }
      }

      loadPersistedValue()
    }, [visitRecord, applyVisitValue])

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
