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
  // Values the record has taken, shown or not; moved by `onTake`, which the shared hook's `takeValue` calls.
  takenCount: number
  writeCount: number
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
  // The run the check started in. It is always set, since the run effect is declared before the
  // subscription; the optional check is only for the type. Once it has ended, the hook no longer listens
  // for this record.
  if (!run?.isActive) return false

  // `writeCount`: a write counted after the read was queued is newer than anything the read could confirm.
  if (record.writeCount !== writesBeforeRead) return false

  // Storage has moved past this report; the change that moved it is reported in turn.
  if (!holdsReportedState(record.key, entry, source)) return false

  const current = record.valueSource.current

  // An earlier report may have applied this item already; decoding it again changes its identity.
  return !(source.from === 'storage' && current.from === 'storage' && current.serialized === source.serialized)
}

/** Whether a load a visit started, whose read was queued behind the writes before it, is still one to apply. */
function isLoadStillCurrent<T>(record: AsyncKeyRecord<T>, run: VisitRun | undefined, takenBeforeLoad: number): boolean {
  // The run the load started in. It is always set, since the run effect is declared before the load; the
  // optional check is only for the type. A load from an earlier run, such as one started before
  // `<Activity>` hid the hook, can settle after the current one with an older snapshot.
  if (!run?.isActive) return false

  // `takenCount`: a value taken after the load began is newer than what it read; one taken before it, such
  // as a plain value a child's mount effect sets in the same commit, is already part of that read. An
  // updater set there waits for storage: its write is queued before the load starts, and the load reads
  // behind it. Its turn therefore comes either after the load began, when the value it takes moves
  // `takenCount` and the load yields, or before the run opens, when it takes nothing and the load reads what
  // it wrote; see `persistWaiting`.
  return record.takenCount === takenBeforeLoad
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
  // before any write queued after it starts. `toNewItem` may make a record take a value.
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
      takenCount: 0,
      writeCount: 0,
      waitingCount: 0,
      run: undefined,
    }
  }

  /*
   * What each route moves, on the record a setter acts on:
   * - `persist`: `takenCount` (`onTake`) and `writeCount` move at call time.
   * - `waitingUpdates.persistWaiting`: `waitingCount` moves at call time and back once the write settles;
   *   `writeCount` at the update's turn, once it has a value, and `takenCount` then if the record takes it
   *   (see `persistWaiting`). An update that fails before it has a value moves neither, since it writes
   *   nothing.
   * - `persistUncommitted`: none of the three moves. No record this visit holds gets the value, so no load
   *   or report check of this visit has to yield to it.
   * A report check yields to a write counted after it started, and waits for a waiting update to settle
   * (see `applyReportedValue`); a load yields to a value taken after it started.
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
    take: (value: T, shouldShow: boolean) => void,
  ): Promise<void> => {
    target.waitingCount += 1

    const write = queueEntryWrite(entry => {
      // Only an updater that starts from storage needs the entry for its value. A plain value, or an updater
      // on a value the record took, is used even when the entry cannot be read: the record takes it as below,
      // and `getNewItem` then rejects, as on the route that applies at once.
      const newValue = resolveWaitingUpdate<T>(target, newState, entry)

      // Counted only now: an updater that throws, or an entry it cannot start from, writes nothing, and a
      // report that storage still holds must not yield to it.
      target.writeCount += 1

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
    })

    return write.finally(() => {
      target.waitingCount -= 1
    })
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

    // Applied only while storage still holds what the report describes; see `isReportStillCurrent`.
    const applyReportedValue = useCallback(
      (reportedValue: T, source: ValueSource): void => {
        const run = visitRecord.run
        const writesBeforeRead = visitRecord.writeCount

        const checkReport = (): void => {
          readEntry().then(
            entry => {
              // An update still waiting was set after this read was queued, and counts as a write only once
              // it has a value. It may yet take one newer than the report, or fail and write nothing, so
              // read again behind it and decide then.
              if (run?.isActive && visitRecord.writeCount === writesBeforeRead && visitRecord.waitingCount > 0) {
                checkReport()

                return
              }

              if (isReportStillCurrent(visitRecord, run, writesBeforeRead, entry, source)) {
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
      const takenBeforeLoad = visitRecord.takenCount

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          if (!isLoadStillCurrent(visitRecord, run, takenBeforeLoad)) return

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
