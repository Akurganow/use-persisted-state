import type React from 'react'
import { isPromise } from '@plq/is'

import type { Storage } from '../@types/storage'

import type { KeyRecord } from './use-key-record-state'
import getNewItem from './get-new-item'
import { readPersistedValue, resolveStoredUpdate } from './get-persisted-value'

interface SyncPersistence {
  persist: <T>(target: KeyRecord<T>, value: T) => void
  persistUncommitted: <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>) => void
}

/** What the hooks and `clear` need of a synchronous storage; built once, so its identity stays fixed. */
export interface SyncDefinition {
  readonly kind: 'sync'
  readonly safeStorageKey: string
  readonly storage: Storage
  readonly readEntry: () => string | undefined
  readonly createKeyRecord: <T>(key: string, initialValue: T | (() => T)) => KeyRecord<T>
  readonly persistence: SyncPersistence
  readonly clear: () => void
}

export function createSyncDefinition(storageKey: string, storage: Storage): SyncDefinition {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per definition, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => {
    const items = storage.get(safeStorageKey)

    // An asynchronous storage reached a synchronous definition (#1002), in one of two ways: the named factory got
    // one from JavaScript, or an adapter answered `get('')` synchronously and `get(key)` returns a promise. Read as
    // synchronous, its entry looks empty, and the next write would drop the entry's other keys. Every write reads
    // first, so this stops it.
    if (isPromise(items)) {
      // Nothing awaits this promise, so an unclaimed rejection would surface as an uncaught error.
      items.then(undefined, () => undefined)

      throw new TypeError(
        "use-persisted-state: the storage's get returned a promise, so the storage is asynchronous. Use definePersistedState with useAsyncPersistedState, or the deprecated createAsyncPersistedState.",
      )
    }

    return items[safeStorageKey]
  }

  // `initialValue` is kept as given, so a write for an uncommitted key resolves it afresh.
  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): KeyRecord<T> => {
    const persisted = readPersistedValue<T>(key, initialValue, readEntry())

    return {
      key,
      initialValue,
      latestValue: persisted.value,
      valueSource: { current: persisted.source },
      takenCount: 0,
    }
  }

  // Read after any updater ran, so a write the updater made to another key survives.
  const persist = <T>(target: KeyRecord<T>, value: T): void => {
    storage.set({ [safeStorageKey]: getNewItem<T>(target.key, readEntry(), value) })
  }

  const persistUncommitted = <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>): void => {
    persist(record, resolveStoredUpdate<T>(record.key, record.initialValue, newState, readEntry()))
  }

  return {
    kind: 'sync',
    safeStorageKey,
    storage,
    readEntry,
    createKeyRecord,
    persistence: { persist, persistUncommitted },
    clear,
  }
}
