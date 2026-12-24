import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from './@types/hook'
import type { AsyncStorage, Storage } from './@types/storage'
import { createDefinition } from './utils/definition'

/**
 * Binds a name to a synchronous storage. Pass the result to `usePersistedState` and to `clearPersistedState`. Hooks of
 * one name and key on one storage object share one value, so create the storage object once, outside of components.
 *
 * It calls `get` once with `''` to tell the kind of the storage.
 */
export default function definePersistedState(name: string, storage: Storage): PersistedStateDefinition
/**
 * Binds a name to an asynchronous storage. Pass the result to `useAsyncPersistedState` and to `clearPersistedState`.
 * Hooks of one name and key on one storage object share one value, so create the storage object once, outside of
 * components. With a new storage object on every render, the hook keeps its initial value and never stops loading.
 *
 * It recognises a `get` declared `async` without a call. It calls any other `get` once with `''`.
 */
export default function definePersistedState(name: string, storage: AsyncStorage): AsyncPersistedStateDefinition
export default function definePersistedState(
  name: string,
  storage: Storage | AsyncStorage,
): PersistedStateDefinition | AsyncPersistedStateDefinition {
  return createDefinition(name, storage)
}
