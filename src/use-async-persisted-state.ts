import { useSyncExternalStore } from 'react'

import type { AsyncPersistedStateDefinition, UseAsyncPersistedState } from './@types/hook'
import { getAsyncStore } from './utils/async-store'
import { toDefinitionOfKind } from './utils/definition'
import useStoredValue from './utils/use-stored-value'

const isLoadingOnServer = (): boolean => true

/**
 * Keeps one key of an asynchronous storage in React state. The setter resolves once the write has landed, and rejects
 * with the error when the set fails. The first hook that mounts on an entry starts a read, and `isLoading` is true until
 * that read ends or fails. An updater can run more than once per set, so it must be pure.
 *
 * @param definition What `definePersistedState` returned for an asynchronous storage.
 * @throws {TypeError} When `definition` is not from `definePersistedState`, or is one of a synchronous
 * storage; use `usePersistedState` for that.
 */
export default function useAsyncPersistedState<T>(
  definition: AsyncPersistedStateDefinition,
  key: string,
  initialValue: T | (() => T),
): UseAsyncPersistedState<T> {
  const store = getAsyncStore(toDefinitionOfKind(definition, 'async'))
  const [value, setValue] = useStoredValue(store, key, initialValue)
  const isLoading = useSyncExternalStore(store.subscribe, store.isLoading, isLoadingOnServer)

  return [value, setValue, { isLoading }]
}
