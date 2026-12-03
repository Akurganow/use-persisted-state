import type React from 'react'
import { useCallback, useEffect } from 'react'
import { isFunction } from '@plq/is'

import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState from './utils/use-key-record-state'
import type { KeyRecord } from './utils/key-record'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import parsePersistedEntry, { hasOwnPersistedKey } from './utils/parse-persisted-entry'
import { CALLER_SOURCE, INITIAL_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

import type { AsyncStorage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

/**
 * A key record with what asynchronous work needs to tell whether it is still current. Its fields change
 * only outside render.
 */
interface AsyncKeyRecord<T> extends KeyRecord<T> {
  // Counters rather than flags: work in flight compares them with what it saw when it started, so
  // starting new work never has to clear a mark that something earlier in the same commit raised.
  appliedCount: number
  writeCount: number
  // The visit's current run of effects. A load or a report check started in one run applies nothing once
  // that run has ended: on unmount, on a key change, when `<Activity>` hides the hook, and when StrictMode
  // runs the effects again.
  run: { isActive: boolean }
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
  run: AsyncKeyRecord<T>['run'],
  writesBeforeRead: number,
  entry: string | undefined,
  source: ValueSource,
): boolean {
  if (!run.isActive) return false

  // A write issued after the read was queued is newer than anything the read could confirm.
  if (record.writeCount !== writesBeforeRead) return false

  // Storage has moved past this report; the change that moved it is reported in turn.
  if (!holdsReportedState(record.key, entry, source)) return false

  const current = record.valueSource.current

  // An earlier report may have applied this item already; decoding it again changes its identity.
  return !(source.from === 'storage' && current.from === 'storage' && current.serialized === source.serialized)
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
  // before any write queued after it starts.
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

  /**
   * Writes a key other than the one the hook has committed (one it has left, or is returning to). No record
   * the hook holds is used for that key here, so an updater starts from what storage holds for it once the
   * writes queued before it have landed, or from the initial value given with it. Being queued, a write
   * the updater makes to another key lands after this one. Nothing set here is applied to what the hook
   * shows.
   */
  const writeUncommittedKey = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(entry => {
      // Parsed first: `readPersistedValue` treats an entry it cannot read as empty, as a load must, logs
      // it, and the updater would then run on the fallback before the write fails.
      parsePersistedEntry(entry)

      const currentValue = readPersistedValue<T>(record.key, record.initialValue, entry).value

      return getNewItem<T>(record.key, entry, getNewValue<T>(newState, currentValue))
    })

  // Records are compared only within one hook, so a factory-wide count orders them; a render React
  // discards only skips a number.
  let lastRecordSeq = 0

  // Starts on the initial value: an asynchronous read cannot supply the first render, so the visit's load
  // does. The initial value is resolved once, so the visit and its fallbacks agree on it.
  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): AsyncKeyRecord<T> => {
    const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

    lastRecordSeq += 1

    return {
      key,
      seq: lastRecordSeq,
      initialValue: resolvedInitialValue,
      latestValue: resolvedInitialValue,
      valueSource: { current: INITIAL_SOURCE },
      appliedCount: 0,
      writeCount: 0,
      run: { isActive: false },
    }
  }

  // Behind every operation already queued, so the entry it returns is no older than any of them. It does
  // not join the chain: a write queued after it is newer than what it read, and readers check for that.
  const readEntry = async (): Promise<string | undefined> => {
    await entryWrites

    const persist = await storage.get(safeStorageKey)

    return persist[safeStorageKey]
  }

  const usePersistedState = <T>(key: string, initialValue: T | (() => T)): UsePersistedState<T> => {
    const {
      shownRecord: record,
      value,
      applyValue,
      routeSetter,
    } = useKeyRecordState<T, AsyncKeyRecord<T>>(key, () => createKeyRecord(key, initialValue))

    const applyRecordValue = useCallback(
      (target: AsyncKeyRecord<T>, newValue: T, source: ValueSource): void => {
        target.appliedCount += 1
        applyValue(target, newValue, source)
      },
      [applyValue],
    )

    const setPersistedState = useCallback(
      async (newState: React.SetStateAction<T>): Promise<void> => {
        const setterRecord = record
        const target = routeSetter(setterRecord)

        if (target.kind === 'uncommitted') {
          await writeUncommittedKey(target.record, newState)

          return
        }

        // `pending` and `committed` act alike: the value is applied to the target record and dispatched. For
        // a pending one the reducer drops the value, and the key action carries it into the state.
        const newValue = getNewValue<T>(newState, target.record.latestValue)

        target.record.writeCount += 1
        applyRecordValue(target.record, newValue, CALLER_SOURCE)

        await commitEntry<T>(target.record.key, newValue)
      },
      [record, applyRecordValue, routeSetter],
    )

    // Applied only while storage still holds what the report describes; see `isReportStillCurrent`.
    const applyReportedValue = useCallback(
      (reportedValue: T, source: ValueSource): void => {
        const run = record.run
        const writesBeforeRead = record.writeCount

        readEntry().then(
          entry => {
            if (isReportStillCurrent(record, run, writesBeforeRead, entry, source)) {
              applyRecordValue(record, reportedValue, source)
            }
          },
          (err: unknown) => {
            // Nothing awaits a report, so an unclaimed rejection would surface as an uncaught error.
            console.error("use-persisted-state: Can't read value from storage", err)
          },
        )
      },
      [record, applyRecordValue],
    )

    // Declared first, so the run is open before the subscription and the load below start any work.
    useEffect(() => {
      const run = { isActive: true }

      record.run = run

      return () => {
        run.isActive = false
      }
    }, [record])

    // Subscribed before the load: effects run in declaration order, and reading first would lose writes in between.
    useStorageHandler<T>(record.key, safeStorageKey, applyReportedValue, storage, initialValue, record.valueSource)

    useEffect(() => {
      // The run, not `appliedCount`, keeps a load from an earlier run of these effects, such as one started
      // before `<Activity>` hid the hook, from applying: it can settle first with an older snapshot, and
      // applying it would also make the current load look superseded, and the older value would stay.
      const run = record.run
      const appliedBeforeLoad = record.appliedCount

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          // A value applied after the load began is newer than what it read; one applied before it, such
          // as a child's mount effect setting a value in the same commit, is already part of that read.
          if (!run.isActive || record.appliedCount !== appliedBeforeLoad) return

          const persisted = readPersistedValue<T>(record.key, record.initialValue, entry)

          applyRecordValue(record, persisted.value, persisted.source)
        } catch (err) {
          // Nothing awaits this load, so an unclaimed rejection would surface as an uncaught error.
          console.error("use-persisted-state: Can't read value from storage", err)
        }
      }

      loadPersistedValue()
    }, [record, applyRecordValue])

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
