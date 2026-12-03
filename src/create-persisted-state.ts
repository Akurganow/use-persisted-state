import type React from 'react'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState, { type KeyRecord } from './utils/use-key-record-state'
import getNewItem from './utils/get-new-item'
import { readPersistedValue, resolveStoredUpdate } from './utils/get-persisted-value'

export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per factory, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => storage.get(safeStorageKey)[safeStorageKey]

  // `initialValue` is kept as given, so a write for an uncommitted key resolves it afresh.
  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): KeyRecord<T> => {
    const persisted = readPersistedValue<T>(key, initialValue, readEntry())

    return { key, initialValue, latestValue: persisted.value, valueSource: { current: persisted.source } }
  }

  // Read after any updater ran, so a write the updater made to another key survives.
  const persist = <T>(target: KeyRecord<T>, value: T): void => {
    storage.set({ [safeStorageKey]: getNewItem<T>(target.key, readEntry(), value) })
  }

  const persistUncommitted = <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>): void => {
    const newValue = resolveStoredUpdate<T>(record.key, record.initialValue, newState, readEntry())

    storage.set({ [safeStorageKey]: getNewItem<T>(record.key, readEntry(), newValue) })
  }

  const persistence = { persist, persistUncommitted }

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    const { visitRecord, value, applyVisitValue, setValue } = useKeyRecordState(
      key,
      () => createKeyRecord<T>(key, initialValue),
      persistence,
    )

    // A removal resets to the `initialValue` passed now, not the record's.
    useStorageHandler<T>(
      visitRecord.key,
      safeStorageKey,
      applyVisitValue,
      storage,
      initialValue,
      visitRecord.valueSource,
      readEntry,
    )

    return [value, setValue]
  }

  return [usePersistedState, clear]
}
