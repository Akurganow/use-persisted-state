import type { PersistedStateDefinition, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useKeyRecordState from './utils/use-key-record-state'
import useSyncDefinition from './utils/use-sync-definition'
import useVisitRun from './utils/use-visit-run'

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
  const { visitScope, readEntry, parseEntry, changes, createKeyRecord, persistence } = useSyncDefinition(definition)

  const { visitRecord, value, applyVisitValue, setValue } = useKeyRecordState(
    key,
    visitScope,
    () => createKeyRecord<T>(key, initialValue),
    persistence,
  )

  // A removal resets to the `initialValue` passed now, not the record's.
  useStorageHandler<T>(visitRecord.key, applyVisitValue, initialValue, visitRecord.valueSource, {
    parseEntry,
    changes,
    readEntry,
    heldRecord: visitRecord,
  })

  useVisitRun(visitRecord, changes)

  return [value, setValue]
}
