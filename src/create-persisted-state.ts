import type React from 'react'
import { useCallback } from 'react'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState from './utils/use-key-record-state'
import type { KeyRecord } from './utils/key-record'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import parsePersistedEntry from './utils/parse-persisted-entry'
import { CALLER_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per factory, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => storage.get(safeStorageKey)[safeStorageKey]

  // Records are compared only within one hook, so a factory-wide count orders them; a render React
  // discards only skips a number.
  let lastRecordSeq = 0

  // Reads the key, so a visit shows its stored value from its first render. `initialValue` is kept as given,
  // a function included, so that `writeUncommittedKey` resolves it afresh, as this read did.
  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): KeyRecord<T> => {
    const persisted = readPersistedValue<T>(key, initialValue, readEntry())

    lastRecordSeq += 1

    return {
      key,
      seq: lastRecordSeq,
      initialValue,
      latestValue: persisted.value,
      valueSource: { current: persisted.source },
    }
  }

  /**
   * Writes a key other than the one the hook has committed (one it has left, or is returning to). No record
   * the hook holds is used for that key here, so an updater starts from what storage holds for it, or from
   * the initial value given with it. As on the committed path, its result is merged into the entry read
   * after the updater ran, so a write the updater made to another key survives. Nothing set here is applied
   * to what the hook shows; a kept setter that lands here in the render or commit that returns to its key is
   * shown only once the hook reads the entry again as it subscribes (#991).
   */
  const writeUncommittedKey = <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>): void => {
    const entry = readEntry()

    // Parsed first: `readPersistedValue` treats an entry it cannot read as empty, as a mount must, logs it,
    // and the updater would then run on the fallback before the write throws.
    parsePersistedEntry(entry)

    const currentValue = readPersistedValue<T>(record.key, record.initialValue, entry).value
    const newValue = getNewValue<T>(newState, currentValue)

    storage.set({ [safeStorageKey]: getNewItem<T>(record.key, readEntry(), newValue) })
  }

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    const { shownRecord, value, applyValue, routeSetter } = useKeyRecordState<T, KeyRecord<T>>(key, () =>
      createKeyRecord(key, initialValue),
    )

    const applyReportedValue = useCallback(
      (newValue: T, source: ValueSource): void => applyValue(shownRecord, newValue, source),
      [shownRecord, applyValue],
    )

    const setPersistedState = useCallback(
      (newState: React.SetStateAction<T>): void => {
        const setterRecord = shownRecord
        const target = routeSetter(setterRecord)

        if (target.kind === 'uncommitted') {
          writeUncommittedKey(target.record, newState)

          return
        }

        // `pending` and `committed` act alike: the value is applied to the target record and dispatched. For
        // a pending one the reducer drops the value, but the dispatch still makes React run again a render
        // that called this setter, which then shows the value from the record.
        const newValue = getNewValue<T>(newState, target.record.latestValue)

        // Applied before the entry is read, so a failing read or write keeps the optimistic value, as the
        // README promises; `writeUncommittedKey` reads first, and says why.
        applyValue(target.record, newValue, CALLER_SOURCE)

        storage.set({ [safeStorageKey]: getNewItem<T>(target.record.key, readEntry(), newValue) })
      },
      [shownRecord, applyValue, routeSetter],
    )

    // The `initialValue` passed now, not the record's; see `KeyRecord`.
    useStorageHandler<T>(
      shownRecord.key,
      safeStorageKey,
      applyReportedValue,
      storage,
      initialValue,
      shownRecord.valueSource,
      readEntry,
    )

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
