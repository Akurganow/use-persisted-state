import type { PersistedStateDefinition, UsePersistedState } from './@types/hook'

import { requireSyncDefinition } from './utils/sync-definition'
import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState from './utils/use-key-record-state'

/**
 * Keeps one key of a synchronous storage in React state. The setter writes before it returns.
 *
 * @param definition What `definePersistedState` returned for a synchronous storage.
 * @throws {TypeError} When `definition` is not from `definePersistedState`, or is one of an asynchronous
 * storage; use `useAsyncPersistedState` for that.
 */
export default function usePersistedState<T>(
  definition: PersistedStateDefinition,
  key: string,
  initialValue: T | (() => T),
): UsePersistedState<T> {
  const { entryKey, storage, visitScope, readEntry, parseEntry, changes, createKeyRecord, persistence } =
    requireSyncDefinition(definition)

  const { visitRecord, value, applyVisitValue, setValue } = useKeyRecordState(
    key,
    visitScope,
    () => createKeyRecord<T>(key, initialValue),
    persistence,
  )

  // A removal resets to the `initialValue` passed now, not the record's.
  useStorageHandler<T>(
    visitRecord.key,
    entryKey,
    applyVisitValue,
    storage,
    initialValue,
    visitRecord.valueSource,
    readEntry,
    {
      parseEntry,
      changes,
    },
  )

  return [value, setValue]
}
