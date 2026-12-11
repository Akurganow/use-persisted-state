import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from './@types/hook'
import type { AsyncStorage, Storage } from './@types/storage'

import { toPublicAsyncDefinition, toPublicSyncDefinition } from './utils/definition'
import isAsyncStorage from './utils/is-async-storage'

/**
 * Binds a name to a synchronous storage. Pass the result to `usePersistedState` and to `clearPersistedState`.
 *
 * Call it once, at module scope. A definition created on every render makes the hook renew its storage
 * subscription and read the entry again on every render. The setter also gets a new identity on every render.
 * A storage object created on every render makes the hook throw "Maximum update depth exceeded" on its next render,
 * or at mount under StrictMode.
 *
 * It calls `get` once with `''` to tell the kind of the storage.
 */
export default function definePersistedState(name: string, storage: Storage): PersistedStateDefinition
/**
 * Binds a name to an asynchronous storage. Pass the result to `useAsyncPersistedState` and to `clearPersistedState`.
 *
 * Call it once, at module scope. A definition created on every render starts a separate queue of writes on each
 * render. Writes from different renders can then overlap and drop each other's keys. The setter also gets a new
 * identity on every render.
 * A storage object created on every render makes the hook throw "Maximum update depth exceeded" on its next render,
 * or at mount under StrictMode.
 *
 * It recognises a `get` declared `async` without a call. It calls any other `get` once with `''`.
 */
export default function definePersistedState(name: string, storage: AsyncStorage): AsyncPersistedStateDefinition
export default function definePersistedState(
  name: string,
  storage: Storage | AsyncStorage,
): PersistedStateDefinition | AsyncPersistedStateDefinition {
  // The first hook or clear that gets the definition builds the internal one, so this module loads the code of
  // neither kind.
  if (isAsyncStorage(storage)) {
    return toPublicAsyncDefinition({ kind: 'async', name, storage, built: undefined })
  }

  return toPublicSyncDefinition({ kind: 'sync', name, storage, built: undefined })
}
