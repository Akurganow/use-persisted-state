import type React from 'react'
import { useCallback, useEffect } from 'react'
import { isFunction } from '@plq/is'

import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState, { type KeyRecord } from './utils/use-key-record-state'
import getNewItem from './utils/get-new-item'
import parsePersistedEntry, { hasOwnPersistedKey } from './utils/parse-persisted-entry'
import {
  INITIAL_SOURCE,
  isSameStoredSource,
  readPersistedValue,
  storedSource,
  resolveStoredUpdate,
  type ValueSource,
} from './utils/get-persisted-value'

import type { AsyncStorage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

type VisitRun = { isActive: boolean }

interface AsyncKeyRecord<T> extends KeyRecord<T> {
  // Resolved at creation, because it is shown until the load lands. Passed on wrapped: it may itself be a function.
  readonly initialValue: T
  // Bumped by each set made on this record; a report check compares it to drop a report a set overtook.
  writeCount: number
  // Counts sets queued on the waiting route; `shouldWait` reads it so later sets queue behind them.
  waitingCount: number
  // Opened by the load effect; work a run began applies nothing once it has ended (hidden or unmounted).
  run: VisitRun | undefined
}

function hasTakenValue(record: AsyncKeyRecord<unknown>): boolean {
  return record.takenCount > 0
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

  // A removal is reported with the initial source.
  if (!hasOwnPersistedKey(parsed, key)) return reported.from === 'initial'

  return isSameStoredSource(storedSource(parsed[key]), reported)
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
      waitingCount: 0,
      run: undefined,
    }
  }

  const persist = <T>(target: AsyncKeyRecord<T>, value: T): Promise<void> => {
    target.writeCount += 1

    return queueEntryWrite(entry => getNewItem<T>(target.key, entry, value))
  }

  // Queued behind earlier writes; no writeCount: the hook has committed another key, so the reducer drops this record's reports.
  const persistUncommitted = <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): Promise<void> =>
    queueEntryWrite(entry =>
      getNewItem<T>(
        record.key,
        entry,
        resolveStoredUpdate<T>(record.key, () => record.initialValue, newState, entry),
      ),
    )

  // So an early updater cannot overwrite what storage holds, and sets stay in call order.
  // shortcut: a set queued behind a failed read is not shown, even one that needs no stored value; show it if asked.
  const persistWaiting = <T>(
    target: AsyncKeyRecord<T>,
    newState: React.SetStateAction<T>,
    onResolved: (value: T, shouldShow: boolean) => void,
  ): Promise<void> => {
    target.writeCount += 1
    target.waitingCount += 1

    return queueEntryWrite(entry => {
      // A value a load or report applied is an older read of this entry; only a set made here is newer.
      const newValue =
        target.valueSource.current.from === 'caller' && isFunction(newState)
          ? newState(target.latestValue)
          : resolveStoredUpdate<T>(target.key, () => target.initialValue, newState, entry)

      // A record that has not run may be from a discarded render; its updaters must keep starting from storage.
      if (target.run) onResolved(newValue, target.run.isActive)

      return getNewItem<T>(target.key, entry, newValue)
    }).finally(() => {
      target.waitingCount -= 1
    })
  }

  const persistence = {
    persist,
    persistUncommitted,
    waitingUpdates: {
      shouldWait: <T>(record: AsyncKeyRecord<T>, newState: React.SetStateAction<T>): boolean =>
        record.waitingCount > 0 || (!hasTakenValue(record) && isFunction(newState)),
      persistWaiting,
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
            // Storage has moved on, and the change that moved it brings its own report.
            if (!holdsReportedState(visitRecord.key, entry, source)) return
            // The handler's skip saw the source at arrival; another check may have applied the item since.
            if (isSameStoredSource(visitRecord.valueSource.current, source)) return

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

    // Subscribed before the load, or a write between the read and the subscription would be lost.
    // A removal resets to the `initialValue` passed now, not the record's.
    // shortcut: a skipped report takes no value, so an older load still applies; make it drop the load if asked.
    useStorageHandler<T>(
      visitRecord.key,
      safeStorageKey,
      applyReportedValue,
      storage,
      initialValue,
      visitRecord.valueSource,
    )

    useEffect(() => {
      const run: VisitRun = { isActive: true }
      const { takenCount } = visitRecord

      visitRecord.run = run

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const entry = await readEntry()

          // A value taken after the load began is newer than what it read.
          // shortcut: that value wins even if its write fails; the next change or load corrects it.
          if (!run.isActive || visitRecord.takenCount !== takenCount) return

          const persisted = readPersistedValue<T>(visitRecord.key, () => visitRecord.initialValue, entry)

          applyVisitValue(persisted.value, persisted.source)
        } catch (err) {
          // Nothing awaits this load, so an unclaimed rejection would surface as an uncaught error.
          console.error("use-persisted-state: Can't read value from storage", err)
        }
      }

      loadPersistedValue()

      return () => {
        run.isActive = false
      }
    }, [visitRecord, applyVisitValue])

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
