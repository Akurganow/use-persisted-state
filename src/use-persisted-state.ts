import type { PersistedStateDefinition, UsePersistedState } from './@types/hook'
import { toDefinitionOfKind } from './utils/definition'
import { getSyncStore } from './utils/sync-store'
import useStoredValue from './utils/use-stored-value'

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
  return useStoredValue(getSyncStore(toDefinitionOfKind(definition, 'sync')), key, initialValue)
}
