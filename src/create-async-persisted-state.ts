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

type VisitRun = { isActive: boolean }

interface AsyncKeyRecord<T> extends KeyRecord<T> {
  readonly initialValue: T
  // Counters, not flags: work in flight compares them with what it saw when it started.
  takenCount: number
  writeCount: number
  updatesWaiting: number
  // Work a run began applies nothing once it has ended, as under a hidden `<Activity>` or after unmount.
  run: VisitRun | undefined
}

/** Whether `entry` still holds what a storage report described for `key`. */
function holdsReportedState(key: string, entry: string | undefined, reported: ValueSource): boolean {
  let parsed: ReturnType<typeof parsePersistedEntry>

  try {
    parsed = parsePersistedEntry(entry)
  } catch {
    // The write that left this entry has a report of its own, which logs it.
    return false
  }

  if (!hasOwnPersistedKey(parsed, key)) return reported.from === 'initial'

  return reported.from === 'storage' && reported.serialized === JSON.stringify(parsed[key])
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

  const queueEntryWrite = (toNewItem: (entry: string | undefined) => string): Promise<void> => {
    const write = entryWrites.then(async () => {
      const persistedItem = await storage.get(safeStorageKey)

      await storage.set({ [safeStorageKey]: toNewItem(persistedItem[safeStorageKey]) })
    })

    // The chain must outlive a failed write; the rejection still reaches the caller through `write`.
    entryWrites = write.catch(() => undefined)

    return write
  }

  // Behind every queued write, so the entry it returns is no older than any of them.
  const readEntry = async (): Promise<string | undefined> => {
    await entryWrites

    const items = await storage.get(safeStorageKey)

    return items[safeStorageKey]
  }

  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): AsyncKeyRecord<T> => {
    const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

    return {
      key,
      initialValue: resolvedInitialValue,
      latestValue: resolvedInitialValue,
      valueSource: { current: INITIAL_SOURCE },
      takenCount: 0,
      writeCount: 0,
      updatesWaiting: 0,
      run: undefined,
    }
  }

  const persist = <T>(target: AsyncKeyRecord<T>, value: T): Promise<void> => {
    target.writeCount += 1

    return queueEntryWrite(entry => getNewItem<T>(target.key, entry, value))
  }

  // Being queued, a write the updater makes to another key lands after this one.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(entry =>
      getNewItem<T>(record.key, entry, resolveStoredUpdate<T>(record.key, record.initialValue, newState, entry)),
    )

  // An updater given before the hook has a value starts from storage, and later sets queue behind it.
  // shortcut: a set queued behind a failed read is not shown, even one that needs no stored value; show it if asked.
  const persistWaiting = <T>(
    target: AsyncKeyRecord<T>,
    newState: React.SetStateAction<T>,
    take: (value: T, shouldShow: boolean) => void,
  ): Promise<void> => {
    target.writeCount += 1
    target.updatesWaiting += 1

    return queueEntryWrite(entry => {
      const newValue =
        target.takenCount > 0 && isFunction(newState)
          ? newState(target.latestValue)
          : resolveStoredUpdate<T>(target.key, target.initialValue, newState, entry)

      if (target.run) take(newValue, target.run.isActive)

      return getNewItem<T>(target.key, entry, newValue)
    }).finally(() => {
      target.updatesWaiting -= 1
    })
  }

  const persistence = {
    persist,
    persistUncommitted,
    waitingUpdates: {
      shouldWait: <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): boolean =>
        record.updatesWaiting > 0 || (record.takenCount === 0 && isFunction(newState)),
      persistWaiting,
    },
    onTake: (record: AsyncKeyRecord<unknown>): void => {
      record.takenCount += 1
    },
  }

  const usePersistedState = <T>(key: string, initialValue: T | (() => T)): UsePersistedState<T> => {
    const { visitRecord, value, applyVisitValue, setValue } = useKeyRecordState(
      key,
      () => createKeyRecord<T>(key, initialValue),
      persistence,
    )

    // An updater that throws rejects, as a failed write does.
    const setPersistedState = useCallback(
      async (newState: React.SetStateAction<T>): Promise<void> => {
        await setValue(newState)
      },
      [setValue],
    )

    // A report can arrive after newer writes have landed, so it applies only while storage still holds it.
    // shortcut: report checks assume the backend answers reads in call order; number the checks if one does not.
    // shortcut: any set made during a check drops the report, even one that fails; the next change or load corrects it.
    const applyReportedValue = useCallback(
      (reportedValue: T, source: ValueSource): void => {
        const { run, writeCount } = visitRecord

        readEntry().then(
          entry => {
            if (!run?.isActive || visitRecord.writeCount !== writeCount) return
            if (!holdsReportedState(visitRecord.key, entry, source)) return

            const current = visitRecord.valueSource.current

            // The handler's skip saw the source at arrival; another check may have applied the item since.
            if (source.from === 'storage' && current.from === 'storage' && current.serialized === source.serialized) {
              return
            }

            applyVisitValue(reportedValue, source)
          },
          (err: unknown) => {
            // Nothing awaits a report, so an unclaimed rejection would surface as an uncaught error.
            console.error("use-persisted-state: Can't read value from storage", err)
          },
        )
      },
      [visitRecord, applyVisitValue],
    )

    // Declared first, so the run is open before the subscription and the load start any work.
    useEffect(() => {
      const run: VisitRun = { isActive: true }

      visitRecord.run = run

      return () => {
        run.isActive = false
      }
    }, [visitRecord])

    // Subscribed before the load, or a write between the read and the subscription would be lost. A removal
    // resets to the `initialValue` passed now, not the record's.
    // shortcut: a report of the held item is skipped during a load; check it if a backend answers reads out of order.
    useStorageHandler<T>(
      visitRecord.key,
      safeStorageKey,
      applyReportedValue,
      storage,
      initialValue,
      visitRecord.valueSource,
    )

    useEffect(() => {
      const { run, takenCount } = visitRecord

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          // A value taken after the load began is newer than what it read.
          // shortcut: that value wins even if its write fails; the next change or load corrects it.
          if (!run?.isActive || visitRecord.takenCount !== takenCount) return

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
