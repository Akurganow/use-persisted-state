import type React from 'react'
import { useCallback } from 'react'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState, { type KeyRecord, resolveUncommittedValue } from './utils/use-key-record-state'
import getNewItem from './utils/get-new-item'
import { readPersistedValue, type ValueSource } from './utils/get-persisted-value'

export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per factory, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => storage.get(safeStorageKey)[safeStorageKey]

  // Reads the key, so a visit shows its stored value from its first render. `initialValue` is kept as given,
  // a function included, so that a write for a key the hook has not committed resolves it afresh, as this
  // read did.
  const createKeyRecord = <T>(key: string, initialValue: T | (() => T), seq: number): KeyRecord<T> => {
    const persisted = readPersistedValue<T>(key, initialValue, readEntry())

    return { key, seq, initialValue, latestValue: persisted.value, valueSource: { current: persisted.source } }
  }

  /**
   * Writes a key other than the one the hook has committed. As on the committed path, the value is merged
   * into the entry read after the updater ran, so a write the updater made to another key survives. A kept
   * setter that lands here in the render or commit that returns to its key is shown only once the hook
   * reads the entry again as it subscribes (#991).
   */
  const writeUncommittedKey = <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>): void => {
    const newValue = resolveUncommittedValue<T>(record, newState, readEntry())

    storage.set({ [safeStorageKey]: getNewItem<T>(record.key, readEntry(), newValue) })
  }

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    const { shownRecord, value, applyValue, applySetterValue } = useKeyRecordState(key, (seq: number) =>
      createKeyRecord<T>(key, initialValue, seq),
    )

    const applyReportedValue = useCallback(
      (newValue: T, source: ValueSource): void => applyValue(shownRecord, newValue, source),
      [shownRecord, applyValue],
    )

    const setPersistedState = useCallback(
      (newState: React.SetStateAction<T>): void => {
        // Applied before the entry is read, so a failing read or write keeps the optimistic value, as the
        // README promises; a key the hook has not committed has nothing to apply to.
        const target = applySetterValue(shownRecord, newState)

        if (!target) {
          writeUncommittedKey(shownRecord, newState)

          return
        }

        storage.set({ [safeStorageKey]: getNewItem<T>(target.key, readEntry(), target.latestValue) })
      },
      [shownRecord, applySetterValue],
    )

    // The `initialValue` passed now, not the record's: a removal resets the hook to what its consumer
    // passes at that time.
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
